//! The small HTTP server phones load stills from: `GET /s/<token>.jpg` and
//! nothing else. A token is 128 random bits and stops working after 7 days.

use std::{
    collections::HashMap,
    net::{Ipv4Addr, Ipv6Addr},
    path::PathBuf,
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};

use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::Semaphore,
};

/// How long a link works after its still was saved, in seconds.
pub const LIFE: u64 = 7 * 24 * 60 * 60;
/// How many phones are answered at once.
const CONNECTIONS: usize = 16;
const READ_TIMEOUT: Duration = Duration::from_secs(5);
const WRITE_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_REQUEST: usize = 8 * 1024;

/// The stills that may be served, by token.
#[derive(Clone, Default)]
pub struct Index(Arc<Mutex<HashMap<String, (PathBuf, u64)>>>);

impl Index {
    pub fn add(&self, token: String, path: PathBuf, saved: u64) {
        self.map().insert(token, (path, saved + LIFE));
    }

    pub fn expire(&self, now: u64) {
        self.map().retain(|_, (_, until)| *until > now);
    }

    fn find(&self, token: &str, now: u64) -> Option<PathBuf> {
        self.map()
            .get(token)
            .filter(|(_, until)| *until > now)
            .map(|(path, _)| path.clone())
    }

    fn map(&self) -> std::sync::MutexGuard<'_, HashMap<String, (PathBuf, u64)>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// The link to a still, under the owner's link address.
pub fn address(base: &str, token: &str) -> String {
    format!("{base}/s/{token}.jpg")
}

/// Checks a link address as typed, giving it back in one form.
pub fn normalise(input: &str) -> Result<String, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    let invalid = || {
        "Enter a link address with this computer’s name and a port from 1024, such as http://192.168.1.10:8790."
            .to_string()
    };
    let url = url::Url::parse(trimmed).map_err(|_| invalid())?;
    if url.scheme() != "http"
        || url.host_str().is_none_or(str::is_empty)
        || url.port().is_none_or(|port| port < 1024)
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(invalid());
    }
    Ok(url.as_str().trim_end_matches('/').to_string())
}

/// The port in a normalised link address.
pub fn port(address: &str) -> Option<u16> {
    url::Url::parse(address).ok()?.port()
}

/// Listens on `port` for IPv6 and IPv4, or IPv4 alone where IPv6 is off.
pub async fn bind(port: u16) -> std::io::Result<TcpListener> {
    match TcpListener::bind((Ipv6Addr::UNSPECIFIED, port)).await {
        Ok(listener) => Ok(listener),
        Err(err) if err.kind() == std::io::ErrorKind::AddrInUse => Err(err),
        Err(_) => TcpListener::bind((Ipv4Addr::UNSPECIFIED, port)).await,
    }
}

/// Answers phones until it is aborted.
pub async fn serve(listener: TcpListener, index: Index) {
    let slots = Arc::new(Semaphore::new(CONNECTIONS));
    loop {
        let Ok(slot) = slots.clone().acquire_owned().await else {
            return;
        };
        match listener.accept().await {
            Ok((stream, _)) => {
                let index = index.clone();
                tokio::spawn(async move {
                    let _slot = slot;
                    let _ = answer(stream, &index).await;
                });
            }
            // Such as too many open files; give it time to pass.
            Err(_) => tokio::time::sleep(Duration::from_secs(1)).await,
        }
    }
}

/// The still a request line asks for, and whether it wants the picture itself.
fn asked(line: &str) -> Option<(&str, bool)> {
    let mut parts = line.split(' ');
    let picture = match parts.next()? {
        "GET" => true,
        "HEAD" => false,
        _ => return None,
    };
    let token = parts.next()?.strip_prefix("/s/")?.strip_suffix(".jpg")?;
    (token.len() == 32 && token.bytes().all(|b| b.is_ascii_hexdigit())).then_some((token, picture))
}

