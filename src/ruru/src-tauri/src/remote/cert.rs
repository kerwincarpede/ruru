use std::{fs, io, path::Path, sync::Arc};

use rustls::{
    ServerConfig,
    pki_types::{CertificateDer, PrivateKeyDer, pem::PemObject},
};

pub const NAME: &str = "ruru.internal";
pub const FOLDER: &str = "remote-access";
pub const CERTIFICATE: &str = "certificate.pem";
const KEY: &str = "key.pem";

pub struct Identity {
    pub certificate: String,
    key: String,
}

pub fn load_or_create(folder: &Path) -> Result<Identity, String> {
    let failed = |err: io::Error| format!("The certificate could not be read or saved: {err}");
    let saved = |name: &str| match fs::read_to_string(folder.join(name)) {
        Ok(text) => Ok(Some(text)),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(failed(err)),
    };
    if let (Some(certificate), Some(key)) = (saved(CERTIFICATE)?, saved(KEY)?) {
        return Ok(Identity { certificate, key });
    }
    let made = rcgen::generate_simple_self_signed([NAME.to_string()])
        .map_err(|err| format!("The certificate could not be made: {err}"))?;
    let identity = Identity {
        certificate: made.cert.pem(),
        key: made.signing_key.serialize_pem(),
    };
    fs::create_dir_all(folder).map_err(failed)?;
    write_private(&folder.join(KEY), &identity.key).map_err(failed)?;
    fs::write(folder.join(CERTIFICATE), &identity.certificate).map_err(failed)?;
    Ok(identity)
}

pub fn write_private(path: &Path, text: &str) -> io::Result<()> {
    use io::Write;
    private_file(path)?.write_all(text.as_bytes())
}

pub fn replace_private(path: &Path, text: &str) -> io::Result<()> {
    use io::Write;
    let fresh = path.with_extension("new");
    let mut file = private_file(&fresh)?;
    let replaced = file
        .write_all(text.as_bytes())
        .and_then(|()| file.sync_all())
        .and_then(|()| fs::rename(&fresh, path));
    if replaced.is_err() {
        let _ = fs::remove_file(&fresh);
    }
    replaced
}

pub fn private_file(path: &Path) -> io::Result<fs::File> {
    match fs::remove_file(path) {
        Err(err) if err.kind() != io::ErrorKind::NotFound => return Err(err),
        _ => {}
    }
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path)
}

pub fn tls(identity: &Identity) -> Result<Arc<ServerConfig>, String> {
    let bad = |err: &dyn std::fmt::Display| {
        format!(
            "The saved certificate can't be used: {err}. Delete the {FOLDER} folder in Ruru's config folder to make a new one."
        )
    };
    let certificate =
        CertificateDer::from_pem_slice(identity.certificate.as_bytes()).map_err(|err| bad(&err))?;
    let key = PrivateKeyDer::from_pem_slice(identity.key.as_bytes()).map_err(|err| bad(&err))?;
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let mut config = ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|err| bad(&err))?
        .with_no_client_auth()
        .with_single_cert(vec![certificate], key)
        .map_err(|err| bad(&err))?;
    config.alpn_protocols = vec![b"http/1.1".to_vec()];
    Ok(Arc::new(config))
}

#[cfg(test)]
pub mod tests {
    use super::*;

    pub struct TempDir(pub std::path::PathBuf);

    impl TempDir {
        pub fn new() -> Self {
            Self(std::env::temp_dir().join(format!(
                "ruru-remote-{}-{}",
                std::process::id(),
                crate::settings::new_device_id()
            )))
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn the_certificate_is_made_once_and_kept() {
        let dir = TempDir::new();
        let first = load_or_create(&dir.0).unwrap();
        assert!(first.certificate.starts_with("-----BEGIN CERTIFICATE-----"));
        assert!(tls(&first).is_ok());
        let again = load_or_create(&dir.0).unwrap();
        assert_eq!(first.certificate, again.certificate);
        assert_eq!(first.key, again.key);
    }

    #[cfg(unix)]
    #[test]
    fn only_this_account_can_read_the_key() {
        use std::os::unix::fs::PermissionsExt;
        let dir = TempDir::new();
        load_or_create(&dir.0).unwrap();
        let mode = fs::metadata(dir.0.join(KEY)).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
    }

    #[test]
    fn a_broken_certificate_says_how_to_make_a_new_one() {
        let broken = Identity {
            certificate: "nonsense".into(),
            key: "nonsense".into(),
        };
        assert!(tls(&broken).unwrap_err().contains(FOLDER));
    }
}
