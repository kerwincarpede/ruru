//! The files of an incident a signed-in browser loads by address: pictures,
//! recorded clips and the report. Part of a clip can be asked for, which an
//! iPhone needs to play it.

use std::{
    fs,
    io::{self, Read, Seek, SeekFrom},
    pin::Pin,
    sync::Arc,
    task::{Context, Poll},
};

use http_body_util::Full;
use hyper::body::{Body, Bytes, Frame, SizeHint};
use tokio::sync::mpsc;

use super::clips::Clip;

/// How much of a file is read at a time, in bytes.
const BLOCK: usize = 64 * 1024;

/// What an address under `/files/` names.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Wanted {
    Picture {
        incident: String,
        token: String,
    },
    /// The clip of the event that began on `camera` at `at`. Its place in the
    /// list would not do: the report can put the events in another order.
    /// `play` tells one playing from the next. All its parts come from the
    /// same recording, though an event that goes on has more by then.
    Clip {
        incident: String,
        camera: String,
        at: u64,
        play: u64,
    },
    Report {
        incident: String,
    },
}

impl Wanted {
    /// Reads `<incident>/<token>.jpg`, `<incident>/clip-<at>-<play>-<camera>.mp4`
    /// or `<incident>/report.html`. Frigate allows only the letters, digits,
    /// `-` and `_` taken here in a camera's name. Mirrored by
    /// `src/browser/incidentData.ts`.
    pub fn parse(path: &str) -> Option<Self> {
        let (incident, file) = path.split_once('/')?;
        if !is_incident(incident) {
            return None;
        }
        let incident = incident.to_string();
        if file == "report.html" {
            return Some(Self::Report { incident });
        }
        if let Some(token) = file.strip_suffix(".jpg") {
            let known = token.len() == 32 && token.bytes().all(|b| b.is_ascii_hexdigit());
            let token = token.to_string();
            return known.then_some(Self::Picture { incident, token });
        }
        let clip = file.strip_prefix("clip-")?.strip_suffix(".mp4")?;
        let mut parts = clip.splitn(3, '-');
        let (at, play, camera) = (parts.next()?, parts.next()?, parts.next()?);
        let digits = |text: &str| text.bytes().all(|b| b.is_ascii_digit());
        let named = |b: u8| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_');
        if !digits(at) || !digits(play) || camera.is_empty() || !camera.bytes().all(named) {
            return None;
        }
        Some(Self::Clip {
            incident,
            camera: camera.into(),
            at: at.parse().ok()?,
            play: play.parse().ok()?,
        })
    }
}

/// Whether `id` could name an incident.
pub fn is_incident(id: &str) -> bool {
    (1..=40).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b) || b == b'-')
}

/// What a file holds.
#[derive(Debug)]
pub enum File {
    Picture(Vec<u8>),
    Clip(Arc<Clip>),
    /// A report, saved under this name.
    Report {
        name: String,
        html: String,
    },
}

/// The part of `size` bytes that a `Range` header asks for, as its first and
/// last byte. `None` for the whole, which is also what an unclear one gets,
/// and an error for a part that is not there.
pub fn range(header: Option<&str>, size: u64) -> Result<Option<(u64, u64)>, ()> {
    let Some((first, last)) = header
        .and_then(|header| header.trim().strip_prefix("bytes="))
        .filter(|parts| !parts.contains(','))
        .and_then(|part| part.split_once('-'))
    else {
        return Ok(None);
    };
    let read = |text: &str| -> Option<Option<u64>> {
        match text.trim() {
            "" => Some(None),
            text if text.bytes().all(|b| b.is_ascii_digit()) => {
                Some(Some(text.parse().unwrap_or(u64::MAX)))
            }
            _ => None,
        }
    };
    let (Some(first), Some(last)) = (read(first), read(last)) else {
        return Ok(None);
    };
    let end = size.saturating_sub(1);
    let part = match (first, last) {
        (None, None) => return Ok(None),
        (Some(first), Some(last)) if last < first => return Ok(None),
        (None, Some(0)) => return Err(()),
        (None, Some(count)) => (size.saturating_sub(count), end),
        (Some(first), last) => (first, last.unwrap_or(end).min(end)),
    };
    if size == 0 || part.0 > end {
        return Err(());
    }
    Ok(Some(part))
}

/// The body of an answer: held whole, read from a clip as it is sent, or one
/// that goes on until either side ends it.
pub enum Contents {
    Whole(Full<Bytes>),
    Part {
        left: u64,
        blocks: mpsc::Receiver<io::Result<Bytes>>,
    },
    Endless(mpsc::Receiver<Bytes>),
}

