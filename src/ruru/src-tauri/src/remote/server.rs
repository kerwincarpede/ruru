//! The HTTPS server behind the user's reverse proxy. It drops connections
//! from anywhere but the proxy, answers only for the saved address, and
//! hands signed-in requests to its [`Backend`].

use std::{
    collections::HashMap,
    convert::Infallible,
    future::Future,
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::{Duration, Instant},
};

use http_body_util::{BodyExt, Limited};
use hyper::{
    Method, Request, Response, StatusCode,
    body::{Bytes, Incoming},
    header::{self, HeaderMap, HeaderValue},
    http::request::Parts,
    service::service_fn,
};
use hyper_util::rt::{TokioIo, TokioTimer};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::{OwnedSemaphorePermit, Semaphore, mpsc, watch},
    task::JoinSet,
};
use tokio_rustls::TlsAcceptor;

use super::{
    auth::{self, Sessions},
    browser,
    files::{self, Contents, File, Wanted},
};

/// The session cookie. The prefix makes browsers insist on HTTPS and this
/// exact host.
const COOKIE: &str = "__Host-ruru";
/// The largest request body.
const MAX_BODY: usize = 64 * 1024;
/// Connections answered at once.
const CONNECTIONS: usize = 64;
/// Browsers told of changes at once. Each holds a connection.
const FOLLOWERS: usize = 16;
/// How often to look for a change to tell them of.
const LOOK_EVERY: Duration = Duration::from_millis(300);
/// How often to write to one when nothing changes, so neither the proxy nor
/// this server takes the connection for a dead one.
const QUIET: Duration = Duration::from_secs(15);
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);
/// How long a connection may wait for its next request: longer than the two
/// minutes Caddy keeps one, so Caddy never sends on one just closed.
const IDLE_TIMEOUT: Duration = Duration::from_secs(180);
/// How long a request's body may take to arrive.
const BODY_TIMEOUT: Duration = Duration::from_secs(30);
const CROSS_ORIGIN: header::HeaderName =
    header::HeaderName::from_static("cross-origin-resource-policy");
/// How long a request may take before the browser has to ask for its answer
/// again. Phones give up on one after a minute, and an AI can need longer.
const PATIENCE: Duration = if cfg!(test) {
    Duration::from_millis(200)
} else {
    Duration::from_secs(20)
};
/// How long the answer to slower work is kept after a browser last asked for it.
const KEEP_WORK: Duration = Duration::from_secs(10 * 60);
/// The hash allows the styles of a security agent's report, which the page
/// shows in a frame of its own. A test in `security/render.rs` compares them.
pub const CONTENT_POLICY: &str = "default-src 'none'; script-src 'self'; style-src 'self' 'sha256-RCHJLFztkQA34mqV2e/m5js6yI9m1lgQ+DuhSGZ2A4o='; font-src 'self' data:; img-src 'self' data:; media-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/// Why a request to the backend failed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refused {
    /// A browser may not ask for this.
    Unknown,
    /// Frigate no longer has the recording.
    Gone,
    /// Frigate has yet to save the recording.
    NotYet,
    /// It needs the remote access password again.
    Unconfirmed,
    /// It was tried and failed, with a message for the user.
    Failed(String),
}

/// What the server serves: Ruru in the app, a fake in tests.
pub trait Backend: Send + Sync + 'static {
    /// A page file and its media type.
    fn asset(&self, path: &str) -> Option<(Vec<u8>, String)>;
    /// Carries out a signed-in browser's request. `confirmed` when the
    /// remote access password came with it.
    fn run(
        &self,
        name: &str,
        args: Value,
        confirmed: bool,
    ) -> impl Future<Output = Result<Value, Refused>> + Send;
    /// A number that is another one after the incidents changed.
    fn changed(&self) -> impl Future<Output = u64> + Send;
    /// One of an incident's files, for a signed-in browser.
    fn file(&self, wanted: Wanted) -> impl Future<Output = Result<File, Refused>> + Send;
}

/// Who may connect, and as what.
#[derive(Debug, Clone)]
pub struct Access {
    /// The only address connections are taken from.
    pub proxy: IpAddr,
    /// The page's origin, such as `https://ruru.example.net`.
    pub origin: String,
    /// The host in that origin, as browsers send it.
    pub host: String,
    pub password_hash: String,
}

struct Shared<B> {
    access: Access,
    backend: B,
    sessions: SharedSessions,
    /// One password is checked at a time, so guesses can't pile up.
    signing_in: tokio::sync::Mutex<()>,
    /// Requests still being carried out, or done since, by the name the
    /// browser asks for them with, and when it last did.
    work: Mutex<HashMap<String, (Instant, Work)>>,
    followers: Arc<Semaphore>,
}

/// A request being carried out, with its answer once it is done. It goes on
/// when the browser leaves, so nothing is left half changed, and the answer
/// can be read again when one got lost on the way.
type Work = watch::Receiver<Option<Result<Value, Refused>>>;

/// The browsers signed in, which outlive the server when it restarts.
pub type SharedSessions = Arc<Mutex<Sessions>>;

/// Locks the sessions, whatever happened to the last holder.
pub fn lock(sessions: &SharedSessions) -> MutexGuard<'_, Sessions> {
    sessions.lock().unwrap_or_else(PoisonError::into_inner)
}

impl<B> Shared<B> {
    fn sessions(&self) -> MutexGuard<'_, Sessions> {
        lock(&self.sessions)
    }

    /// The slow work, without what no browser has asked for lately.
    fn work(&self) -> MutexGuard<'_, HashMap<String, (Instant, Work)>> {
        let now = Instant::now();
        let mut kept = self.work.lock().unwrap_or_else(PoisonError::into_inner);
        kept.retain(|_, (since, _)| now.duration_since(*since) < KEEP_WORK);
        kept
    }

    /// The work called `id`, which stays for the next time.
    fn asked_again(&self, id: &str) -> Option<Work> {
        let mut kept = self.work();
        let (since, work) = kept.get_mut(id)?;
        *since = Instant::now();
        Some(work.clone())
    }
}

/// Listens on `port` where `proxy` can reach it: this computer alone when
/// the proxy runs on it.
pub async fn bind(proxy: IpAddr, port: u16) -> std::io::Result<TcpListener> {
    let ip: IpAddr = match proxy {
        IpAddr::V4(ip) if ip.is_loopback() => ip.into(),
        IpAddr::V6(ip) if ip.is_loopback() => ip.into(),
        IpAddr::V4(_) => Ipv4Addr::UNSPECIFIED.into(),
        IpAddr::V6(_) => Ipv6Addr::UNSPECIFIED.into(),
    };
    TcpListener::bind(SocketAddr::new(ip, port)).await
}

