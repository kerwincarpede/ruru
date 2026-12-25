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

pub const FOLDER: &str = "remote-clips";
const KEPT: usize = 80;
const SPACE: u64 = 4 * 1024 * 1024 * 1024;
const MAX_CLIP: u64 = 1024 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(180);
const BLOCK: usize = 1024 * 1024;

static NEXT: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Missing {
    Gone,
    Failed(String),
}

#[derive(Debug)]
pub struct Clip {
    pub path: PathBuf,
    pub size: u64,
}

impl AsRef<Path> for Clip {
    fn as_ref(&self) -> &Path {
        &self.path
    }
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
    kept: Mutex<Vec<(String, Slot)>>,
}

impl Clips {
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

    fn make_room(&self, space: u64) {
        let mut kept = self.kept.lock().unwrap_or_else(PoisonError::into_inner);
        let mut used = 0;
        for at in (0..kept.len()).rev() {
            let size = kept[at]
                .1
                .try_lock()
                .map_or(0, |held| held.as_ref().map_or(0, |clip| clip.size));
            used += size;
            if size > 0 && size < used && used > space {
                used -= size;
                kept.remove(at);
            }
        }
    }

    pub async fn get(&self, played: &str, url: url::Url) -> Result<Arc<Clip>, Missing> {
        let slot = self.slot(played);
        let mut held = slot.lock_owned().await;
        if let Some(clip) = &*held {
            return Ok(clip.clone());
        }
        let number = NEXT.fetch_add(1, Ordering::Relaxed);
        let path = self.folder.join(format!("{number}.mp4"));
        let (client, folder) = (self.client.clone(), self.folder.clone());
        let clip = tokio::spawn(async move {
            blocking(move || fs::create_dir_all(folder)).await?;
            let clip = Arc::new(fetch(&client, url, path).await?);
            *held = Some(clip.clone());
            Ok(clip)
        })
        .await
        .map_err(|err| Missing::Failed(err.to_string()))??;
        self.make_room(SPACE);
        Ok(clip)
    }
}

pub fn address(
    base: &str,
    camera: &str,
    from: impl ToString,
    to: impl ToString,
) -> Result<url::Url, String> {
    let mut url = url::Url::parse(base).map_err(|err| err.to_string())?;
    url.path_segments_mut()
        .map_err(|()| "Frigate's address cannot be used.".to_string())?
        .pop_if_empty()
        .extend(["api", camera, "start", &from.to_string()])
        .extend(["end", &to.to_string(), "clip.mp4"]);
    Ok(url)
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> io::Result<T> + Send + 'static,
) -> Result<T, Missing> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(io::Error::other)
        .and_then(|result| result)
        .map_err(|err| Missing::Failed(format!("The clip could not be kept: {err}")))
}

pub async fn fetch(
    client: &reqwest::Client,
    url: url::Url,
    path: PathBuf,
) -> Result<Clip, Missing> {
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
        400 | 404 => return Err(Missing::Gone),
        status => {
            return Err(Missing::Failed(format!(
                "Frigate answered with HTTP {status}."
            )));
        }
    }
    let mut clip = Clip {
        path: path.clone(),
        size: 0,
    };
    let mut file = blocking(move || private_file(&path)).await?;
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
        let (first, again) = tokio::join!(clips.get("a", url(0)), clips.get("a", url(9)));
        let first = first.unwrap();
        assert_eq!((first.size, again.unwrap().size), (10, 10));
        assert_eq!(count.load(Ordering::Relaxed), 1);
        assert_eq!(fs::read(&first.path).unwrap(), b"0123456789");
        for from in 1..=KEPT as u64 {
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
    async fn the_oldest_clips_make_room_for_newer_ones() {
        let dir = TempDir::new();
        let (base, count) = frigate("200 OK", b"0123456789").await;
        let clips = Clips::new(dir.0.clone()).unwrap();
        let get = |name: &'static str| clips.get(name, address(&base, "yard", 0, 20).unwrap());
        for name in ["a", "b", "c", "a"] {
            get(name).await.unwrap();
        }
        clips.make_room(20);
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 2);
        for name in ["c", "a"] {
            get(name).await.unwrap();
        }
        assert_eq!(count.load(Ordering::Relaxed), 3, "the oldest one went");
        clips.make_room(5);
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 1, "one always stays");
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