impl Contents {
    /// `clip` from byte `first` to byte `last`.
    pub fn part(clip: Arc<Clip>, first: u64, last: u64) -> Self {
        let left = last + 1 - first;
        let (send, blocks) = mpsc::channel(2);
        tokio::task::spawn_blocking(move || {
            let read = || -> io::Result<()> {
                let mut file = fs::File::open(&clip.path)?;
                file.seek(SeekFrom::Start(first))?;
                let mut left = left;
                while left > 0 {
                    let size = usize::try_from(left).map_or(BLOCK, |left| left.min(BLOCK));
                    let mut block = vec![0; size];
                    file.read_exact(&mut block)?;
                    left -= size as u64;
                    if send.blocking_send(Ok(block.into())).is_err() {
                        // The browser has seen enough.
                        break;
                    }
                }
                Ok(())
            };
            if let Err(err) = read() {
                let _ = send.blocking_send(Err(err));
            }
        });
        Self::Part { left, blocks }
    }
}

impl Body for Contents {
    type Data = Bytes;
    type Error = io::Error;

    fn poll_frame(
        self: Pin<&mut Self>,
        context: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, io::Error>>> {
        match self.get_mut() {
            Self::Whole(body) => Pin::new(body)
                .poll_frame(context)
                .map_err(|never| match never {}),
            Self::Part { left, blocks } => blocks.poll_recv(context).map(|block| match block {
                Some(Ok(block)) => {
                    *left = left.saturating_sub(block.len() as u64);
                    Some(Ok(Frame::data(block)))
                }
                Some(Err(err)) => Some(Err(err)),
                None if *left > 0 => Some(Err(io::ErrorKind::UnexpectedEof.into())),
                None => None,
            }),
            Self::Endless(blocks) => blocks
                .poll_recv(context)
                .map(|block| block.map(|block| Ok(Frame::data(block)))),
        }
    }

    fn is_end_stream(&self) -> bool {
        match self {
            Self::Whole(body) => body.is_end_stream(),
            Self::Part { left, .. } => *left == 0,
            Self::Endless(_) => false,
        }
    }

    fn size_hint(&self) -> SizeHint {
        match self {
            Self::Whole(body) => body.size_hint(),
            Self::Part { left, .. } => SizeHint::with_exact(*left),
            Self::Endless(_) => SizeHint::default(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses_name_one_incident_s_files_and_nothing_else() {
        let token = "0123456789abcdef0123456789abcdef";
        let incident = "1000-ab".to_string();
        assert_eq!(
            Wanted::parse(&format!("1000-ab/{token}.jpg")),
            Some(Wanted::Picture {
                incident: incident.clone(),
                token: token.into()
            })
        );
        assert_eq!(
            Wanted::parse("1000-ab/clip-1003-1017-front-gate_2.mp4"),
            Some(Wanted::Clip {
                incident: incident.clone(),
                camera: "front-gate_2".into(),
                at: 1003,
                play: 1017,
            })
        );
        assert_eq!(
            Wanted::parse("1000-ab/report.html"),
            Some(Wanted::Report { incident })
        );
        for bad in [
            "",
            "1000-ab",
            "../report.html",
            "1000-ab/../report.html",
            "1000-ab/incident.json",
            "1000-ab/x.jpg",
            "1000-ab/clip-1.mp4",
            "1000-ab/clip-1-2.mp4",
            "1000-ab/clip-1-2-.mp4",
            "1000-ab/clip--2-yard.mp4",
            "1000-ab/clip-+1-2-yard.mp4",
            "1000-ab/clip-1-2-a%2Fb.mp4",
        ] {
            assert_eq!(Wanted::parse(bad), None, "{bad}");
        }
    }

    #[test]
    fn ranges_are_read_as_browsers_send_them() {
        for (header, expected) in [
            (None, Ok(None)),
            (Some("bytes=0-1"), Ok(Some((0, 1)))),
            (Some("bytes=4-"), Ok(Some((4, 9)))),
            (Some("bytes=4-99"), Ok(Some((4, 9)))),
            (Some("bytes=-3"), Ok(Some((7, 9)))),
            (Some("bytes=-99"), Ok(Some((0, 9)))),
            (Some("bytes=10-"), Err(())),
            (Some("bytes=-0"), Err(())),
            (Some("bytes=5-4"), Ok(None)),
            (Some("bytes=0-1,4-5"), Ok(None)),
            (Some("bytes=-"), Ok(None)),
            (Some("bytes=a-b"), Ok(None)),
            (Some("items=0-1"), Ok(None)),
        ] {
            assert_eq!(range(header, 10), expected, "{header:?}");
        }
        assert_eq!(range(Some("bytes=0-"), 0), Err(()));
    }
}
