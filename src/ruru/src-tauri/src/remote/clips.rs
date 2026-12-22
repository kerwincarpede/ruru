//! Frigate's recorded clips, kept for as long as a browser plays them.
//! Frigate makes a clip as it sends it and cannot start in the middle, which
//! an iPhone insists on, so the whole of it is fetched first.

use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, PoisonError,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};

use super::cert::private_file;

/// The folder in the app cache folder.
pub const FOLDER: &str = "remote-clips";
/// How many clips are kept at once.
const KEPT: usize = 4;
/// The largest clip, in bytes.
const MAX_CLIP: u64 = 1024 * 1024 * 1024;
/// How long Frigate has to make and send one.
const TIMEOUT: Duration = Duration::from_secs(180);
/// How much is gathered before it is written, in bytes.
const BLOCK: usize = 1024 * 1024;

/// Numbers the files. Every server counts on from the last one: a fetch can
/// outlast the server that began it, and deletes its own file, not a new one.
static NEXT: AtomicU64 = AtomicU64::new(0);

/// Why there is no clip.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Missing {
    /// Frigate has deleted the recording, or never made one.
    Gone,
    Failed(String),
}

/// A clip on disk, deleted with its last user.
#[derive(Debug)]
pub struct Clip {
    pub path: PathBuf,
    pub size: u64,
}

impl Drop for Clip {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

type Slot = Arc<tokio::sync::Mutex<Option<Arc<Clip>>>>;

pub struct Clips {
    folder: PathBuf,
    client: reqwest::Client,
    /// By what is played, the last used at the end.
    kept: Mutex<Vec<(String, Slot)>>,
}

impl Clips {
    /// Starts with an empty `folder`, whatever a crash left there.
    pub fn new(folder: PathBuf) -> Result<Self, String> {
        let _ = fs::remove_dir_all(&folder);
        Ok(Self {
            folder,
            client: crate::frigate::client_builder()
                .build()
                .map_err(|err| err.to_string())?,
            kept: Mutex::default(),
        })
    }

    fn slot(&self, played: &str) -> Slot {
        let mut kept = self.kept.lock().unwrap_or_else(PoisonError::into_inner);
        let found = kept.iter().position(|(name, _)| name == played);
        let slot = found.map_or_else(Slot::default, |at| kept.remove(at).1);
        kept.push((played.into(), slot.clone()));
        let extra = kept.len().saturating_sub(KEPT);
        kept.drain(..extra);
        slot
    }

    /// The clip kept as `played`, or else the one at `url`. Browsers ask for
    /// one many times over, and give up and ask again, so it is fetched once
    /// and to the end.
    pub async fn get(&self, played: &str, url: url::Url) -> Result<Arc<Clip>, Missing> {
        let slot = self.slot(played);
        let mut held = slot.lock_owned().await;
        if let Some(clip) = &*held {
            return Ok(clip.clone());
        }
        let number = NEXT.fetch_add(1, Ordering::Relaxed);
        let path = self.folder.join(format!("{number}.mp4"));
        let client = self.client.clone();
        tokio::spawn(async move {
            let clip = Arc::new(fetch(&client, url, path).await?);
            *held = Some(clip.clone());
            Ok(clip)
        })
        .await
        .map_err(|err| Missing::Failed(err.to_string()))?
    }
}

/// Where Frigate at `base` gives what `camera` recorded between two moments.
pub fn address(base: &str, camera: &str, from: u64, to: u64) -> Result<url::Url, String> {
    let mut url = url::Url::parse(base).map_err(|err| err.to_string())?;
    url.path_segments_mut()
        .map_err(|()| "Frigate's address cannot be used.".to_string())?
        .pop_if_empty()
        .extend(["api", camera, "start", &from.to_string()])
        .extend(["end", &to.to_string(), "clip.mp4"]);
    Ok(url)
}

/// Runs file work off the async threads.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> io::Result<T> + Send + 'static,
) -> Result<T, Missing> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(io::Error::other)
        .and_then(|result| result)
        .map_err(|err| Missing::Failed(format!("The clip could not be kept: {err}")))
}

fn create(path: &Path) -> io::Result<fs::File> {
    if let Some(folder) = path.parent() {
        fs::create_dir_all(folder)?;
    }
    private_file(path)
}