/// Answers the proxy until it is dropped, which also ends every connection.
pub async fn serve<B: Backend>(
    listener: TcpListener,
    tls: Arc<rustls::ServerConfig>,
    access: Access,
    sessions: SharedSessions,
    backend: B,
) {
    let acceptor = TlsAcceptor::from(tls);
    let slots = Arc::new(Semaphore::new(CONNECTIONS));
    let shared = Arc::new(Shared {
        access,
        backend,
        sessions,
        signing_in: tokio::sync::Mutex::default(),
        work: Mutex::default(),
        followers: Arc::new(Semaphore::new(FOLLOWERS)),
    });
    let mut connections = JoinSet::new();
    loop {
        while connections.try_join_next().is_some() {}
        let (stream, peer) = match listener.accept().await {
            Ok(accepted) => accepted,
            // Such as too many open files; give it time to pass.
            Err(_) => {
                tokio::time::sleep(Duration::from_secs(1)).await;
                continue;
            }
        };
        if peer.ip().to_canonical() != shared.access.proxy {
            continue;
        }
        let Ok(slot) = slots.clone().try_acquire_owned() else {
            continue;
        };
        let (acceptor, shared) = (acceptor.clone(), shared.clone());
        connections.spawn(async move {
            let _slot = slot;
            connection(stream, acceptor, shared).await;
        });
    }
}

async fn connection<B: Backend>(stream: TcpStream, acceptor: TlsAcceptor, shared: Arc<Shared<B>>) {
    let handshake = tokio::time::timeout(HANDSHAKE_TIMEOUT, acceptor.accept(stream));
    let Ok(Ok(stream)) = handshake.await else {
        return;
    };
    let service = service_fn(move |request| {
        let shared = shared.clone();
        async move { Ok::<_, Infallible>(respond(&shared, request).await) }
    });
    // A dropped connection is the proxy's business.
    let _ = hyper::server::conn::http1::Builder::new()
        .timer(TokioTimer::new())
        .header_read_timeout(IDLE_TIMEOUT)
        .serve_connection(TokioIo::new(stream), service)
        .await;
}

type Answer = Response<Contents>;

fn answer(status: StatusCode, media: &str, body: impl Into<Bytes>) -> Answer {
    let mut answer = Response::new(Contents::Whole(body.into().into()));
    *answer.status_mut() = status;
    if let Ok(media) = HeaderValue::from_str(media) {
        answer.headers_mut().insert(header::CONTENT_TYPE, media);
    }
    answer
}

fn message(status: StatusCode, text: &str) -> Answer {
    answer(status, "text/plain; charset=utf-8", text.to_string())
}

/// The answer to a request the backend did not carry out.
fn refused(refused: Refused, unknown: &str) -> Answer {
    match refused {
        Refused::Failed(text) => message(StatusCode::UNPROCESSABLE_ENTITY, &text),
        Refused::Gone => message(StatusCode::GONE, "Frigate no longer has this recording."),
        Refused::NotYet => message(
            StatusCode::CONFLICT,
            "Frigate has not saved this recording yet. Try again in a moment.",
        ),
        Refused::Unconfirmed => message(
            StatusCode::FORBIDDEN,
            "Enter the remote access password again.",
        ),
        Refused::Unknown => message(StatusCode::NOT_FOUND, unknown),
    }
}

fn ok(value: &Value) -> Answer {
    answer(StatusCode::OK, "application/json", value.to_string())
}

fn cookie(token: &str, seconds: u64) -> Option<HeaderValue> {
    HeaderValue::from_str(&format!(
        "{COOKIE}={token}; Path=/; Max-Age={seconds}; Secure; HttpOnly; SameSite=Strict"
    ))
    .ok()
}

/// The session token in a request's cookies.
fn token(headers: &HeaderMap) -> Option<&str> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(';'))
        .find_map(|pair| pair.trim().strip_prefix(COOKIE)?.strip_prefix('='))
}

/// The host a request was made to, without its port. Caddy's `{host}`
/// leaves the port out, so it can't be compared.
fn asked_host(headers: &HeaderMap) -> Option<&str> {
    let host = headers.get(header::HOST)?.to_str().ok()?;
    match host.rsplit_once(':') {
        Some((name, port)) if port.bytes().all(|b| b.is_ascii_digit()) => Some(name),
        _ => Some(host),
    }
}

async fn respond<B: Backend>(shared: &Arc<Shared<B>>, request: Request<Incoming>) -> Answer {
    // The body is read before anything is refused. Hyper closes a connection
    // whose request was not read to its end, and a proxy that sends its next
    // request on it would answer the browser with a 502.
    let (request, body) = request.into_parts();
    let mut answer = match read(body).await {
        Ok(body) => route(shared, &request, &body).await,
        Err((status, text)) => {
            let mut refused = message(status, text);
            let close = HeaderValue::from_static("close");
            refused.headers_mut().insert(header::CONNECTION, close);
            refused
        }
    };
    let headers = answer.headers_mut();
    for (name, value) in [
        (header::CONTENT_SECURITY_POLICY, CONTENT_POLICY),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::REFERRER_POLICY, "same-origin"),
        // Other websites may not show what is here.
        (CROSS_ORIGIN, "same-origin"),
    ] {
        headers.insert(name, HeaderValue::from_static(value));
    }
    headers
        .entry(header::CACHE_CONTROL)
        .or_insert(HeaderValue::from_static("no-store"));
    answer
}

/// The whole body, or why it is refused.
async fn read(body: Incoming) -> Result<Bytes, (StatusCode, &'static str)> {
    let body = Limited::new(body, MAX_BODY).collect();
    match tokio::time::timeout(BODY_TIMEOUT, body).await {
        Ok(Ok(body)) => Ok(body.to_bytes()),
        Ok(Err(_)) => Err((StatusCode::PAYLOAD_TOO_LARGE, "The request is too large.")),
        Err(_) => Err((StatusCode::REQUEST_TIMEOUT, "The request took too long.")),
    }
}

