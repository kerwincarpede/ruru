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
    auth::{self, Held, Sessions},
    browser,
    files::{self, Contents, File, Wanted},
    places::{Place, Places},
};
use crate::people::{self, Access as May, OWNER, Person, SharedPeople};

const COOKIE: &str = "__Host-ruru";
const LINK_COOKIE: &str = "__Host-ruru-link-";
const LINK_COOKIE_LIFE: u64 = 2 * 24 * 60 * 60;
pub const DEVICE: &str = "/device";
const MAX_BODY: usize = 64 * 1024;
const CONNECTIONS: usize = if cfg!(test) { 32 } else { 320 };
const STRANGERS: usize = if cfg!(test) { 24 } else { 256 };
const WAIT: Duration = Duration::from_secs(8);
const FOLLOWERS: usize = 16;
const LOOK_EVERY: Duration = Duration::from_millis(300);
const QUIET: Duration = Duration::from_secs(15);
const LINK_CHECK: Duration = if cfg!(test) {
    LOOK_EVERY
} else {
    Duration::from_secs(15)
};
const FIRST_REQUEST: Duration = if cfg!(test) {
    Duration::from_secs(2)
} else {
    Duration::from_secs(10)
};
const IDLE_TIMEOUT: Duration = Duration::from_secs(180);
const BODY_TIMEOUT: Duration = Duration::from_secs(30);
const STRANGERS_BODY_TIMEOUT: Duration = Duration::from_secs(10);
const KNOWN: header::HeaderName = header::HeaderName::from_static("ruru-known");
const STAMP: header::HeaderName = header::HeaderName::from_static("ruru-stamp");
const CROSS_ORIGIN: header::HeaderName =
    header::HeaderName::from_static("cross-origin-resource-policy");
const PATIENCE: Duration = if cfg!(test) {
    Duration::from_millis(200)
} else {
    Duration::from_secs(20)
};
const KEEP_WORK: Duration = Duration::from_secs(10 * 60);
pub const CONTENT_POLICY: &str = "default-src 'none'; script-src 'self'; style-src 'self' 'sha256-KUscj53IzdEvUzJOplSoJL06/jXxXWa3vmEf2BX9a0I='; font-src 'self' data:; img-src 'self' data:; media-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refused {
    Unknown,
    Forbidden,
    Gone,
    NotYet,
    Unconfirmed,
    Failed(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Scope {
    Admin,
    Incidents,
    Incident(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Visitor {
    pub person: String,
    pub name: String,
    pub scope: Scope,
    pub device: Option<String>,
}

impl Visitor {
    fn same_as(&self, other: &Self) -> bool {
        (&self.person, &self.scope, &self.device) == (&other.person, &other.scope, &other.device)
    }
}

pub trait Backend: Send + Sync + 'static {
    fn asset(&self, path: &str) -> Option<(Vec<u8>, String)>;
    fn run(
        &self,
        name: &str,
        args: Value,
        visitor: Visitor,
        confirmed: bool,
    ) -> impl Future<Output = Result<Value, Refused>> + Send;
    fn link_ends(&self, incident: &str) -> impl Future<Output = Option<u64>> + Send;
    fn changed(&self) -> impl Future<Output = u64> + Send;
    fn file(&self, wanted: Wanted) -> impl Future<Output = Result<File, Refused>> + Send;
}

#[derive(Debug, Clone)]
pub struct Access {
    pub proxy: IpAddr,
    pub origin: String,
    pub host: String,
    pub password_hash: String,
}

struct Shared<B> {
    access: Access,
    backend: B,
    sessions: SharedSessions,
    people: SharedPeople,
    signing_in: tokio::sync::Mutex<()>,
    work: Mutex<HashMap<String, (Instant, Visitor, Work)>>,
    followers: Arc<Semaphore>,
}

type Work = watch::Receiver<Option<Result<Value, Refused>>>;

pub type SharedSessions = Arc<Mutex<Sessions>>;

pub fn lock(sessions: &SharedSessions) -> MutexGuard<'_, Sessions> {
    sessions.lock().unwrap_or_else(PoisonError::into_inner)
}

impl<B> Shared<B> {
    fn sessions(&self) -> MutexGuard<'_, Sessions> {
        lock(&self.sessions)
    }

    fn work(&self) -> MutexGuard<'_, HashMap<String, (Instant, Visitor, Work)>> {
        let now = Instant::now();
        let mut kept = self.work.lock().unwrap_or_else(PoisonError::into_inner);
        kept.retain(|_, (since, ..)| now.duration_since(*since) < KEEP_WORK);
        kept
    }

    fn asked_again(&self, id: &str, visitors: &[Visitor]) -> Option<(Visitor, Work)> {
        let mut kept = self.work();
        let (since, whose, work) = kept.get_mut(id)?;
        if !visitors.iter().any(|visitor| visitor.same_as(whose)) {
            return None;
        }
        *since = Instant::now();
        Some((whose.clone(), work.clone()))
    }

    fn person(&self, id: &str) -> Option<Person> {
        people::lock(&self.people).get(id).cloned()
    }

    fn signed_in(&self, token: &str) -> Option<(Visitor, Held)> {
        let held = self.sessions().touch(token, auth::now())?;
        let person = self.person(&held.person)?;
        let visitor = Visitor {
            scope: match person.access {
                May::Admin => Scope::Admin,
                May::Incidents => Scope::Incidents,
            },
            person: person.id,
            name: person.name,
            device: Some(held.id.clone()),
        };
        Some((visitor, held))
    }

    fn link_of(&self, incident: &str, code: &str) -> Option<Person> {
        let key = self.sessions().links().to_string();
        if key.is_empty() {
            return None;
        }
        let given = auth::key(code);
        let people = people::lock(&self.people);
        let mut people = people.all().iter();
        people
            .find(|person| auth::key(&people::link_code(&key, &person.id, incident)) == given)
            .cloned()
    }
}

impl<B> Shared<B> {
    fn knows(&self, headers: &HeaderMap) -> bool {
        let signed_in = self
            .sessions()
            .person(token(headers).unwrap_or_default(), auth::now());
        signed_in.is_some_and(|person| self.person(&person).is_some())
            || links(headers).any(|(incident, code)| self.link_of(incident, code).is_some())
    }
}