async fn fetch(client: &reqwest::Client, url: url::Url, path: PathBuf) -> Result<Clip, Missing> {
    let lost = |err: reqwest::Error| {
        let cause = crate::frigate::describe(&err.without_url());
        Missing::Failed(format!("Frigate did not send the clip: {cause}"))
    };
    let mut response = client
        .get(url)
        .timeout(TIMEOUT)
        .send()
        .await
        .map_err(lost)?;
    match response.status().as_u16() {
        200..=299 => {}
        // Frigate says 400 or 404 when it has no recording of that time.
        400 | 404 => return Err(Missing::Gone),
        status => {
            return Err(Missing::Failed(format!(
                "Frigate answered with HTTP {status}."
            )));
        }
    }
    // Made first, so a part of a clip is deleted when the rest fails.
    let mut clip = Clip {
        path: path.clone(),
        size: 0,
    };
    let mut file = blocking(move || create(&path)).await?;
    let mut block = Vec::new();
    loop {
        let chunk = response.chunk().await.map_err(lost)?;
        let done = chunk.is_none();
        block.extend_from_slice(&chunk.unwrap_or_default());
        if done || block.len() >= BLOCK {
            clip.size += block.len() as u64;
            if clip.size > MAX_CLIP {
                return Err(Missing::Failed("The clip is too large to play.".into()));
            }
            let full = std::mem::take(&mut block);
            file = blocking(move || file.write_all(&full).map(|()| file)).await?;
        }
        if done {
            break;
        }
    }
    if clip.size == 0 {
        return Err(Missing::Gone);
    }
    Ok(clip)
}

#[cfg(test)]
pub mod tests {
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    use super::super::cert::tests::TempDir;
    use super::*;

    /// A stand-in Frigate that answers as `status` with `body` in chunks and
    /// no length, and counts its requests.
    pub async fn frigate(status: &'static str, body: &'static [u8]) -> (String, Arc<AtomicU64>) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let count = Arc::new(AtomicU64::new(0));
        let asked = count.clone();
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                asked.fetch_add(1, Ordering::Relaxed);
                let _ = stream.read(&mut [0; 4096]).await;
                let mut answer = format!(
                    "HTTP/1.1 {status}\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n"
                )
                .into_bytes();
                for part in body.chunks(3) {
                    answer.extend(format!("{:x}\r\n", part.len()).bytes());
                    answer.extend(part);
                    answer.extend(b"\r\n");
                }
                answer.extend(b"0\r\n\r\n");
                let _ = stream.write_all(&answer).await;
            }
        });
        (base, count)
    }

    #[tokio::test]
    async fn a_clip_is_fetched_once_and_deleted_after_use() {
        let dir = TempDir::new();
        let (base, count) = frigate("200 OK", b"0123456789").await;
        let clips = Clips::new(dir.0.clone()).unwrap();
        let url = |from| address(&base, "yard", from, 20).unwrap();
        // Asked again as its event goes on, it stays the same clip.
        let (first, again) = tokio::join!(clips.get("a", url(0)), clips.get("a", url(9)));
        let first = first.unwrap();
        assert_eq!((first.size, again.unwrap().size), (10, 10));
        assert_eq!(count.load(Ordering::Relaxed), 1);
        assert_eq!(fs::read(&first.path).unwrap(), b"0123456789");
        for from in 1..=4 {
            clips.get(&from.to_string(), url(from)).await.unwrap();
        }
        assert!(first.path.exists(), "still in use");
        let path = first.path.clone();
        drop(first);
        assert!(!path.exists());
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), KEPT);
        drop(clips);
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 0);
    }

    #[tokio::test]
    async fn a_clip_from_before_a_restart_leaves_the_new_one_alone() {
        let dir = TempDir::new();
        let (base, _) = frigate("200 OK", b"0123456789").await;
        let url = address(&base, "yard", 0, 20).unwrap();
        let before = Clips::new(dir.0.clone()).unwrap();
        let old = before.get("a", url.clone()).await.unwrap();
        let after = Clips::new(dir.0.clone()).unwrap();
        let new = after.get("a", url).await.unwrap();
        drop((before, old));
        assert_eq!(fs::read(&new.path).unwrap(), b"0123456789");
    }

    #[tokio::test]
    async fn a_recording_that_is_gone_is_told_apart_from_a_failure() {
        let dir = TempDir::new();
        let clips = Clips::new(dir.0.clone()).unwrap();
        for (status, body) in [
            ("404 Not Found", &b"{}"[..]),
            ("400 Bad Request", b"{}"),
            ("200 OK", b""),
        ] {
            let (base, _) = frigate(status, body).await;
            let url = address(&base, "yard", 0, 20).unwrap();
            assert_eq!(
                clips.get(status, url).await.unwrap_err(),
                Missing::Gone,
                "{status}"
            );
        }
        let (base, _) = frigate("500 Oops", b"").await;
        let url = address(&base, "yard", 0, 20).unwrap();
        let failed = clips.get("a", url).await.unwrap_err();
        assert_eq!(
            failed,
            Missing::Failed("Frigate answered with HTTP 500.".into())
        );
    }

    #[test]
    fn a_clip_s_address_keeps_frigate_s_path_and_escapes_the_camera() {
        let url = address("http://f:5000/frigate/", "front door", 10, 20).unwrap();
        assert_eq!(
            url.as_str(),
            "http://f:5000/frigate/api/front%20door/start/10/end/20/clip.mp4"
        );
    }
}