async fn route<B: Backend>(shared: &Arc<Shared<B>>, request: &Parts, body: &[u8]) -> Answer {
    let host = asked_host(&request.headers);
    if !host.is_some_and(|host| host.eq_ignore_ascii_case(&shared.access.host)) {
        return message(
            StatusCode::MISDIRECTED_REQUEST,
            "This is not the address saved in Settings → Remote access.",
        );
    }
    let path = request.uri.path();
    if let Some(name) = path.strip_prefix("/files/") {
        return file(shared, request, name).await;
    }
    if path == "/changes" {
        return changes(shared, request);
    }
    let Some(action) = path.strip_prefix("/api/") else {
        return page(shared, &request.method, path);
    };
    if request.method != Method::POST {
        return message(StatusCode::METHOD_NOT_ALLOWED, "Not allowed.");
    }
    // Browsers name the page a request came from, so another website can't
    // use this one's session.
    let origin = request.headers.get(header::ORIGIN);
    if !origin.is_some_and(|origin| origin == shared.access.origin.as_str()) {
        return message(
            StatusCode::FORBIDDEN,
            "This request came from another address.",
        );
    }
    let token = token(&request.headers).unwrap_or_default();
    let signed_in = shared.sessions().touch(token, auth::now());
    if action != "sign-in" && !signed_in {
        return message(StatusCode::UNAUTHORIZED, "Sign in first.");
    }
    let browser = request
        .headers
        .get(header::USER_AGENT)
        .and_then(|agent| agent.to_str().ok())
        .map_or_else(|| browser::name(""), browser::name);
    if let Some(name) = action.strip_prefix("confirmed/") {
        let Ok(Confirmed { password, args }) = serde_json::from_slice(body) else {
            return message(StatusCode::BAD_REQUEST, "The request is not valid.");
        };
        // Not 401, which would sign this browser out.
        if let Some(refusal) = check_password(shared, password, StatusCode::FORBIDDEN).await {
            return refusal;
        }
        return command(shared, name, args, true).await;
    }
    match action.strip_prefix("command/") {
        Some(name) => {
            let Ok(args) = serde_json::from_slice(body) else {
                return message(StatusCode::BAD_REQUEST, "The request is not valid.");
            };
            command(shared, name, args, false).await
        }
        None if action == "work" => {
            let Ok(Asked { id }) = serde_json::from_slice(body) else {
                return message(StatusCode::BAD_REQUEST, "The request is not valid.");
            };
            let work = shared.asked_again(&id);
            match work {
                Some(work) => wait(shared, work, Some(id)).await,
                None => message(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "Ruru lost track of this. Check whether it was done before you try again.",
                ),
            }
        }
        None if action == "sign-in" => sign_in(shared, body, browser, token).await,
        None if action == "browsers" => browsers(shared, token),
        None if action == "sign-out-browser" => {
            let Ok(SignOutBrowser { id }) = serde_json::from_slice(body) else {
                return message(StatusCode::BAD_REQUEST, "The request is not valid.");
            };
            let closed = shared.sessions().close_id(&id, auth::now());
            match closed {
                Ok(()) => browsers(shared, token),
                Err(err) => message(StatusCode::INTERNAL_SERVER_ERROR, &err),
            }
        }
        None if action == "sign-out" => {
            let closed = shared.sessions().close(token, auth::now());
            let mut answer = match closed {
                Ok(()) => ok(&Value::Null),
                Err(err) => message(StatusCode::INTERNAL_SERVER_ERROR, &err),
            };
            if let Some(cookie) = cookie("", 0) {
                answer.headers_mut().insert(header::SET_COOKIE, cookie);
            }
            answer
        }
        None => message(StatusCode::NOT_FOUND, "Not found."),
    }
}

/// Carries out the command called `name` and answers with what it gives.
async fn command<B: Backend>(
    shared: &Arc<Shared<B>>,
    name: &str,
    args: Value,
    confirmed: bool,
) -> Answer {
    let (backend, name) = (shared.clone(), name.to_string());
    let (done, work) = watch::channel(None);
    tokio::spawn(async move {
        let result = backend.backend.run(&name, args, confirmed).await;
        done.send_replace(Some(result));
    });
    wait(shared, work, None).await
}

/// Answers with what `work` gives, or, when it takes long, with the name to
/// ask for it again: `id` once it has one.
async fn wait<B>(shared: &Shared<B>, mut work: Work, id: Option<String>) -> Answer {
    let done = tokio::time::timeout(PATIENCE, work.wait_for(Option::is_some))
        .await
        .map(|done| done.map(|result| result.clone()));
    let result = match done {
        Ok(Ok(result)) => result,
        // It ended without an answer.
        Ok(Err(_)) => {
            return message(StatusCode::INTERNAL_SERVER_ERROR, "Ruru could not do this.");
        }
        Err(_) => None,
    };
    match result {
        Some(Ok(value)) => ok(&value),
        Some(Err(err)) => refused(err, "This can only be done on Ruru’s computer."),
        None => match id.map_or_else(auth::random_id, Ok) {
            Ok(id) => {
                shared.work().insert(id.clone(), (Instant::now(), work));
                let body = json!({ "work": id }).to_string();
                answer(StatusCode::ACCEPTED, "application/json", body)
            }
            Err(err) => message(StatusCode::INTERNAL_SERVER_ERROR, &err),
        },
    }
}

/// The browsers signed in, for the one with `token`.
fn browsers<B>(shared: &Shared<B>, token: &str) -> Answer {
    ok(&json!(shared.sessions().browsers(token, auth::now())))
}

/// Whether `path` is one the page shows itself, by reading its address.
/// Mirrored by the addresses in `src/browser/address.ts`.
fn is_page(path: &str) -> bool {
    let name = match path {
        "/" | "/wall" | "/wall/" | "/settings" | "/incidents" | "/incidents/" => return true,
        _ => path.strip_prefix("/settings/"),
    };
    if let Some(id) = path.strip_prefix("/incidents/") {
        return files::is_incident(id.trim_end_matches('/'));
    }
    name.is_some_and(|name| {
        name.bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte == b'-')
    })
}

/// Tells a signed-in browser each time the incidents changed, for as long as
/// it listens. It says no more than that; the browser then asks.
fn changes<B: Backend>(shared: &Arc<Shared<B>>, request: &Parts) -> Answer {
    if request.method != Method::GET {
        return message(StatusCode::METHOD_NOT_ALLOWED, "Not allowed.");
    }
    let token = token(&request.headers).unwrap_or_default();
    if !shared.sessions().touch(token, auth::now()) {
        return message(StatusCode::UNAUTHORIZED, "Sign in first.");
    }
    let Ok(place) = shared.followers.clone().try_acquire_owned() else {
        return message(
            StatusCode::SERVICE_UNAVAILABLE,
            "Too many browsers are listening.",
        );
    };
    let (send, blocks) = mpsc::channel(1);
    tokio::spawn(follow(shared.clone(), token.to_string(), send, place));
    let mut answer = answer(StatusCode::OK, "text/event-stream", Bytes::new());
    *answer.body_mut() = Contents::Endless(blocks);
    // nginx would hold the words back until it has many.
    let buffering = header::HeaderName::from_static("x-accel-buffering");
    let headers = answer.headers_mut();
    headers.insert(buffering, HeaderValue::from_static("no"));
    answer
}