impl<B: Backend> Shared<B> {
    async fn linked(&self, incident: &str, code: &str) -> Option<Visitor> {
        let person = self.link_of(incident, code)?;
        let ends = self.backend.link_ends(incident).await?;
        (auth::now() < ends).then(|| Visitor {
            person: person.id,
            name: person.name,
            scope: Scope::Incident(incident.into()),
            device: None,
        })
    }

    async fn visitors(&self, headers: &HeaderMap, about: Option<&str>) -> Vec<Visitor> {
        if let Some((visitor, _)) = self.signed_in(token(headers).unwrap_or_default()) {
            return vec![visitor];
        }
        let mut visitors = Vec::new();
        for (incident, code) in links(headers) {
            if about.is_none_or(|about| about == incident) {
                visitors.extend(self.linked(incident, code).await);
            }
        }
        visitors
    }
}

pub async fn bind(proxy: IpAddr, port: u16) -> std::io::Result<TcpListener> {
    let ip: IpAddr = match proxy {
        IpAddr::V4(ip) if ip.is_loopback() => ip.into(),
        IpAddr::V6(ip) if ip.is_loopback() => ip.into(),
        IpAddr::V4(_) => Ipv4Addr::UNSPECIFIED.into(),
        IpAddr::V6(_) => Ipv6Addr::UNSPECIFIED.into(),
    };
    TcpListener::bind(SocketAddr::new(ip, port)).await
}

pub async fn serve<B: Backend>(
    listener: TcpListener,
    tls: Arc<rustls::ServerConfig>,
    access: Access,
    sessions: SharedSessions,
    people: SharedPeople,
    backend: B,
) {
    let acceptor = TlsAcceptor::from(tls);
    let places = Places::new(CONNECTIONS, STRANGERS);
    let shared = Arc::new(Shared {
        access,
        backend,
        sessions,
        people,
        signing_in: tokio::sync::Mutex::default(),
        work: Mutex::default(),
        followers: Arc::new(Semaphore::new(FOLLOWERS)),
    });
    let mut connections = JoinSet::new();
    loop {
        while connections.try_join_next().is_some() {}
        let (stream, peer) = match listener.accept().await {
            Ok(accepted) => accepted,
            Err(_) => {
                tokio::time::sleep(Duration::from_secs(1)).await;
                continue;
            }
        };
        if peer.ip().to_canonical() != shared.access.proxy {
            continue;
        }
        let place = Arc::new(places.arrive(WAIT + FIRST_REQUEST));
        let (acceptor, shared) = (acceptor.clone(), shared.clone());
        connections.spawn(async move {
            tokio::select! {
                () = place.over() => {}
                () = connection(stream, acceptor, shared, place.clone()) => {}
            }
        });
    }
}

async fn connection<B: Backend>(
    stream: TcpStream,
    acceptor: TlsAcceptor,
    shared: Arc<Shared<B>>,
    place: Arc<Place>,
) {
    let Some(_slot) = place.slot(WAIT).await else {
        return;
    };
    place.stranger(FIRST_REQUEST);
    let Ok(stream) = acceptor.accept(stream).await else {
        return;
    };
    let service = service_fn(move |request| {
        let (shared, place) = (shared.clone(), place.clone());
        async move { Ok::<_, Infallible>(respond(&shared, &place, request).await) }
    });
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
        Refused::Forbidden => message(StatusCode::FORBIDDEN, NOT_YOURS),
        Refused::Unknown => message(StatusCode::NOT_FOUND, unknown),
    }
}

const NOT_YOURS: &str = "You don’t have access to this.";
const SIGN_IN: &str = "Sign in first.";
const NOT_VALID: &str = "The request is not valid.";

fn ok(value: &Value) -> Answer {
    answer(StatusCode::OK, "application/json", value.to_string())
}

fn ok_unless_known(value: &Value, known: Option<&HeaderValue>) -> Answer {
    let Some(known) = known else {
        return ok(value);
    };
    let text = value.to_string();
    let stamp = auth::key(&text);
    let mut answer = if known.as_bytes() == stamp.as_bytes() {
        answer(StatusCode::NO_CONTENT, "application/json", Bytes::new())
    } else {
        answer(StatusCode::OK, "application/json", text)
    };
    if let Ok(stamp) = HeaderValue::from_str(&stamp) {
        answer.headers_mut().insert(STAMP, stamp);
    }
    answer
}

fn cookie(name: &str, value: &str, seconds: u64) -> Option<HeaderValue> {
    HeaderValue::from_str(&format!(
        "{name}={value}; Path=/; Max-Age={seconds}; Secure; HttpOnly; SameSite=Strict"
    ))
    .ok()
}

fn cookies(headers: &HeaderMap) -> impl Iterator<Item = (&str, &str)> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
}

fn token(headers: &HeaderMap) -> Option<&str> {
    cookies(headers).find_map(|(name, value)| (name == COOKIE).then_some(value))
}

fn links(headers: &HeaderMap) -> impl Iterator<Item = (&str, &str)> {
    cookies(headers).filter_map(|(name, code)| Some((name.strip_prefix(LINK_COOKIE)?, code)))
}

fn asked_host(headers: &HeaderMap) -> Option<&str> {
    let host = headers.get(header::HOST)?.to_str().ok()?;
    match host.rsplit_once(':') {
        Some((name, port)) if port.bytes().all(|b| b.is_ascii_digit()) => Some(name),
        _ => Some(host),
    }
}

async fn respond<B: Backend>(
    shared: &Arc<Shared<B>>,
    place: &Place,
    request: Request<Incoming>,
) -> Answer {
    let (request, body) = request.into_parts();
    let patience = if shared.knows(&request.headers) {
        place.known();
        BODY_TIMEOUT
    } else {
        place.stranger(IDLE_TIMEOUT);
        STRANGERS_BODY_TIMEOUT
    };
    let mut answer = match read(body, patience).await {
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
        (CROSS_ORIGIN, "same-origin"),
    ] {
        headers.insert(name, HeaderValue::from_static(value));
    }
    headers
        .entry(header::CACHE_CONTROL)
        .or_insert(HeaderValue::from_static("no-store"));
    answer
}

