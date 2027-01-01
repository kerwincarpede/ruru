use std::{
    collections::BTreeMap,
    sync::{Arc, Mutex},
    time::Duration,
};

use bytes::BytesMut;
use rumqttc::{QoS, mqttbytes::v4};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel},
    task::JoinHandle,
};

use futures_util::{SinkExt, StreamExt};
use serde_json::{Map, Value, json};
use tokio_tungstenite::tungstenite::Message;

use super::wire::Request;

pub fn answer(person: &str, threat: &str) -> Value {
    json!({
        "person": person, "person_where": "at_gate", "vehicle": "no",
        "vehicle_where": "nowhere", "vehicle_moving": "no", "title": "Person at the gate",
        "happened": "A person waits.", "uncertain": "", "threat": threat, "confidence": "high",
    })
}

#[derive(Clone, Default)]
pub struct By {
    pub id: &'static str,
    pub parent: Option<&'static str>,
    pub user: Option<&'static str>,
}

pub fn by(id: &'static str) -> By {
    By {
        id,
        ..By::default()
    }
}

pub fn after(id: &'static str, parent: &'static str) -> By {
    By {
        parent: Some(parent),
        ..by(id)
    }
}

struct Entity {
    state: String,
    attributes: Map<String, Value>,
    by: By,
    changed: f64,
    updated: f64,
}

#[derive(Default)]
pub struct House(BTreeMap<String, Entity>);

impl House {
    fn whole(entity: &Entity) -> Value {
        let By { id, parent, user } = &entity.by;
        let context = if parent.is_none() && user.is_none() {
            json!(id)
        } else {
            json!({ "id": id, "parent_id": parent, "user_id": user })
        };
        let mut whole = json!({
            "s": entity.state, "a": entity.attributes, "c": context, "lc": entity.changed,
        });
        if entity.updated != entity.changed {
            whole["lu"] = json!(entity.updated);
        }
        whole
    }

    pub fn all(&self) -> Value {
        let all: Map<_, _> = self
            .0
            .iter()
            .map(|(id, entity)| (id.clone(), Self::whole(entity)))
            .collect();
        json!({ "a": all })
    }

    pub fn write(&mut self, id: &str, state: &str, attributes: Value, by: By, at: f64) -> Value {
        let mut new = Entity {
            state: state.into(),
            attributes: attributes.as_object().unwrap().clone(),
            by,
            changed: at,
            updated: at,
        };
        let Some(old) = self.0.remove(id) else {
            let whole = Self::whole(&new);
            self.0.insert(id.into(), new);
            return json!({ "a": { id: whole } });
        };
        let mut added = json!({});
        if old.state == new.state {
            new.changed = old.changed;
            added["lu"] = json!(new.updated);
        } else {
            added["s"] = json!(new.state);
            added["lc"] = json!(new.changed);
        }
        let mut context = Map::new();
        if old.by.parent != new.by.parent {
            context.insert("parent_id".into(), json!(new.by.parent));
        }
        if old.by.user != new.by.user {
            context.insert("user_id".into(), json!(new.by.user));
        }
        if !context.is_empty() {
            if old.by.id != new.by.id {
                context.insert("id".into(), json!(new.by.id));
            }
            added["c"] = context.into();
        } else if old.by.id != new.by.id {
            added["c"] = json!(new.by.id);
        }
        let mut changes = json!({});
        let more: Map<_, _> = new
            .attributes
            .iter()
            .filter(|(name, value)| old.attributes.get(*name) != Some(value))
            .map(|(name, value)| (name.clone(), value.clone()))
            .collect();
        if !more.is_empty() {
            added["a"] = more.into();
        }
        let gone: Vec<_> = old
            .attributes
            .keys()
            .filter(|name| !new.attributes.contains_key(*name))
            .collect();
        if !gone.is_empty() {
            changes["-"] = json!({ "a": gone });
        }
        changes["+"] = added;
        self.0.insert(id.into(), new);
        json!({ "c": { id: changes } })
    }
}

pub struct HomeStand {
    pub url: String,
    pub first: Arc<Mutex<Value>>,
    pub registry: Arc<Mutex<Value>>,
    pub send: UnboundedSender<Value>,
    pub heard: UnboundedReceiver<Value>,
}