/// Writes to a browser that listens until it leaves or is signed out.
async fn follow<B: Backend>(
    shared: Arc<Shared<B>>,
    token: String,
    send: mpsc::Sender<Bytes>,
    _place: OwnedSemaphorePermit,
) {
    let mut seen = None;
    let mut said = Instant::now();
    while shared.sessions().holds(&token, auth::now()) {
        let stamp = Some(shared.backend.changed().await);
        // One that connects again may have missed something, so it hears of a
        // change at once.
        let words = match seen {
            None => "retry: 3000\ndata: changed\n\n",
            _ if seen != stamp => "data: changed\n\n",
            _ if said.elapsed() >= QUIET => ":\n\n",
            _ => "",
        };
        seen = stamp;
        if !words.is_empty() {
            said = Instant::now();
            if send
                .send(Bytes::from_static(words.as_bytes()))
                .await
                .is_err()
            {
                return;
            }
        }
        tokio::select! {
            () = tokio::time::sleep(LOOK_EVERY) => {}
            () = send.closed() => return,
        }
    }
}

/// One of an incident's files, only for a browser that is signed in.
async fn file<B: Backend>(shared: &Shared<B>, request: &Parts, name: &str) -> Answer {
    if !matches!(request.method, Method::GET | Method::HEAD) {
        return message(StatusCode::METHOD_NOT_ALLOWED, "Not allowed.");
    }
    let headers = &request.headers;
    let token = token(headers).unwrap_or_default();
    if !shared.sessions().touch(token, auth::now()) {
        return message(StatusCode::UNAUTHORIZED, "Sign in first.");
    }
    let Some(wanted) = Wanted::parse(name) else {
        return message(StatusCode::NOT_FOUND, "Not found.");
    };
    let range = headers
        .get(header::RANGE)
        .and_then(|range| range.to_str().ok());
    match shared.backend.file(wanted).await {
        Ok(File::Picture(jpeg)) => answer(StatusCode::OK, "image/jpeg", jpeg),
        Ok(File::Report { name, html }) => {
            let mut answer = answer(StatusCode::OK, "text/html; charset=utf-8", html);
            if let Ok(value) = HeaderValue::from_str(&format!("attachment; filename=\"{name}\"")) {
                let headers = answer.headers_mut();
                headers.insert(header::CONTENT_DISPOSITION, value);
            }
            answer
        }
        Ok(File::Clip(clip)) => {
            let size = clip.size;
            let (status, first, last) = match files::range(range, size) {
                Ok(Some((first, last))) => (StatusCode::PARTIAL_CONTENT, first, last),
                Ok(None) => (StatusCode::OK, 0, size.saturating_sub(1)),
                Err(()) => {
                    let mut answer = message(StatusCode::RANGE_NOT_SATISFIABLE, "Not found.");
                    set_range(&mut answer, &format!("bytes */{size}"));
                    return answer;
                }
            };
            let mut answer = answer(status, "video/mp4", Bytes::new());
            *answer.body_mut() = Contents::part(clip, first, last);
            let headers = answer.headers_mut();
            headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
            if status == StatusCode::PARTIAL_CONTENT {
                set_range(&mut answer, &format!("bytes {first}-{last}/{size}"));
            }
            answer
        }
        Err(err) => refused(err, "Not found."),
    }
}

fn set_range(answer: &mut Answer, range: &str) {
    if let Ok(range) = HeaderValue::from_str(range) {
        answer.headers_mut().insert(header::CONTENT_RANGE, range);
    }
}

/// The page and its files. They hold nothing private, so they need no
/// sign-in.
fn page<B: Backend>(shared: &Shared<B>, method: &Method, path: &str) -> Answer {
    if !matches!(*method, Method::GET | Method::HEAD) {
        return message(StatusCode::METHOD_NOT_ALLOWED, "Not allowed.");
    }
    let bundled = path.starts_with("/assets/") && !path.contains("..");
    let file = match path {
        _ if is_page(path) => "/index.html",
        "/icon.png" => path,
        _ if bundled => path,
        _ => return message(StatusCode::NOT_FOUND, "Not found."),
    };
    let Some((bytes, media)) = shared.backend.asset(file) else {
        return message(StatusCode::NOT_FOUND, "Not found.");
    };
    // Tauri answers an unknown file with the page itself.
    if bundled && media.starts_with("text/html") {
        return message(StatusCode::NOT_FOUND, "Not found.");
    }
    let bytes = if file == "/index.html" {
        for_browsers(bytes)
    } else {
        bytes
    };
    let mut answer = answer(StatusCode::OK, &media, bytes);
    if bundled {
        // Their names change with their contents.
        answer.headers_mut().insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("public, max-age=31536000, immutable"),
        );
    }
    answer
}

/// The page marked as a browser's, so its colours are there before its
/// script runs. `src/browser/theme.css` has them.
fn for_browsers(html: Vec<u8>) -> Vec<u8> {
    match String::from_utf8(html) {
        Ok(html) => html
            .replacen("<html", "<html class=\"is-browser\"", 1)
            .into_bytes(),
        Err(err) => err.into_bytes(),
    }
}

#[derive(Deserialize)]
struct SignIn {
    password: String,
    /// Keep me signed in was ticked.
    #[serde(default)]
    keep: bool,
}

/// A command with the remote access password typed again.
#[derive(Deserialize)]
struct Confirmed {
    password: String,
    args: Value,
}

/// Slow work, by the name it was given.
#[derive(Deserialize)]
struct Asked {
    id: String,
}

#[derive(Deserialize)]
struct SignOutBrowser {
    id: String,
}

/// Checks the remote access password, or gives the answer that refuses it,
/// which has the status `wrong` for a wrong one.
async fn check_password<B>(
    shared: &Shared<B>,
    password: String,
    wrong: StatusCode,
) -> Option<Answer> {
    let _turn = shared.signing_in.lock().await;
    if shared.sessions().attempts.paused(Instant::now()) {
        return Some(message(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many wrong passwords. Try again in a minute.",
        ));
    }
    let hash = shared.access.password_hash.clone();
    let right = tokio::task::spawn_blocking(move || auth::matches(&hash, &password))
        .await
        .unwrap_or(false);
    let mut sessions = shared.sessions();
    if right {
        sessions.attempts.passed();
        None
    } else {
        sessions.attempts.failed(Instant::now());
        Some(message(wrong, "The password is not right."))
    }
}