async fn read(body: Incoming, patience: Duration) -> Result<Bytes, (StatusCode, &'static str)> {
    let body = Limited::new(body, MAX_BODY).collect();
    match tokio::time::timeout(patience, body).await {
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
        return changes(shared, request).await;
    }
    let Some(action) = path.strip_prefix("/api/") else {
        return page(shared, &request.method, path);
    };
    if request.method != Method::POST {
        return message(StatusCode::METHOD_NOT_ALLOWED, "Not allowed.");
    }
    let origin = request.headers.get(header::ORIGIN);
    if origin.is_none_or(|origin| origin != shared.access.origin.as_str()) {
        return message(
            StatusCode::FORBIDDEN,
            "This request came from another address.",
        );
    }
    let headers = &request.headers;
    let browser = headers
        .get(header::USER_AGENT)
        .and_then(|agent| agent.to_str().ok())
        .map_or_else(|| browser::name(""), browser::name);
    match action {
        "sign-in" => return sign_in(shared, body, browser, headers).await,
        "use-code" => return use_code(shared, body, browser, headers),
        "session" => return session(shared, body, headers).await,
        _ => {}
    }
    if let Some(name) = action.strip_prefix("command/") {
        let args: Option<Value> = serde_json::from_slice(body).ok();
        let about = args.as_ref().and_then(|args| args["id"].as_str());
        let visitors = shared.visitors(headers, about).await;
        let Some(visitor) = visitors.into_iter().next() else {
            return message(StatusCode::UNAUTHORIZED, SIGN_IN);
        };
        return match args {
            Some(args) => command(shared, name, args, visitor, false, headers.get(KNOWN)).await,
            None => message(StatusCode::BAD_REQUEST, NOT_VALID),
        };
    }
    if action == "work" {
        let visitors = shared.visitors(headers, None).await;
        if visitors.is_empty() {
            return message(StatusCode::UNAUTHORIZED, SIGN_IN);
        }
        let Ok(Asked { id }) = serde_json::from_slice(body) else {
            return message(StatusCode::BAD_REQUEST, NOT_VALID);
        };
        let work = shared.asked_again(&id, &visitors);
        return match work {
            Some((visitor, work)) => wait(shared, work, visitor, Some(id), None).await,
            None => message(
                StatusCode::UNPROCESSABLE_ENTITY,
                "Ruru lost track of this. Check whether it was done before you try again.",
            ),
        };
    }
    let token = token(headers).unwrap_or_default();
    let Some((visitor, _)) = shared.signed_in(token) else {
        return message(StatusCode::UNAUTHORIZED, SIGN_IN);
    };
    if let Some(name) = action.strip_prefix("confirmed/") {
        if visitor.scope != Scope::Admin {
            return message(StatusCode::FORBIDDEN, NOT_YOURS);
        }
        let Ok(Confirmed { password, args }) = serde_json::from_slice(body) else {
            return message(StatusCode::BAD_REQUEST, NOT_VALID);
        };
        if let Some(refusal) = check_password(shared, password, StatusCode::FORBIDDEN).await {
            return refusal;
        }
        return command(shared, name, args, visitor, true, None).await;
    }
    if action == "sign-out" {
        let closed = shared.sessions().close(token, auth::now());
        let answer = match closed {
            Ok(()) => ok(&Value::Null),
            Err(err) => message(StatusCode::INTERNAL_SERVER_ERROR, &err),
        };
        return with_cookie(answer, cookie(COOKIE, "", 0));
    }
    message(StatusCode::NOT_FOUND, "Not found.")
}

fn with_cookie(mut answer: Answer, cookie: Option<HeaderValue>) -> Answer {
    if let Some(cookie) = cookie {
        answer.headers_mut().append(header::SET_COOKIE, cookie);
    }
    answer
}

fn describe(visitor: &Visitor) -> Answer {
    let access = match visitor.scope {
        Scope::Admin => "admin",
        Scope::Incidents => "incidents",
        Scope::Incident(_) => "incident",
    };
    ok(&json!({ "name": visitor.name, "access": access }))
}

async fn session<B: Backend>(shared: &Shared<B>, body: &[u8], headers: &HeaderMap) -> Answer {
    let Ok(Opened { incident, code }) = serde_json::from_slice(body) else {
        return message(StatusCode::BAD_REQUEST, NOT_VALID);
    };
    let token = token(headers).unwrap_or_default();
    if let Some((visitor, held)) = shared.signed_in(token) {
        let life = auth::life(true).as_secs();
        let renewed = held.kept.then(|| cookie(COOKIE, token, life)).flatten();
        return with_cookie(describe(&visitor), renewed);
    }
    let Some(incident) = incident.filter(|id| files::is_incident(id)) else {
        return message(StatusCode::UNAUTHORIZED, SIGN_IN);
    };
    let opened = links(headers).find_map(|(id, code)| (id == incident).then_some(code));
    if code.is_none() && opened.is_none() {
        return message(StatusCode::UNAUTHORIZED, SIGN_IN);
    }
    if let Some(code) = code
        && let Some(visitor) = shared.linked(&incident, &code).await
    {
        let name = format!("{LINK_COOKIE}{incident}");
        return with_cookie(describe(&visitor), cookie(&name, &code, LINK_COOKIE_LIFE));
    }
    if let Some(code) = opened
        && let Some(visitor) = shared.linked(&incident, code).await
    {
        return with_cookie(describe(&visitor), None);
    }
    message(StatusCode::GONE, "This link has expired.")
}

fn use_code<B>(shared: &Shared<B>, body: &[u8], browser: String, headers: &HeaderMap) -> Answer {
    let Ok(NewDevice { code }) = serde_json::from_slice(body) else {
        return message(StatusCode::BAD_REQUEST, NOT_VALID);
    };
    let used = shared.sessions().use_code(&code, auth::now());
    match used.and_then(|person| shared.person(&person)) {
        Some(person) => open(shared, &person.id, browser, true, headers),
        None => message(
            StatusCode::GONE,
            "This code has been used or has expired. Ask for a new one.",
        ),
    }
}

async fn command<B: Backend>(
    shared: &Arc<Shared<B>>,
    name: &str,
    args: Value,
    visitor: Visitor,
    confirmed: bool,
    known: Option<&HeaderValue>,
) -> Answer {
    let (backend, name, whose) = (shared.clone(), name.to_string(), visitor.clone());
    let (done, work) = watch::channel(None);
    tokio::spawn(async move {
        let result = backend.backend.run(&name, args, visitor, confirmed).await;
        done.send_replace(Some(result));
    });
    wait(shared, work, whose, None, known).await
}