pub async fn home_assistant(first: Value) -> HomeStand {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let (hear, heard) = unbounded_channel();
    let (send, mut events) = unbounded_channel::<Value>();
    let first = Arc::new(Mutex::new(first));
    let now = first.clone();
    let registry = Arc::new(Mutex::new(json!({ "success": true, "result": {
        "platform": "alarmo", "unique_id": "alarmo_area_1755",
    } })));
    let entry = registry.clone();
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let mut socket = tokio_tungstenite::accept_async(stream).await.unwrap();
            let hello = json!({ "type": "auth_required" }).to_string();
            socket.send(Message::text(hello)).await.unwrap();
            let mut following = None;
            let mut registry = Value::Null;
            loop {
                let answers = tokio::select! {
                    message = socket.next() => {
                        let Some(Ok(message)) = message else { break };
                        let Ok(text) = message.into_text() else { break };
                        let Ok(asked) = serde_json::from_str::<Value>(text.as_str()) else {
                            break;
                        };
                        let _ = hear.send(asked.clone());
                        let done = json!({
                            "id": asked["id"], "type": "result", "success": true, "result": null,
                        });
                        match asked["type"].as_str().unwrap() {
                            "auth" if asked["access_token"] == "good" => {
                                vec![json!({ "type": "auth_ok" })]
                            }
                            "auth" => vec![json!({ "type": "auth_invalid" })],
                            "subscribe_entities" => {
                                following = Some(asked["id"].clone());
                                let event = now.lock().unwrap().clone();
                                vec![done, json!({
                                    "id": asked["id"], "type": "event", "event": event,
                                })]
                            }
                            "config/entity_registry/get" => {
                                registry = asked["id"].clone();
                                let mut answer = entry.lock().unwrap().clone();
                                if answer.is_null() {
                                    vec![]
                                } else {
                                    answer["id"] = registry.clone();
                                    answer["type"] = "result".into();
                                    vec![answer]
                                }
                            }
                            "get_states" => vec![json!({
                                "id": asked["id"], "type": "result", "success": true, "result": [
                                    { "entity_id": "lock.shed", "attributes": { "friendly_name": "Shed" } },
                                    { "entity_id": "binary_sensor.gate", "attributes": {} },
                                    { "entity_id": "../x", "attributes": {} },
                                ],
                            })],
                            _ => vec![done],
                        }
                    }
                    Some(event) = events.recv(), if following.is_some() => {
                        if event.is_null() {
                            break;
                        }
                        if let Some(entry) = event.get("registry") {
                            vec![json!({
                                "id": registry, "type": "result", "success": true, "result": entry,
                            })]
                        } else {
                            vec![json!({ "id": following, "type": "event", "event": event })]
                        }
                    }
                };
                for answer in answers {
                    if socket
                        .send(Message::text(answer.to_string()))
                        .await
                        .is_err()
                    {
                        break;
                    }
                }
            }
        }
    });
    HomeStand {
        url,
        first,
        registry,
        send,
        heard,
    }
}

pub fn request(reason: &str) -> Request {
    Request {
        cameras: Vec::new(),
        group: None,
        near: Vec::new(),
        minutes: 1,
        reason: reason.into(),
    }
}

pub async fn answer_once(status: &str, body: &'static [u8]) -> (String, JoinHandle<String>) {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let seen = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut buffer = vec![0; 16 * 1024];
        let read = stream.read(&mut buffer).await.unwrap();
        stream.write_all(head.as_bytes()).await.unwrap();
        stream.write_all(body).await.unwrap();
        String::from_utf8_lossy(&buffer[..read]).into_owned()
    });
    (url, seen)
}

type Broker = (
    u16,
    UnboundedReceiver<(String, Vec<u8>, bool)>,
    UnboundedSender<(String, String)>,
);

pub async fn broker() -> Broker {
    broker_refusing("").await
}