/// Signs `browser` in when the password is right. `before` is the token it
/// already had, if any, whose session the new one replaces.
async fn sign_in<B: Backend>(
    shared: &Shared<B>,
    body: &[u8],
    browser: String,
    before: &str,
) -> Answer {
    let Ok(SignIn { password, keep }) = serde_json::from_slice(body) else {
        return message(StatusCode::BAD_REQUEST, "The request is not valid.");
    };
    if let Some(refusal) = check_password(shared, password, StatusCode::UNAUTHORIZED).await {
        return refusal;
    }
    let opened = {
        let mut sessions = shared.sessions();
        let now = auth::now();
        sessions
            .close(before, now)
            .and_then(|()| sessions.open(browser, keep, now))
    };
    let cookie = opened.and_then(|token| {
        cookie(&token, auth::life(keep).as_secs()).ok_or("The cookie is not valid.".into())
    });
    match cookie {
        Ok(cookie) => {
            let mut answer = ok(&json!(null));
            answer.headers_mut().insert(header::SET_COOKIE, cookie);
            answer
        }
        Err(err) => message(StatusCode::INTERNAL_SERVER_ERROR, &err),
    }
}

#[cfg(test)]
mod tests {
    use super::super::{
        cert::{self, tests::TempDir},
        clips::Clip,
    };
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    use rustls::pki_types::{CertificateDer, pem::PemObject};
    use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

    const ORIGIN: &str = "https://ruru.example.net";
    const PASSWORD: &str = "correct horse battery";
    /// Longer than one block, so it is sent in parts.
    const CLIP: &[u8] = &[7; 200_000];
    const PICTURE: &str = "/files/1000-ab/0123456789abcdef0123456789abcdef.jpg";
    const RECORDING: &str = "/files/1000-ab/clip-0-0-yard.mp4";

    /// The page as browsers get it.
    const PAGE: &str = "<html class=\"is-browser\" lang=\"en\">";

    struct Fake {
        clip: Arc<Clip>,
        stamp: Arc<AtomicU64>,
    }

    impl Backend for Fake {
        fn asset(&self, path: &str) -> Option<(Vec<u8>, String)> {
            match path {
                "/assets/app.js" => Some((b"js".to_vec(), "text/javascript".into())),
                // As Tauri does for what it does not have.
                _ => Some((b"<html lang=\"en\">".to_vec(), "text/html".into())),
            }
        }

        async fn changed(&self) -> u64 {
            self.stamp.load(Ordering::Relaxed)
        }

        async fn run(&self, name: &str, args: Value, confirmed: bool) -> Result<Value, Refused> {
            match name {
                "echo" => Ok(args),
                "guarded" if !confirmed => Err(Refused::Unconfirmed),
                "guarded" => Ok(args),
                "slow" => {
                    tokio::time::sleep(PATIENCE * 3 / 2).await;
                    Ok(args)
                }
                "fail" => Err(Refused::Failed("It broke.".into())),
                _ => Err(Refused::Unknown),
            }
        }

        async fn file(&self, wanted: Wanted) -> Result<File, Refused> {
            match wanted {
                Wanted::Picture { .. } => Ok(File::Picture(b"jpeg".to_vec())),
                Wanted::Report { .. } => Ok(File::Report {
                    name: "ruru-report.html".into(),
                    html: "<p>Report</p>".into(),
                }),
                Wanted::Clip { at: 0, .. } => Ok(File::Clip(self.clip.clone())),
                Wanted::Clip { at: 1, .. } => Err(Refused::Gone),
                Wanted::Clip { at: 3, .. } => Err(Refused::NotYet),
                Wanted::Clip { .. } => Err(Refused::Failed("Frigate is down.".into())),
            }
        }
    }

    struct Running {
        port: u16,
        client: reqwest::Client,
        _task: JoinSet<()>,
        dir: TempDir,
        stamp: Arc<AtomicU64>,
    }

    async fn start(proxy: &str) -> Running {
        start_in(TempDir::new(), proxy, &auth::hash(PASSWORD).unwrap()).await
    }

    async fn start_in(dir: TempDir, proxy: &str, password_hash: &str) -> Running {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let identity = cert::load_or_create(&dir.0).unwrap();
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let at = listener.local_addr().unwrap();
        let access = Access {
            proxy: proxy.parse().unwrap(),
            origin: ORIGIN.into(),
            host: "ruru.example.net".into(),
            password_hash: password_hash.into(),
        };
        let sessions = Arc::new(Mutex::new(Sessions::load(&dir.0, password_hash)));
        let mut task = JoinSet::new();
        let tls = cert::tls(&identity).unwrap();
        let path = dir.0.join("clip.mp4");
        std::fs::write(&path, CLIP).unwrap();
        let size = CLIP.len() as u64;
        let clip = Arc::new(Clip { path, size });
        let stamp = Arc::new(AtomicU64::new(0));
        let fake = Fake {
            clip,
            stamp: stamp.clone(),
        };
        task.spawn(serve(listener, tls, access, sessions, fake));
        // As a proxy does: trust that one certificate, and check its name.
        let root = reqwest::Certificate::from_pem(identity.certificate.as_bytes()).unwrap();
        let client = reqwest::Client::builder()
            .no_proxy()
            .tls_certs_only([root])
            .resolve(cert::NAME, at)
            .build()
            .unwrap();
        Running {
            port: at.port(),
            client,
            _task: task,
            dir,
            stamp,
        }
    }

    impl Running {
        fn url(&self, path: &str) -> String {
            format!("https://{}:{}{path}", cert::NAME, self.port)
        }

        async fn get(&self, path: &str) -> reqwest::Response {
            let request = self.client.get(self.url(path));
            let request = request.header("Host", "ruru.example.net");
            request.send().await.unwrap()
        }

        fn post(&self, path: &str, body: &Value) -> reqwest::RequestBuilder {
            self.client
                .post(self.url(path))
                .header("Host", "ruru.example.net")
                .header("Origin", ORIGIN)
                .body(body.to_string())
        }

        async fn sign_in(&self, password: &str) -> reqwest::Response {
            let body = json!({ "password": password });
            self.post("/api/sign-in", &body).send().await.unwrap()
        }

        /// Loads a file as the browser with `cookie`.
        async fn fetch(&self, cookie: &str, path: &str, range: Option<&str>) -> reqwest::Response {
            let mut request = self
                .client
                .get(self.url(path))
                .header("Host", "ruru.example.net")
                .header("Cookie", cookie);
            if let Some(range) = range {
                request = request.header("Range", range);
            }
            request.send().await.unwrap()
        }

        /// Sends a request as the browser with `cookie`.
        async fn ask(&self, cookie: &str, path: &str, body: &Value) -> reqwest::Response {
            let request = self.post(path, body).header("Cookie", cookie);
            request.send().await.unwrap()
        }

        /// Signs in and returns the cookie to send back.
        async fn cookie(&self) -> String {
            self.cookie_for(false, "Max-Age=43200").await
        }