async fn wait<B>(
    shared: &Shared<B>,
    mut work: Work,
    visitor: Visitor,
    id: Option<String>,
    known: Option<&HeaderValue>,
) -> Answer {
    let done = tokio::time::timeout(PATIENCE, work.wait_for(Option::is_some))
        .await
        .map(|done| done.map(|result| result.clone()));
    let result = match done {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => {
            return message(StatusCode::INTERNAL_SERVER_ERROR, "Ruru could not do this.");
        }
        Err(_) => None,
    };
    match result {
        Some(Ok(value)) => ok_unless_known(&value, known),
        Some(Err(err)) => refused(err, "This can only be done on Ruru’s computer."),
        None => match id.map_or_else(auth::random_id, Ok) {
            Ok(id) => {
                shared
                    .work()
                    .insert(id.clone(), (Instant::now(), visitor, work));
                let body = json!({ "work": id }).to_string();
                answer(StatusCode::ACCEPTED, "application/json", body)
            }
            Err(err) => message(StatusCode::INTERNAL_SERVER_ERROR, &err),
        },
    }
}

fn is_page(path: &str) -> bool {
    let path = match path.strip_suffix('/') {
        Some(rest) if !rest.is_empty() && rest != DEVICE => rest,
        _ => path,
    };
    if let Some(name) = path.strip_prefix("/settings/") {
        return name
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte == b'-');
    }
    if let Some(day) = path.strip_prefix("/activity/day/") {
        return is_day(day);
    }
    match path {
        "/" | DEVICE | "/wall" | "/settings" | "/incidents" | "/incidents/all" | "/activity"
        | "/activity/day" => true,
        _ => {
            let incident = path
                .strip_prefix("/incidents/")
                .map(|id| id.strip_suffix("/report").unwrap_or(id));
            incident
                .or_else(|| path.strip_prefix("/activity/"))
                .is_some_and(files::is_incident)
        }
    }
}

fn is_day(day: &str) -> bool {
    day.len() == 10
        && day.bytes().enumerate().all(|(place, byte)| match place {
            4 | 7 => byte == b'-',
            _ => byte.is_ascii_digit(),
        })
}

async fn changes<B: Backend>(shared: &Arc<Shared<B>>, request: &Parts) -> Answer {
    if request.method != Method::GET {
        return message(StatusCode::METHOD_NOT_ALLOWED, "Not allowed.");
    }
    let headers = &request.headers;
    let visitors = shared.visitors(headers, None).await;
    let listener = match visitors.first() {
        None => return message(StatusCode::UNAUTHORIZED, SIGN_IN),
        Some(Visitor {
            device: Some(_), ..
        }) => Listener::Browser(token(headers).unwrap_or_default().to_string()),
        Some(_) => Listener::Links(
            links(headers)
                .map(|(incident, code)| (incident.into(), code.into()))
                .collect(),
        ),
    };
    let Ok(place) = shared.followers.clone().try_acquire_owned() else {
        return message(
            StatusCode::SERVICE_UNAVAILABLE,
            "Too many browsers are listening.",
        );
    };
    let (send, blocks) = mpsc::channel(1);
    tokio::spawn(follow(shared.clone(), listener, send, place));
    let mut answer = answer(StatusCode::OK, "text/event-stream", Bytes::new());
    *answer.body_mut() = Contents::Endless(blocks);
    let buffering = header::HeaderName::from_static("x-accel-buffering");
    let headers = answer.headers_mut();
    headers.insert(buffering, HeaderValue::from_static("no"));
    answer
}

enum Listener {
    Browser(String),
    Links(Vec<(String, String)>),
}

impl Listener {
    async fn may<B: Backend>(&self, shared: &Shared<B>, checked: &mut Option<Instant>) -> bool {
        match self {
            Self::Browser(token) => {
                let person = shared.sessions().person(token, auth::now());
                person.is_some_and(|person| shared.person(&person).is_some())
            }
            Self::Links(_) if checked.is_some_and(|at| at.elapsed() < LINK_CHECK) => true,
            Self::Links(links) => {
                *checked = Some(Instant::now());
                for (incident, code) in links {
                    if shared.linked(incident, code).await.is_some() {
                        return true;
                    }
                }
                false
            }
        }
    }
}