async fn answer(mut stream: TcpStream, index: &Index) -> std::io::Result<()> {
    let head = tokio::time::timeout(READ_TIMEOUT, async {
        let mut head = Vec::new();
        let mut buffer = [0; 1024];
        while !head.windows(4).any(|end| end == b"\r\n\r\n") {
            let read = stream.read(&mut buffer).await?;
            if read == 0 || head.len() + read > MAX_REQUEST {
                return Err(std::io::ErrorKind::InvalidData.into());
            }
            head.extend_from_slice(&buffer[..read]);
        }
        Ok::<_, std::io::Error>(head)
    })
    .await??;
    let head = String::from_utf8_lossy(&head);
    let asked = asked(head.lines().next().unwrap_or_default());
    let found = match asked.and_then(|(token, _)| index.find(token, super::now())) {
        Some(path) => tokio::task::spawn_blocking(move || std::fs::read(path))
            .await?
            .ok(),
        None => None,
    };
    let answer = match (asked, found) {
        (Some((_, picture)), Some(jpeg)) => {
            let mut answer = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: image/jpeg\r\nContent-Length: {}\r\nCache-Control: private, max-age=86400\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n",
                jpeg.len()
            )
            .into_bytes();
            if picture {
                answer.extend(jpeg);
            }
            answer
        }
        _ => b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec(),
    };
    tokio::time::timeout(WRITE_TIMEOUT, async {
        stream.write_all(&answer).await?;
        stream.shutdown().await
    })
    .await?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::store::TestDir;

    const TOKEN: &str = "0123456789abcdef0123456789abcdef";

    async fn ask(port: u16, request: &str) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut answer = Vec::new();
        stream.read_to_end(&mut answer).await.unwrap();
        String::from_utf8_lossy(&answer).into_owned()
    }

    #[test]
    fn only_known_unexpired_stills_are_served() {
        let dir = TestDir::new();
        let path = dir.0.join("a.jpg");
        std::fs::write(&path, b"picture").unwrap();
        std::fs::write(dir.0.join("incident.json"), b"private").unwrap();
        let index = Index::default();
        index.add(TOKEN.into(), path.clone(), super::super::now());
        let old = TOKEN.replace('0', "f");
        index.add(old.clone(), path, super::super::now() - LIFE);
        tauri::async_runtime::block_on(async {
            let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
            let port = listener.local_addr().unwrap().port();
            let server = tokio::spawn(serve(listener, index));
            let get = |path: String| format!("GET {path} HTTP/1.1\r\nHost: wall\r\n\r\n");
            let found = ask(port, &get(format!("/s/{TOKEN}.jpg"))).await;
            assert!(found.starts_with("HTTP/1.1 200 OK"));
            assert!(found.ends_with("\r\n\r\npicture"));
            let head = ask(port, &format!("HEAD /s/{TOKEN}.jpg HTTP/1.1\r\n\r\n")).await;
            assert!(head.contains("Content-Length: 7") && head.ends_with("\r\n\r\n"));
            for request in [
                get(format!("/s/{old}.jpg")),
                get("/".into()),
                get("/s/".into()),
                get("/s/../incident.json".into()),
                get(format!("/s/{}.jpg", TOKEN.replace('0', "a"))),
                format!("POST /s/{TOKEN}.jpg HTTP/1.1\r\n\r\n"),
            ] {
                let answer = ask(port, &request).await;
                assert!(answer.starts_with("HTTP/1.1 404"), "{request}");
            }
            server.abort();
        });
    }

    #[test]
    fn link_addresses_need_plain_http_a_host_and_a_port() {
        assert_eq!(normalise("  ").unwrap(), "");
        assert_eq!(
            normalise(" http://wall.local:8790/ ").unwrap(),
            "http://wall.local:8790"
        );
        assert_eq!(port("http://wall.local:8790"), Some(8790));
        for bad in [
            "wall.local:8790",
            "https://wall.local:8790",
            "http://wall.local",
            "http://wall.local:80",
            "http://wall.local:8790/stills",
            "http://me:pw@wall.local:8790",
        ] {
            assert!(normalise(bad).is_err(), "{bad}");
        }
    }
}