pub async fn broker_refusing(refused: &'static str) -> Broker {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let (seen, published) = unbounded_channel();
    let (publish, mut to_client) = unbounded_channel::<(String, String)>();
    tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut bytes = BytesMut::new();
        let mut chunk = [0; 256];
        loop {
            let mut out = BytesMut::new();
            tokio::select! {
                read = stream.read(&mut chunk) => {
                    let read = read.unwrap_or(0);
                    if read == 0 {
                        return;
                    }
                    bytes.extend_from_slice(&chunk[..read]);
                    while let Ok(packet) = v4::Packet::read(&mut bytes, 4 * 1024 * 1024) {
                        match packet {
                            v4::Packet::Connect(_) => {
                                v4::ConnAck::new(v4::ConnectReturnCode::Success, false)
                                    .write(&mut out)
                                    .unwrap();
                            }
                            v4::Packet::Subscribe(subscribe) => {
                                let codes = subscribe
                                    .filters
                                    .iter()
                                    .map(|filter| match filter.path == refused {
                                        true => v4::SubscribeReasonCode::Failure,
                                        false => v4::SubscribeReasonCode::Success(filter.qos),
                                    })
                                    .collect();
                                v4::SubAck::new(subscribe.pkid, codes)
                                    .write(&mut out)
                                    .unwrap();
                            }
                            v4::Packet::Publish(publish) => {
                                v4::PubAck::new(publish.pkid).write(&mut out).unwrap();
                                tokio::time::sleep(Duration::from_millis(5)).await;
                                let _ = seen.send((
                                    publish.topic,
                                    publish.payload.to_vec(),
                                    publish.retain,
                                ));
                            }
                            v4::Packet::Disconnect => return,
                            _ => {}
                        }
                    }
                }
                Some((topic, payload)) = to_client.recv() => {
                    let mut publish = v4::Publish::new(topic, QoS::AtLeastOnce, payload);
                    publish.pkid = 1;
                    publish.write(&mut out).unwrap();
                }
            }
            if stream.write_all(&out).await.is_err() {
                return;
            }
        }
    });
    (port, published, publish)
}

pub async fn server(
    respond: impl Fn(&str) -> Vec<u8> + Send + 'static,
) -> (String, UnboundedReceiver<String>) {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let (seen, requests) = unbounded_channel();
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let mut request = Vec::new();
            let mut buffer = [0; 4096];
            loop {
                let read = stream.read(&mut buffer).await.unwrap_or(0);
                request.extend_from_slice(&buffer[..read]);
                let text = String::from_utf8_lossy(&request).to_lowercase();
                let length = text
                    .split("content-length: ")
                    .nth(1)
                    .and_then(|rest| rest.lines().next()?.trim().parse().ok())
                    .unwrap_or(0);
                let end = text.find("\r\n\r\n").map(|at| at + 4 + length);
                if read == 0 || end.is_some_and(|end| request.len() >= end) {
                    break;
                }
            }
            let request = String::from_utf8_lossy(&request).into_owned();
            let body = respond(request.lines().next().unwrap_or_default());
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            let _ = stream.write_all(&[head.into_bytes(), body].concat()).await;
            let _ = seen.send(request);
        }
    });
    (url, requests)
}

pub async fn mail_server(verdict: &'static str) -> (u16, UnboundedReceiver<String>) {
    use tokio::io::AsyncBufReadExt;

    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let (seen, messages) = unbounded_channel();
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let (read, mut write) = stream.into_split();
            let mut lines = tokio::io::BufReader::new(read).lines();
            let mut message: Option<String> = None;
            write.write_all(b"220 ready\r\n").await.unwrap();
            while let Ok(Some(line)) = lines.next_line().await {
                let reply = match &mut message {
                    Some(text) if line == "." => {
                        let _ = seen.send(std::mem::take(text));
                        message = None;
                        verdict
                    }
                    Some(text) => {
                        text.push_str(&line);
                        text.push('\n');
                        continue;
                    }
                    None if line == "DATA" => {
                        message = Some(String::new());
                        "354 go on"
                    }
                    None if line == "QUIT" => break,
                    None => "250 ok",
                };
                let _ = write.write_all(format!("{reply}\r\n").as_bytes()).await;
            }
        }
    });
    (port, messages)
}