async fn follow<B: Backend>(
    shared: Arc<Shared<B>>,
    listener: Listener,
    send: mpsc::Sender<Bytes>,
    _place: OwnedSemaphorePermit,
) {
    let mut seen = None;
    let mut said = Instant::now();
    let mut checked = None;
    while listener.may(&shared, &mut checked).await {
        let stamp = Some(shared.backend.changed().await);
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

async fn file<B: Backend>(shared: &Shared<B>, request: &Parts, name: &str) -> Answer {
    if !matches!(request.method, Method::GET | Method::HEAD) {
        return message(StatusCode::METHOD_NOT_ALLOWED, "Not allowed.");
    }
    let headers = &request.headers;
    let wanted = Wanted::parse(name);
    let about = wanted.as_ref().map(Wanted::incident);
    if shared.visitors(headers, about).await.is_empty() {
        return message(StatusCode::UNAUTHORIZED, SIGN_IN);
    }
    let Some(wanted) = wanted else {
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
        Ok(File::Video(video)) => {
            let size = video.size();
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
            *answer.body_mut() = Contents::part(video, first, last);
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

fn page<B: Backend>(shared: &Shared<B>, method: &Method, path: &str) -> Answer {
    if !matches!(*method, Method::GET | Method::HEAD) {
        return message(StatusCode::METHOD_NOT_ALLOWED, "Not allowed.");
    }
    let bundled = path.starts_with("/assets/") && !path.contains("..");
    let file = match path {
        _ if is_page(path) => "/index.html",
        "/icon.png" | "/icon-192.png" | "/icon-512.png" | "/icon-maskable.png"
        | "/manifest.json" | "/sw.js" => path,
        _ if bundled => path,
        _ => return message(StatusCode::NOT_FOUND, "Not found."),
    };
    let Some((bytes, media)) = shared.backend.asset(file) else {
        return message(StatusCode::NOT_FOUND, "Not found.");
    };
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
        answer.headers_mut().insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("public, max-age=31536000, immutable"),
        );
    }
    answer
}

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
    #[serde(default)]
    keep: bool,
}

#[derive(Deserialize)]
struct Confirmed {
    password: String,
    args: Value,
}

#[derive(Deserialize)]
struct Asked {
    id: String,
}

#[derive(Deserialize)]
struct Opened {
    incident: Option<String>,
    code: Option<String>,
}

#[derive(Deserialize)]
struct NewDevice {
    code: String,
}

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

async fn sign_in<B: Backend>(
    shared: &Shared<B>,
    body: &[u8],
    browser: String,
    headers: &HeaderMap,
) -> Answer {
    let Ok(SignIn { password, keep }) = serde_json::from_slice(body) else {
        return message(StatusCode::BAD_REQUEST, NOT_VALID);
    };
    if let Some(refusal) = check_password(shared, password, StatusCode::UNAUTHORIZED).await {
        return refusal;
    }
    open(shared, OWNER, browser, keep, headers)
}

fn open<B>(
    shared: &Shared<B>,
    person: &str,
    browser: String,
    keep: bool,
    headers: &HeaderMap,
) -> Answer {
    let opened = {
        let mut sessions = shared.sessions();
        let now = auth::now();
        sessions
            .close(token(headers).unwrap_or_default(), now)
            .and_then(|()| sessions.open(person, browser, keep, now))
    };
    match opened {
        Ok(token) => {
            let cookie = cookie(COOKIE, &token, auth::life(keep).as_secs());
            with_cookie(ok(&Value::Null), cookie)
        }
        Err(err) => message(StatusCode::INTERNAL_SERVER_ERROR, &err),
    }
}

#[cfg(test)]
mod tests {
    use super::super::{
        cert::{self, tests::TempDir},
        clips::Clip,
        commands::Request,
        files::Video,
    };
    use super::*;
    use crate::people::{FILE, People, link_code, tests::input};
    use std::sync::atomic::{AtomicU64, Ordering};

    use rustls::pki_types::{CertificateDer, pem::PemObject};
    use tokio::{
        io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
        sync::Notify,
    };

    const ORIGIN: &str = "https://ruru.example.net";
    const PASSWORD: &str = "correct horse battery";
    const CLIP: &[u8] = &[7; 200_000];
    const PICTURE: &str = "/files/1000-ab/0123456789abcdef0123456789abcdef.jpg";
    const RECORDING: &str = "/files/1000-ab/clip-0-0-yard.mp4";

    const PAGE: &str = "<html class=\"is-browser\" lang=\"en\">";

    struct Fake {
        clip: Arc<Clip>,
        stamp: Arc<AtomicU64>,
        ends: Arc<AtomicU64>,
        slow: Arc<Notify>,
    }

    impl Backend for Fake {
        fn asset(&self, path: &str) -> Option<(Vec<u8>, String)> {
            match path {
                "/assets/app.js" => Some((b"js".to_vec(), "text/javascript".into())),
                "/sw.js" => Some((b"sw".to_vec(), "text/javascript".into())),
                _ => Some((b"<html lang=\"en\">".to_vec(), "text/html".into())),
            }
        }

        async fn changed(&self) -> u64 {
            self.stamp.load(Ordering::Relaxed)
        }

        async fn link_ends(&self, incident: &str) -> Option<u64> {
            (incident != "9000-ab").then(|| self.ends.load(Ordering::Relaxed))
        }

        async fn run(
            &self,
            name: &str,
            args: Value,
            visitor: Visitor,
            confirmed: bool,
        ) -> Result<Value, Refused> {
            if let Some(request) = Request::parse(name, args.clone()) {
                let who = json!([visitor.name, visitor.device.is_some()]);
                return if request.allowed(&visitor.scope) {
                    Ok(who)
                } else {
                    Err(Refused::Forbidden)
                };
            }
            match name {
                "echo" => Ok(args),
                "guarded" if !confirmed => Err(Refused::Unconfirmed),
                "guarded" => Ok(args),
                "slow" => {
                    self.slow.notified().await;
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
                Wanted::Footage { number: 1, .. } => Ok(File::Video(Video::Kept {
                    path: self.clip.path.clone(),
                    size: self.clip.size,
                })),
                Wanted::Footage { .. } => Err(Refused::Unknown),
                Wanted::Clip { at: 0, .. } => Ok(File::Video(Video::Clip(self.clip.clone()))),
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
        ends: Arc<AtomicU64>,
        slow: Arc<Notify>,
        sessions: SharedSessions,
        people: SharedPeople,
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
        let ends = Arc::new(AtomicU64::new(auth::now() + 1000));
        let slow = Arc::new(Notify::new());
        let fake = Fake {
            clip,
            stamp: stamp.clone(),
            ends: ends.clone(),
            slow: slow.clone(),
        };
        let people = Arc::new(Mutex::new(People::load(dir.0.join(FILE), || Ok(None))));
        let serving = serve(
            listener,
            tls,
            access,
            sessions.clone(),
            people.clone(),
            fake,
        );
        task.spawn(serving);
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
            ends,
            slow,
            sessions,
            people,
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

        async fn ask(&self, cookie: &str, path: &str, body: &Value) -> reqwest::Response {
            let request = self.post(path, body).header("Cookie", cookie);
            request.send().await.unwrap()
        }

        fn add(&self, name: &str, access: May) -> String {
            let mut people = people::lock(&self.people);
            people.set(input(None, name, access)).unwrap();
            people.all().last().unwrap().id.clone()
        }

        async fn device(&self, person: &str) -> String {
            let (code, _) = lock(&self.sessions).add_code(person, auth::now()).unwrap();
            let answer = self
                .ask("", "/api/use-code", &json!({ "code": code }))
                .await;
            assert_eq!(answer.status(), 200);
            set_cookie(&answer)
        }

        fn code(&self, person: &str, incident: &str) -> String {
            link_code(lock(&self.sessions).links(), person, incident)
        }

        async fn open(
            &self,
            cookie: &str,
            incident: &str,
            code: Option<&str>,
        ) -> reqwest::Response {
            let body = json!({ "incident": incident, "code": code });
            self.ask(cookie, "/api/session", &body).await
        }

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

    fn set_cookie(answer: &reqwest::Response) -> String {
        let cookie = answer.headers()["set-cookie"].to_str().unwrap();
        cookie.split(';').next().unwrap().to_string()
    }

    async fn read(answer: reqwest::Response) -> Value {
        assert_eq!(answer.status(), 200);
        serde_json::from_str(&answer.text().await.unwrap()).unwrap()
    }

    #[tokio::test]
    async fn the_service_worker_is_served_so_browsers_can_install_the_app() {
        let server = start("127.0.0.1").await;
        let worker = server.get("/sw.js").await;
        assert_eq!(worker.status(), 200);
        assert_eq!(worker.headers()["content-type"], "text/javascript");
        assert_eq!(worker.headers()["cache-control"], "no-store");
        assert_eq!(worker.text().await.unwrap(), "sw");
        assert!(CONTENT_POLICY.contains("worker-src 'self';"));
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
        for shipped in [
            "/icon.png",
            "/icon-192.png",
            "/icon-512.png",
            "/icon-maskable.png",
            "/manifest.json",
            "/sw.js",
        ] {
            assert_eq!(server.get(shipped).await.status(), 200, "{shipped}");
        }
        for missing in [
            "/assets/none.js",
            "/settings.json",
            "/assets/../x",
            "/settings/x.json",
            "/wall/x",
            "/incidents/x",
            "/incidents/1000-ab/x",
            "/incidents/all/report",
            "/incidents//report",
            "/device/",
            "/activity/x",
            "/activity/1000-ab/report",
            "/activity/day/today",
            "/activity/day/2026-1-02",
            "/activity/day/2026-12-02/x",
            "/other",
        ] {
            assert_eq!(server.get(missing).await.status(), 404, "{missing}");
        }
        for address in [
            "/",
            "/device",
            "/wall",
            "/settings",
            "/settings/",
            "/settings/home-assistant",
            "/settings/host-controls",
            "/settings/security-agent",
            "/incidents",
            "/incidents/",
            "/incidents/all",
            "/incidents/1000-ab",
            "/incidents/1000-ab/",
            "/incidents/1000-ab/report",
            "/activity",
            "/activity/1000-ab",
            "/activity/day",
            "/activity/day/2026-12-02",
        ] {
            let page = server.get(address).await;
            assert_eq!(page.status(), 200, "{address}");
            assert_eq!(page.text().await.unwrap(), PAGE, "{address}");
        }
    }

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
        let kept = server.cookie_for(true, "Max-Age=34560000").await;

        let server = start_in(server.dir, "127.0.0.1", &hash).await;
        assert_eq!(server.ask(&kept, echo, &json!({})).await.status(), 200);
        assert_eq!(server.ask(&short, echo, &json!({})).await.status(), 401);

        let changed = auth::hash("another long password").unwrap();
        let server = start_in(server.dir, "127.0.0.1", &changed).await;
        assert_eq!(server.ask(&kept, echo, &json!({})).await.status(), 401);
    }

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

    async fn say(stream: &mut (impl AsyncWrite + Unpin), words: &str) {
        stream.write_all(words.as_bytes()).await.unwrap();
        stream.flush().await.unwrap();
    }

    async fn hold(
        server: &Running,
        cookie: &str,
        count: usize,
    ) -> Vec<impl AsyncRead + AsyncWrite + Unpin + use<>> {
        let mut held = Vec::new();
        for _ in 0..count {
            let mut stream = connect(server).await;
            let head = format!(
                "GET {PICTURE} HTTP/1.1\r\nHost: ruru.example.net\r\nCookie: {cookie}\r\n\r\n"
            );
            say(&mut stream, &head).await;
            let answer = read_answer(&mut stream).await.unwrap();
            assert!(answer.starts_with("http/1.1 200"), "{answer}");
            held.push(stream);
        }
        held
    }

    #[tokio::test]
    async fn pictures_asked_for_while_every_place_is_taken_wait_for_one() {
        let server = start("127.0.0.1").await;
        let cookie = server.cookie().await;
        let mut held = hold(&server, &cookie, CONNECTIONS - 1).await;
        let mut asked = JoinSet::new();
        for _ in 0..8 {
            let request = server
                .client
                .get(server.url(PICTURE))
                .header("Host", "ruru.example.net")
                .header("Cookie", &cookie);
            asked.spawn(async move { request.send().await.map(|answer| answer.status().as_u16()) });
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
        held.truncate(CONNECTIONS / 2);
        while let Some(answer) = asked.join_next().await {
            assert_eq!(answer.unwrap().unwrap(), 200);
        }
    }

    #[tokio::test]
    async fn silent_and_slow_strangers_keep_nobody_out() {
        let server = start("127.0.0.1").await;
        let sam = server.add("Sam", May::Incidents);
        let (cookie, code) = (server.cookie().await, server.code(&sam, "1000-ab"));
        let working = hold(&server, &cookie, 1).await.pop();
        let mut strangers = Vec::new();
        let mut halves = Vec::new();
        for turn in 0..CONNECTIONS {
            if turn % 2 == 0 {
                let silent = TcpStream::connect(("127.0.0.1", server.port)).await;
                strangers.push(silent.unwrap());
            } else {
                let mut slow = connect(&server).await;
                let head = format!(
                    "POST /api/sign-in HTTP/1.1\r\nHost: ruru.example.net\r\nOrigin: {ORIGIN}\r\nContent-Length: 50\r\n\r\n{{"
                );
                say(&mut slow, &head).await;
                halves.push(slow);
            }
        }
        server.client.get(server.url("/")).send().await.unwrap();
        for _ in 0..3 {
            let mut fresh = hold(&server, &cookie, 1).await;
            assert_eq!(fresh.len(), 1);
            fresh.clear();
            let opened = server.open("", "1000-ab", Some(&code)).await;
            assert_eq!(opened.status(), 200);
        }
        let mut working = working.unwrap();
        say(
            &mut working,
            "GET / HTTP/1.1\r\nHost: ruru.example.net\r\n\r\n",
        )
        .await;
        assert!(read_answer(&mut working).await.is_ok(), "it was signed in");
    }

    const INCIDENT: &str = "/api/command/security_incident";

    #[tokio::test]
    async fn a_device_code_signs_in_once_as_its_person() {
        let server = start("127.0.0.1").await;
        let sam = server.add("Sam", May::Incidents);
        let (code, _) = lock(&server.sessions).add_code(&sam, auth::now()).unwrap();
        let body = json!({ "code": code });
        let before = server.cookie().await;
        let answer = server.ask(&before, "/api/use-code", &body).await;
        assert_eq!(answer.status(), 200);
        let kept = answer.headers()["set-cookie"].to_str().unwrap();
        assert!(kept.contains("Max-Age=34560000") && !kept.contains(&code));
        let cookie = set_cookie(&answer);
        let who = read(server.ask(&cookie, "/api/session", &json!({})).await).await;
        assert_eq!(who, json!({ "name": "Sam", "access": "incidents" }));
        let old = server.ask(&before, "/api/session", &json!({})).await;
        assert_eq!(old.status(), 401, "replaced");
        let again = server.ask("", "/api/use-code", &body).await;
        assert_eq!(again.status(), 410);
        assert!(again.headers().get("set-cookie").is_none());
        assert_eq!(
            server.ask("", "/api/use-code", &json!({})).await.status(),
            400
        );
    }

    #[tokio::test]
    async fn access_is_looked_up_for_every_request() {
        let server = start("127.0.0.1").await;
        let sam = server.add("Sam", May::Incidents);
        let cookie = server.device(&sam).await;
        let settings = "/api/command/get_settings";
        let about = json!({ "id": "1000-ab" });
        let ask = async |path: &str, body: &Value| server.ask(&cookie, path, body).await.status();
        assert_eq!(ask(INCIDENT, &about).await, 200);
        assert_eq!(server.fetch(&cookie, PICTURE, None).await.status(), 200);
        assert_eq!(ask(settings, &json!({})).await, 403);
        assert_eq!(
            ask("/api/command/delete_security_report", &about).await,
            403
        );
        assert_eq!(ask("/api/command/incident_cost", &about).await, 403);
        let confirmed = json!({ "password": PASSWORD, "args": {} });
        assert_eq!(ask("/api/confirmed/get_settings", &confirmed).await, 403);

        let change = |access| people::lock(&server.people).set(input(Some(&sam), "Sam", access));
        change(May::Admin).unwrap();
        assert_eq!(ask(settings, &json!({})).await, 200);
        change(May::Incidents).unwrap();
        assert_eq!(ask(settings, &json!({})).await, 403);

        let mut listening = server.fetch(&cookie, "/changes", None).await;
        next(&mut listening).await.unwrap();
        people::lock(&server.people).remove(&sam).unwrap();
        assert_eq!(ask(INCIDENT, &about).await, 401);
        assert_eq!(server.fetch(&cookie, PICTURE, None).await.status(), 401);
        assert_eq!(next(&mut listening).await, None);
    }

    #[tokio::test]
    async fn an_alert_link_opens_its_own_incident_and_nothing_else() {
        let server = start("127.0.0.1").await;
        let sam = server.add("Sam", May::Admin);
        let code = server.code(&sam, "1000-ab");
        let answer = server.open("", "1000-ab", Some(&code)).await;
        let cookie = set_cookie(&answer);
        for part in ["Secure", "HttpOnly", "SameSite=Strict", "Path=/"] {
            assert!(
                answer.headers()["set-cookie"]
                    .to_str()
                    .unwrap()
                    .contains(part)
            );
        }
        assert_eq!(
            read(answer).await,
            json!({ "name": "Sam", "access": "incident" })
        );
        assert_eq!(server.open(&cookie, "1000-ab", None).await.status(), 200);
        let about = |id: &str| json!({ "id": id });
        let seen = server.ask(&cookie, INCIDENT, &about("1000-ab")).await;
        assert_eq!(read(seen).await, json!(["Sam", false]));
        let answered = json!({ "id": "1000-ab", "response": "confirmed" });
        let answered = server.ask(&cookie, "/api/command/respond_to_incident", &answered);
        assert_eq!(answered.await.status(), 200);
        for path in [PICTURE, RECORDING, "/files/1000-ab/report.html"] {
            assert_eq!(
                server.fetch(&cookie, path, None).await.status(),
                200,
                "{path}"
            );
            let other = path.replace("1000-ab", "2000-ab");
            assert_eq!(server.fetch(&cookie, &other, None).await.status(), 401);
        }
        assert_eq!(server.fetch(&cookie, "/changes", None).await.status(), 200);
        for (path, body, status) in [
            (INCIDENT, about("2000-ab"), 401),
            ("/api/command/security_incidents", json!({}), 403),
            ("/api/command/get_settings", json!({}), 403),
            ("/api/command/app_info", json!({}), 403),
            ("/api/command/delete_security_report", about("1000-ab"), 403),
            ("/api/command/incident_cost", about("1000-ab"), 403),
            ("/api/confirmed/people", json!({}), 401),
            ("/api/sign-out", json!({}), 401),
        ] {
            assert_eq!(
                server.ask(&cookie, path, &body).await.status(),
                status,
                "{path}"
            );
        }
        for (incident, code) in [("2000-ab", code.as_str()), ("1000-ab", "guess")] {
            let refused = server.open("", incident, Some(code)).await;
            assert_eq!(refused.status(), 410, "{incident}");
            assert!(refused.headers().get("set-cookie").is_none());
        }
        assert_eq!(server.open("", "1000-ab", None).await.status(), 401);
        let still = server.open(&cookie, "1000-ab", Some("guess")).await;
        assert_eq!(still.status(), 200);
        assert!(still.headers().get("set-cookie").is_none());
        assert!(
            lock(&server.sessions)
                .devices(&sam, None, auth::now())
                .is_empty()
        );
    }

    #[tokio::test]
    async fn an_alert_link_ends_with_its_time_its_person_and_the_password() {
        let server = start("127.0.0.1").await;
        let sam = server.add("Sam", May::Incidents);
        let code = server.code(&sam, "1000-ab");
        let cookie = set_cookie(&server.open("", "1000-ab", Some(&code)).await);
        let about = json!({ "id": "1000-ab" });
        let mut listening = server.fetch(&cookie, "/changes", None).await;
        next(&mut listening).await.unwrap();

        let ends = server.ends.swap(auth::now(), Ordering::Relaxed);
        assert_eq!(server.open(&cookie, "1000-ab", None).await.status(), 410);
        assert_eq!(server.ask(&cookie, INCIDENT, &about).await.status(), 401);
        assert_eq!(server.fetch(&cookie, PICTURE, None).await.status(), 401);
        assert_eq!(next(&mut listening).await, None);
        server.ends.store(ends, Ordering::Relaxed);
        assert_eq!(server.ask(&cookie, INCIDENT, &about).await.status(), 200);
        let deleted = server.code(&sam, "9000-ab");
        let deleted = server.open("", "9000-ab", Some(&deleted)).await;
        assert_eq!(deleted.status(), 410, "the incident is gone");

        people::lock(&server.people).remove(&sam).unwrap();
        assert_eq!(server.ask(&cookie, INCIDENT, &about).await.status(), 401);
        assert_eq!(server.open("", "1000-ab", Some(&code)).await.status(), 410);

        let hash = auth::hash(PASSWORD).unwrap();
        let server = start_in(server.dir, "127.0.0.1", &hash).await;
        let code = server.code(OWNER, "1000-ab");
        let server = start_in(server.dir, "127.0.0.1", &hash).await;
        assert_eq!(server.open("", "1000-ab", Some(&code)).await.status(), 200);
        let changed = auth::hash("another long password").unwrap();
        let server = start_in(server.dir, "127.0.0.1", &changed).await;
        assert_eq!(server.open("", "1000-ab", Some(&code)).await.status(), 410);
    }

    #[tokio::test]
    async fn an_alert_link_leaves_a_signed_in_browser_as_it_is() {
        let server = start("127.0.0.1").await;
        let sam = server.add("Sam", May::Incidents);
        let cookie = server.device(&sam).await;
        for code in [server.code(OWNER, "1000-ab"), "expired".into()] {
            let answer = server.open(&cookie, "1000-ab", Some(&code)).await;
            assert_eq!(set_cookie(&answer), cookie, "only renewed");
            assert_eq!(read(answer).await["access"], "incidents");
        }
        let every = server
            .ask(&cookie, "/api/command/security_incidents", &json!({}))
            .await;
        assert_eq!(every.status(), 200);
    }

    #[tokio::test]
    async fn signing_in_again_replaces_the_browsers_session() {
        let server = start("127.0.0.1").await;
        let before = server.cookie().await;
        let body = json!({ "password": PASSWORD });
        let again = server.ask(&before, "/api/sign-in", &body).await;
        assert_eq!(again.status(), 200);
        let answer = server.ask(&before, "/api/session", &json!({})).await;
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

        const FOOTAGE: &str = "/files/1000-ab/footage-1.mp4";
        for _ in 0..2 {
            let part = server.fetch(&cookie, FOOTAGE, Some("bytes=-5")).await;
            assert_eq!(part.status(), 206);
            assert_eq!(part.headers()["content-type"], "video/mp4");
            assert_eq!(part.bytes().await.unwrap(), CLIP[CLIP.len() - 5..]);
        }
        let older = server.fetch(&cookie, "/files/1000-ab/footage-0.mp4", None);
        assert_eq!(older.await.status(), 404);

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
        let echo = server.ask(&cookie, "/api/command/echo", &args).await;
        assert_eq!(echo.status(), 200);
    }

    #[tokio::test]
    async fn an_answer_the_page_already_has_is_not_sent_again() {
        let server = start("127.0.0.1").await;
        let sam = server.add("Sam", May::Incidents);
        let (owner, person) = (server.cookie().await, server.device(&sam).await);
        let code = server.code(&sam, "1000-ab");
        let link = set_cookie(&server.open("", "1000-ab", Some(&code)).await);
        let about = json!({ "id": "1000-ab" });
        let ask = async |cookie: &str, path: &str, body: &Value, known: &str| {
            let request = server.post(path, body).header("Cookie", cookie);
            request.header("Ruru-Known", known).send().await.unwrap()
        };
        for cookie in [&owner, &person, &link] {
            let first = ask(cookie, INCIDENT, &about, "").await;
            let stamp = first.headers()["ruru-stamp"].to_str().unwrap().to_string();
            read(first).await;
            let same = ask(cookie, INCIDENT, &about, &stamp).await;
            assert_eq!(same.status(), 204);
            assert_eq!(same.headers()["ruru-stamp"], stamp.as_str());
            assert!(same.bytes().await.unwrap().is_empty());
        }
        let echo = "/api/command/echo";
        let before = ask(&owner, echo, &json!({ "doing": null }), "").await;
        let stamp = before.headers()["ruru-stamp"].to_str().unwrap().to_string();
        let changed = ask(&owner, echo, &json!({ "doing": "looking" }), &stamp).await;
        assert_eq!(read(changed).await, json!({ "doing": "looking" }));

        let plain = server.ask(&owner, INCIDENT, &about).await;
        assert!(plain.headers().get("ruru-stamp").is_none(), "an older page");
        for (cookie, status) in [(&link, 403), (&String::new(), 401)] {
            let list = ask(
                cookie,
                "/api/command/security_incidents",
                &json!({}),
                &stamp,
            )
            .await;
            assert_eq!(list.status(), status);
            assert!(list.headers().get("ruru-stamp").is_none());
        }
    }

    #[tokio::test]
    async fn a_silent_stranger_is_sent_away_and_a_signed_in_browser_is_not() {
        let server = start("127.0.0.1").await;
        let cookie = server.cookie().await;
        let mut browser = hold(&server, &cookie, 1).await.pop().unwrap();
        let mut silent = connect(&server).await;
        let left = tokio::time::timeout(FIRST_REQUEST * 3, silent.read_u8()).await;
        assert!(left.expect("it stayed").is_err());
        say(
            &mut browser,
            "GET / HTTP/1.1\r\nHost: ruru.example.net\r\n\r\n",
        )
        .await;
        assert!(read_answer(&mut browser).await.is_ok());
    }

    #[tokio::test]
    async fn slow_work_is_asked_for_again_until_it_is_done() {
        let server = start("127.0.0.1").await;
        let cookie = server.cookie().await;
        let other = server.cookie().await;
        let args = json!({ "a": 1 });
        let first = server.ask(&cookie, "/api/command/slow", &args).await;
        assert_eq!(first.status(), 202);
        let named: Value = serde_json::from_str(&first.text().await.unwrap()).unwrap();
        let again = json!({ "id": named["work"] });
        assert_eq!(server.ask("", "/api/work", &again).await.status(), 401);
        let other = server.ask(&other, "/api/work", &again).await;
        assert_eq!(other.status(), 422, "someone else's");
        people::lock(&server.people)
            .set(input(Some(people::OWNER), "Kim", May::Admin))
            .unwrap();
        let dropped = server.ask(&cookie, "/api/work", &again);
        assert!(
            tokio::time::timeout(PATIENCE / 10, dropped).await.is_err(),
            "it was not done yet"
        );
        server.slow.notify_one();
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
