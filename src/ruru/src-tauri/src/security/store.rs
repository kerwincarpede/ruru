use std::{
    fs, io,
    io::{Read, Write},
    os::unix::fs::{DirBuilderExt, OpenOptionsExt},
    path::{Path, PathBuf},
};

use super::{incident::Incident, report::Report, spent};
use crate::host_controls::write_private;

const INCIDENT: &str = "incident.json";
const GOING: &str = ".going";
const REPORT: &str = "report.json";
const DAY: u64 = 24 * 60 * 60;

pub fn random_hex(bytes: usize) -> io::Result<String> {
    let mut data = vec![0; bytes];
    fs::File::open("/dev/urandom")?.read_exact(&mut data)?;
    Ok(data.iter().map(|byte| format!("{byte:02x}")).collect())
}

pub fn private_dir(path: &Path) -> io::Result<()> {
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(path)
}

fn remove_folder(path: &Path) -> io::Result<()> {
    match fs::remove_dir_all(path) {
        Err(err) if err.kind() != io::ErrorKind::NotFound => Err(err),
        _ => Ok(()),
    }
}

pub fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 40
        && id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b) || b == b'-')
}

pub struct Store {
    root: PathBuf,
}

impl Store {
    pub fn open(root: PathBuf) -> io::Result<Self> {
        private_dir(&root)?;
        Ok(Self { root })
    }

    pub fn new_id(now: u64) -> String {
        let suffix =
            random_hex(4).unwrap_or_else(|_| crate::settings::new_device_id()[..8].to_string());
        format!("{now}-{suffix}")
    }

    fn folder(&self, id: &str) -> PathBuf {
        self.root.join(id)
    }

    pub fn still_path(&self, id: &str, token: &str) -> PathBuf {
        self.folder(id).join(format!("{token}.jpg"))
    }

    fn begin(&self, id: &str) -> io::Result<()> {
        let folder = self.folder(id);
        let new = !folder.exists();
        private_dir(&folder)?;
        if new {
            spent::begin(folder);
        }
        Ok(())
    }

    pub fn save(&self, incident: &Incident) -> io::Result<()> {
        self.begin(&incident.id)?;
        let folder = self.folder(&incident.id);
        write_private(&folder.join(INCIDENT), &serde_json::to_vec(incident)?)
    }

    pub fn save_still(&self, id: &str, jpeg: &[u8]) -> io::Result<String> {
        self.begin(id)?;
        let token = random_hex(16)?;
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(self.still_path(id, &token))?
            .write_all(jpeg)?;
        Ok(token)
    }

    pub fn load(&self, id: &str) -> io::Result<Incident> {
        if !valid_id(id) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let bytes = fs::read(self.folder(id).join(INCIDENT))?;
        Ok(serde_json::from_slice(&bytes)?)
    }

    pub fn begin_report(&self, report: &Report) -> io::Result<()> {
        self.begin(&report.id)?;
        self.save_report(report)
    }

    pub fn save_report(&self, report: &Report) -> io::Result<()> {
        write_private(
            &self.folder(&report.id).join(REPORT),
            &serde_json::to_vec(report)?,
        )
    }

    pub fn load_report(&self, id: &str) -> io::Result<Report> {
        if !valid_id(id) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let bytes = fs::read(self.folder(id).join(REPORT))?;
        let mut report: Report = serde_json::from_slice(&bytes)?;
        if let Ok(incident) = self.load(id) {
            if !report.recent {
                report.title = incident.subject();
            }
            report.responses = incident.responses;
        }
        Ok(report)
    }

    pub fn reports(&self) -> io::Result<Vec<Report>> {
        Ok(self
            .ids()?
            .into_iter()
            .rev()
            .filter_map(|id| self.load_report(&id).ok())
            .collect())
    }

    pub fn has(&self, id: &str) -> bool {
        self.folder(id).is_dir()
    }

    pub fn delete(&self, id: &str) -> io::Result<()> {
        if !valid_id(id) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let going = self.root.join(format!("{id}{GOING}"));
        remove_folder(&going)?;
        match fs::rename(self.folder(id), &going) {
            Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(err) => Err(err),
            Ok(()) => remove_folder(&going),
        }
    }

    pub fn load_all(&self) -> io::Result<Vec<Incident>> {
        let mut incidents = Vec::new();
        for id in self.ids()? {
            match self.load(&id) {
                Ok(incident) => incidents.push(incident),
                Err(err) if err.kind() == io::ErrorKind::NotFound => {}
                Err(err) => eprintln!("Ruru security agent: could not read incident {id}: {err}"),
            }
        }
        Ok(incidents)
    }