        async fn cookie_for(&self, keep: bool, life: &str) -> String {
            let body = json!({ "password": PASSWORD, "keep": keep });
            let request = self.post("/api/sign-in", &body);
            let request = request.header("User-Agent", "Firefox/139.0 (Windows)");
            let answer = request.send().await.unwrap();
            assert_eq!(answer.status(), 200);
            let cookie = answer.headers()["set-cookie"].to_str().unwrap().to_string();
            for part in ["Secure", "HttpOnly", "SameSite=Strict", "Path=/", life] {
                assert!(cookie.contains(part), "{cookie}");
            }
            cookie.split(';').next().unwrap().to_string()
        }
    }

    #[tokio::test]
    async fn the_page_is_served_with_a_strict_policy() {
        let server = start("127.0.0.1").await;
        let page = server.get("/").await;
        assert_eq!(page.status(), 200);
        assert_eq!(page.headers()["cache-control"], "no-store");
        assert_eq!(page.headers()["content-security-policy"], CONTENT_POLICY);
        assert_eq!(page.text().await.unwrap(), PAGE);
        let script = server.get("/assets/app.js").await;
        assert!(
            script.headers()["cache-control"]
                .to_str()
                .unwrap()
                .contains("immutable")
        );
        for missing in [
            "/assets/none.js",
            "/settings.json",
            "/assets/../x",
            "/settings/x.json",
            "/wall/x",
            "/incidents/x",
            "/incidents/1000-ab/x",
            "/other",
        ] {
            assert_eq!(server.get(missing).await.status(), 404, "{missing}");
        }
        for address in [
            "/",
            "/wall",
            "/settings",
            "/settings/",
            "/settings/home-assistant",
            "/settings/host-controls",
            "/settings/security-agent",
            "/incidents",
            "/incidents/1000-ab",
        ] {
            let page = server.get(address).await;
            assert_eq!(page.status(), 200, "{address}");
            assert_eq!(page.text().await.unwrap(), PAGE, "{address}");
        }
    }

    /// The next words sent to a browser that listens.
    async fn next(answer: &mut reqwest::Response) -> Option<String> {
        let words = tokio::time::timeout(Duration::from_secs(5), answer.chunk());
        let words = words.await.expect("it stayed silent").unwrap()?;
        Some(String::from_utf8(words.to_vec()).unwrap())
    }

    #[tokio::test]
    async fn a_browser_hears_of_changes_until_it_is_signed_out() {
        let server = start("127.0.0.1").await;
        assert_eq!(server.get("/changes").await.status(), 401);
        let cookie = server.cookie().await;
        let posted = server.ask(&cookie, "/changes", &json!({})).await;
        assert_eq!(posted.status(), 405);
        let mut answer = server.fetch(&cookie, "/changes", None).await;
        assert_eq!(answer.status(), 200);
        assert_eq!(answer.headers()["content-type"], "text/event-stream");
        assert_eq!(answer.headers()["cache-control"], "no-store");
        let first = next(&mut answer).await.unwrap();
        assert!(first.ends_with("data: changed\n\n"), "{first}");
        for stamp in 1..3 {
            server.stamp.store(stamp, Ordering::Relaxed);
            assert_eq!(next(&mut answer).await.unwrap(), "data: changed\n\n");
        }
        server.ask(&cookie, "/api/sign-out", &json!({})).await;
        assert_eq!(next(&mut answer).await, None);
    }

    #[tokio::test]
    async fn a_browser_that_leaves_makes_room_for_another() {
        let server = start("127.0.0.1").await;
        let cookie = server.cookie().await;
        let mut listening = Vec::new();
        for _ in 0..FOLLOWERS {
            let answer = server.fetch(&cookie, "/changes", None).await;
            assert_eq!(answer.status(), 200);
            listening.push(answer);
        }
        let more = server.fetch(&cookie, "/changes", None).await;
        assert_eq!(more.status(), 503);
        // Everything else is still answered.
        assert_eq!(server.get("/").await.status(), 200);
        listening.clear();
        let deadline = Instant::now() + Duration::from_secs(5);
        while server.fetch(&cookie, "/changes", None).await.status() != 200 {
            assert!(Instant::now() < deadline, "nobody left");
            tokio::time::sleep(LOOK_EVERY).await;
        }
    }

    #[tokio::test]
    async fn a_kept_browser_stays_signed_in_across_a_restart_until_the_password_changes() {
        let hash = auth::hash(PASSWORD).unwrap();
        let echo = "/api/command/echo";
        let server = start_in(TempDir::new(), "127.0.0.1", &hash).await;
        let short = server.cookie().await;
        let kept = server.cookie_for(true, "Max-Age=2592000").await;

        let server = start_in(server.dir, "127.0.0.1", &hash).await;
        assert_eq!(server.ask(&kept, echo, &json!({})).await.status(), 200);
        assert_eq!(server.ask(&short, echo, &json!({})).await.status(), 401);

        let changed = auth::hash("another long password").unwrap();
        let server = start_in(server.dir, "127.0.0.1", &changed).await;
        assert_eq!(server.ask(&kept, echo, &json!({})).await.status(), 401);
    }

    /// Reads one whole answer, returning its head in lower case.
    async fn read_answer(stream: &mut (impl AsyncRead + Unpin)) -> std::io::Result<String> {
        let mut head = Vec::new();
        while !head.ends_with(b"\r\n\r\n") {
            head.push(stream.read_u8().await?);
        }
        let head = String::from_utf8(head).unwrap().to_lowercase();
        let length = head
            .lines()
            .find_map(|line| line.strip_prefix("content-length: "))
            .map_or(0, |length| length.parse().unwrap());
        stream.read_exact(&mut vec![0; length]).await?;
        Ok(head)
    }