    pub fn newest(
        &self,
        count: usize,
        keep: impl Fn(&Incident) -> bool,
    ) -> io::Result<Vec<Incident>> {
        Ok(self
            .ids()?
            .into_iter()
            .rev()
            .filter_map(|id| self.load(&id).ok())
            .filter(keep)
            .take(count)
            .collect())
    }

    pub fn ids(&self) -> io::Result<Vec<String>> {
        let mut ids: Vec<String> = fs::read_dir(&self.root)?
            .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
            .filter(|id| valid_id(id))
            .collect();
        ids.sort();
        Ok(ids)
    }

    pub fn prune(&self, now: u64, days: u16, open: Option<&str>) -> io::Result<()> {
        for left in fs::read_dir(&self.root)?.flatten() {
            if left.file_name().to_string_lossy().ends_with(GOING) {
                remove_folder(&left.path())?;
            }
        }
        for id in self.ids()? {
            let started = id
                .split('-')
                .next()
                .and_then(|time| time.parse::<u64>().ok());
            if started.is_some_and(|started| now > started + u64::from(days) * DAY)
                && Some(id.as_str()) != open
            {
                self.delete(&id)?;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
pub struct TestDir(pub PathBuf);

#[cfg(test)]
impl TestDir {
    pub fn new() -> Self {
        let path = std::env::temp_dir().join(format!("ruru-security-{}", random_hex(8).unwrap()));
        private_dir(&path).unwrap();
        Self(path)
    }
}

#[cfg(test)]
impl Drop for TestDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt;

    use super::*;
    use crate::security::{
        frigate::{ReviewEvent, Severity, Stage},
        incident::Engine,
    };

    fn incident(id: &str) -> Incident {
        let mut engine = Engine::default();
        let event = ReviewEvent {
            id: "r".into(),
            camera: "yard".into(),
            severity: Severity::Alert,
            stage: Stage::New,
            objects: Vec::new(),
            detections: Vec::new(),
        };
        engine.review(event, 1000, || id.into());
        engine.take_changed().remove(0)
    }

    fn mode(path: &Path) -> u32 {
        fs::metadata(path).unwrap().permissions().mode() & 0o777
    }

    #[test]
    fn a_deleted_incident_leaves_nothing_even_while_it_is_written_to() {
        let dir = TestDir::new();
        let store = Store::open(dir.0.clone()).unwrap();
        for round in 0..200 {
            let id = format!("{}-ab", 1000 + round);
            store.save(&incident(&id)).unwrap();
            for _ in 0..20 {
                store.save_still(&id, b"picture").unwrap();
            }
            let folder = dir.0.join(&id);
            let writing = std::sync::Barrier::new(2);
            std::thread::scope(|scope| {
                scope.spawn(|| {
                    writing.wait();
                    for file in 0..2000 {
                        if fs::write(folder.join(format!("{file}.new")), b"late").is_err() {
                            break;
                        }
                    }
                });
                writing.wait();
                store.delete(&id).unwrap();
            });
            assert!(!store.has(&id));
        }
        fs::create_dir(dir.0.join("1-ab.going")).unwrap();
        store.prune(1000, 7, None).unwrap();
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 0);
    }

    #[test]
    fn incidents_and_stills_come_back_and_only_the_owner_can_read_them() {
        let dir = TestDir::new();
        let store = Store::open(dir.0.join("incidents")).unwrap();
        let saved = incident("1000-ab");
        store.save(&saved).unwrap();
        let token = store.save_still("1000-ab", b"jpeg").unwrap();
        assert_eq!(token.len(), 32);
        assert_eq!(store.load_all().unwrap(), [saved]);
        assert_eq!(mode(&store.still_path("1000-ab", &token)), 0o600);
        assert_eq!(mode(&dir.0.join("incidents/1000-ab/incident.json")), 0o600);
        assert_eq!(mode(&dir.0.join("incidents/1000-ab")), 0o700);
        assert!(store.load("../1000-ab").is_err());
    }

    #[test]
    fn incidents_are_deleted_after_the_chosen_days() {
        let dir = TestDir::new();
        let store = Store::open(dir.0.clone()).unwrap();
        for id in ["1000-ab", "1001-ab", "9000-ab"] {
            store.save(&incident(id)).unwrap();
        }
        store.prune(1002 + 7 * DAY, 7, Some("1001-ab")).unwrap();
        assert_eq!(store.ids().unwrap(), ["1001-ab", "9000-ab"]);
    }
}