    /// A connection as a proxy keeps it, to send several requests on.
    async fn connect(server: &Running) -> impl AsyncRead + AsyncWrite + Unpin + use<> {
        let pem = std::fs::read(server.dir.0.join(cert::CERTIFICATE)).unwrap();
        let mut roots = rustls::RootCertStore::empty();
        roots
            .add(CertificateDer::from_pem_slice(&pem).unwrap())
            .unwrap();
        let config = rustls::ClientConfig::builder()
            .with_root_certificates(roots)
            .with_no_client_auth();
        let stream = TcpStream::connect(("127.0.0.1", server.port))
            .await
            .unwrap();
        tokio_rustls::TlsConnector::from(Arc::new(config))
            .connect(cert::NAME.try_into().unwrap(), stream)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn a_refused_request_leaves_the_proxys_connection_open() {
        let server = start("127.0.0.1").await;
        let mut stream = connect(&server).await;
        let head = |line: &str, host: &str, origin: &str| {
            format!(
                "{line} HTTP/1.1\r\nHost: {host}\r\nOrigin: {origin}\r\nContent-Length: 2\r\n\r\n"
            )
        };
        let (host, echo) = ("ruru.example.net", "POST /api/command/echo");
        for (head, status) in [
            (head(echo, host, ORIGIN), "401"),
            (head(echo, host, "https://evil.example"), "403"),
            (head(echo, "other.example", ORIGIN), "421"),
            (head("POST /api/confirmed/guarded", host, ORIGIN), "401"),
            (head("POST /api/work", host, ORIGIN), "401"),
            (head("GET /api/command/echo", host, ORIGIN), "405"),
            (head("POST /", host, ORIGIN), "405"),
            (head(&format!("GET {PICTURE}"), host, ORIGIN), "401"),
            (head(&format!("POST {PICTURE}"), host, ORIGIN), "405"),
            (head("POST /api/sign-in", host, ORIGIN), "400"),
            (head("GET /", host, ORIGIN), "200"),
        ] {
            stream.write_all(head.as_bytes()).await.unwrap();
            stream.flush().await.unwrap();
            // The body follows a moment later, as it may through a proxy.
            tokio::time::sleep(Duration::from_millis(50)).await;
            stream.write_all(b"{}").await.unwrap();
            stream.flush().await.unwrap();
            let answer = read_answer(&mut stream).await.unwrap();
            assert!(
                answer.starts_with(&format!("http/1.1 {status}")),
                "{answer}"
            );
            assert!(!answer.contains("connection: close"), "{answer}");
        }
    }

    #[tokio::test]
    async fn a_connection_whose_request_was_not_read_says_it_closes() {
        let server = start("127.0.0.1").await;
        let mut stream = connect(&server).await;
        let length = MAX_BODY + 1;
        let head = format!(
            "POST /api/sign-in HTTP/1.1\r\nHost: ruru.example.net\r\nOrigin: {ORIGIN}\r\nContent-Length: {length}\r\n\r\n"
        );
        stream.write_all(head.as_bytes()).await.unwrap();
        stream.write_all(&vec![b'a'; length]).await.unwrap();
        stream.flush().await.unwrap();
        let answer = read_answer(&mut stream).await.unwrap();
        assert!(answer.starts_with("http/1.1 413"), "{answer}");
        assert!(answer.contains("connection: close"), "{answer}");
    }

    #[tokio::test]
    async fn browsers_are_listed_and_any_can_be_signed_out() {
        let server = start("127.0.0.1").await;
        let nothing = json!({});
        let request = server.post("/api/browsers", &nothing).send().await.unwrap();
        assert_eq!(request.status(), 401);
        let (mine, other) = (server.cookie().await, server.cookie().await);
        let read = async |answer: reqwest::Response| -> Value {
            assert_eq!(answer.status(), 200);
            serde_json::from_str(&answer.text().await.unwrap()).unwrap()
        };
        let listed = read(server.ask(&mine, "/api/browsers", &nothing).await).await;
        assert_eq!(listed.as_array().unwrap().len(), 2);
        assert_eq!(listed[0]["current"], true);
        assert_eq!(listed[1]["current"], false);
        assert_eq!(listed[1]["name"], "Firefox on Windows");
        assert!(!listed.to_string().contains(&mine["__Host-ruru=".len()..]));

        let gone = json!({ "id": listed[1]["id"] });
        let left = read(server.ask(&mine, "/api/sign-out-browser", &gone).await).await;
        assert_eq!(left.as_array().unwrap().len(), 1);
        let answer = server.ask(&other, "/api/browsers", &nothing).await;
        assert_eq!(answer.status(), 401);
        let bad = server.ask(&mine, "/api/sign-out-browser", &nothing).await;
        assert_eq!(bad.status(), 400);
    }

    #[tokio::test]
    async fn signing_in_again_replaces_the_browsers_session() {
        let server = start("127.0.0.1").await;
        let before = server.cookie().await;
        let body = json!({ "password": PASSWORD });
        let again = server.ask(&before, "/api/sign-in", &body).await;
        assert_eq!(again.status(), 200);
        let answer = server.ask(&before, "/api/browsers", &json!({})).await;
        assert_eq!(answer.status(), 401);
    }

    #[tokio::test]
    async fn commands_need_a_sign_in_and_stop_after_signing_out() {
        let server = start("127.0.0.1").await;
        let body = json!({ "a": 1 });
        let echo = server.post("/api/command/echo", &body);
        assert_eq!(echo.send().await.unwrap().status(), 401);
        assert_eq!(server.sign_in("wrong password").await.status(), 401);

        let cookie = server.cookie().await;
        let ask = async |path: &str| {
            let request = server.post(path, &body).header("Cookie", &cookie);
            request.send().await.unwrap()
        };
        let echo = ask("/api/command/echo").await;
        assert_eq!(echo.status(), 200);
        assert_eq!(echo.text().await.unwrap(), body.to_string());
        let failed = ask("/api/command/fail").await;
        assert_eq!(failed.status(), 422);
        assert_eq!(failed.text().await.unwrap(), "It broke.");
        assert_eq!(ask("/api/command/other").await.status(), 404);

        assert_eq!(ask("/api/sign-out").await.status(), 200);
        assert_eq!(ask("/api/command/echo").await.status(), 401);
    }

    #[tokio::test]
    async fn pictures_clips_and_reports_need_a_sign_in() {
        let server = start("127.0.0.1").await;
        let report = "/files/1000-ab/report.html";
        for path in [PICTURE, RECORDING, report] {
            let answer = server.get(path).await;
            assert_eq!(answer.status(), 401, "{path}");
            assert_eq!(answer.text().await.unwrap(), "Sign in first.");
        }
        let cookie = server.cookie().await;
        let picture = server.fetch(&cookie, PICTURE, None).await;
        assert_eq!(picture.headers()["content-type"], "image/jpeg");
        assert_eq!(picture.headers()["cache-control"], "no-store");
        assert_eq!(
            picture.headers()["cross-origin-resource-policy"],
            "same-origin"
        );
        assert_eq!(picture.text().await.unwrap(), "jpeg");
        let saved = server.fetch(&cookie, report, None).await;
        assert_eq!(
            saved.headers()["content-disposition"],
            "attachment; filename=\"ruru-report.html\""
        );
        let other = server.fetch(&cookie, "/files/1000-ab/incident.json", None);
        assert_eq!(other.await.status(), 404);
        let posted = server.ask(&cookie, PICTURE, &json!({})).await;
        assert_eq!(posted.status(), 405);

        server.ask(&cookie, "/api/sign-out", &json!({})).await;
        assert_eq!(server.fetch(&cookie, PICTURE, None).await.status(), 401);
        let clip = server.fetch(&cookie, RECORDING, Some("bytes=0-1")).await;
        assert_eq!(clip.status(), 401);
    }

    #[tokio::test]
    async fn a_clip_is_sent_whole_or_in_the_part_asked_for() {
        let server = start("127.0.0.1").await;
        let cookie = server.cookie().await;
        let whole = server.fetch(&cookie, RECORDING, None).await;
        assert_eq!(whole.status(), 200);
        assert_eq!(whole.headers()["accept-ranges"], "bytes");
        assert_eq!(whole.headers()["content-type"], "video/mp4");
        assert_eq!(whole.headers()["content-length"], "200000");
        assert_eq!(whole.bytes().await.unwrap(), CLIP);
        for (range, part, length) in [
            ("bytes=0-1", "bytes 0-1/200000", 2),
            ("bytes=100000-", "bytes 100000-199999/200000", 100_000),
            ("bytes=-5", "bytes 199995-199999/200000", 5),
        ] {
            let answer = server.fetch(&cookie, RECORDING, Some(range)).await;
            assert_eq!(answer.status(), 206, "{range}");
            assert_eq!(answer.headers()["content-range"], part);
            assert_eq!(answer.bytes().await.unwrap().len(), length);
        }
        let beyond = server.fetch(&cookie, RECORDING, Some("bytes=200000-"));
        let beyond = beyond.await;
        assert_eq!(beyond.status(), 416);
        assert_eq!(beyond.headers()["content-range"], "bytes */200000");

        let gone = server.fetch(&cookie, "/files/1000-ab/clip-1-0-yard.mp4", None);
        let gone = gone.await;
        assert_eq!(gone.status(), 410);
        assert!(gone.text().await.unwrap().contains("no longer has"));
        let failed = server.fetch(&cookie, "/files/1000-ab/clip-2-0-yard.mp4", None);
        assert_eq!(failed.await.status(), 422);
        let early = server.fetch(&cookie, "/files/1000-ab/clip-3-0-yard.mp4", None);
        let early = early.await;
        assert_eq!(early.status(), 409);
        assert!(early.text().await.unwrap().contains("not saved"));
    }

    #[tokio::test]
    async fn guarded_commands_need_the_password_again_and_guessing_it_pauses() {
        let server = start("127.0.0.1").await;
        let cookie = server.cookie().await;
        let args = json!({ "a": 1 });
        let ask = async |cookie: &str, password: &str| {
            let body = json!({ "password": password, "args": args });
            server.ask(cookie, "/api/confirmed/guarded", &body).await
        };
        let plain = server.ask(&cookie, "/api/command/guarded", &args).await;
        assert_eq!(plain.status(), 403);
        let stranger = ask("", PASSWORD).await;
        assert_eq!(stranger.status(), 401, "the password alone is not enough");
        let right = ask(&cookie, PASSWORD).await;
        assert_eq!(right.status(), 200);
        assert_eq!(right.text().await.unwrap(), args.to_string());
        for _ in 0..5 {
            let wrong = ask(&cookie, "wrong password").await;
            assert_eq!(wrong.status(), 403);
            assert_eq!(wrong.text().await.unwrap(), "The password is not right.");
        }
        assert_eq!(ask(&cookie, PASSWORD).await.status(), 429);
        // It is still signed in.
        let echo = server.ask(&cookie, "/api/command/echo", &args).await;
        assert_eq!(echo.status(), 200);
    }

    #[tokio::test]
    async fn slow_work_is_asked_for_again_until_it_is_done() {
        let server = start("127.0.0.1").await;
        let cookie = server.cookie().await;
        let args = json!({ "a": 1 });
        let first = server.ask(&cookie, "/api/command/slow", &args).await;
        assert_eq!(first.status(), 202);
        let named: Value = serde_json::from_str(&first.text().await.unwrap()).unwrap();
        let again = json!({ "id": named["work"] });
        assert_eq!(server.ask("", "/api/work", &again).await.status(), 401);
        // A browser that loses its connection while it waits.
        let dropped = server.ask(&cookie, "/api/work", &again);
        assert!(
            tokio::time::timeout(PATIENCE / 10, dropped).await.is_err(),
            "it was not done yet"
        );
        // The answer is still there, also when the first one got lost.
        for _ in 0..2 {
            let done = server.ask(&cookie, "/api/work", &again).await;
            assert_eq!(done.status(), 200);
            assert_eq!(done.text().await.unwrap(), args.to_string());
        }
        let unknown = server
            .ask(&cookie, "/api/work", &json!({ "id": "x" }))
            .await;
        assert_eq!(unknown.status(), 422);
    }

    #[tokio::test]
    async fn other_addresses_and_other_websites_are_refused() {
        let server = start("127.0.0.1").await;
        let cookie = server.cookie().await;
        // Without the Host header set, it is the certificate's name.
        let misdirected = server.client.get(server.url("/")).send().await.unwrap();
        assert_eq!(misdirected.status(), 421);
        for origin in [None, Some("https://evil.example"), Some("null")] {
            let mut request = server
                .client
                .post(server.url("/api/command/echo"))
                .header("Host", "ruru.example.net")
                .header("Cookie", &cookie)
                .body("{}");
            if let Some(origin) = origin {
                request = request.header("Origin", origin);
            }
            assert_eq!(request.send().await.unwrap().status(), 403, "{origin:?}");
        }
    }

    #[tokio::test]
    async fn only_the_proxy_may_connect() {
        let server = start("10.0.3.7").await;
        let request = server.client.get(server.url("/"));
        assert!(request.send().await.is_err());
    }

    #[tokio::test]
    async fn guessing_pauses_sign_in_and_large_requests_are_refused() {
        let server = start("127.0.0.1").await;
        let cookie = server.cookie().await;
        let large = json!({ "a": "a".repeat(MAX_BODY) });
        let request = server.post("/api/command/echo", &large);
        let answer = request.header("Cookie", &cookie).send().await.unwrap();
        assert_eq!(answer.status(), 413);
        for _ in 0..5 {
            assert_eq!(server.sign_in("wrong password").await.status(), 401);
        }
        assert_eq!(server.sign_in(PASSWORD).await.status(), 429);
        // Whoever is signed in stays signed in.
        let request = server.post("/api/command/echo", &json!({}));
        let answer = request.header("Cookie", &cookie).send().await.unwrap();
        assert_eq!(answer.status(), 200);
    }

    #[tokio::test]
    async fn a_proxy_on_this_computer_keeps_the_port_off_the_network() {
        let local = bind("127.0.0.1".parse().unwrap(), 0).await.unwrap();
        assert!(local.local_addr().unwrap().ip().is_loopback());
        let network = bind("10.0.3.7".parse().unwrap(), 0).await.unwrap();
        assert!(network.local_addr().unwrap().ip().is_unspecified());
    }
}
