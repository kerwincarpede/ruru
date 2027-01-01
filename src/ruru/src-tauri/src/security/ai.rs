use std::{
    collections::BTreeSet,
    env, io,
    net::{ToSocketAddrs, UdpSocket},
    os::unix::process::ExitStatusExt,
    path::{Path, PathBuf},
    process::{ExitStatus, Stdio},
    sync::{Mutex, MutexGuard, PoisonError},
    time::Duration,
};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::Command,
};

use super::{
    AiInput, Provider,
    spent::{self, Bill, Tokens},
    store::private_dir,
};
use crate::settings::normalise_frigate_url;

const TIMEOUT: Duration = Duration::from_secs(60);
const MAX_TOKENS: u32 = 16_384;
const FEWER_TOKENS: u32 = 4096;
const SAYING_WHY: Duration = Duration::from_secs(5);
const MAX_REPLY: usize = 1024 * 1024;
const MAX_STREAM: usize = 32 * 1024 * 1024;

pub type Hear<'a> = &'a (dyn Fn(&str) + Sync);

#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(Debug))]
#[serde(default)]
pub struct Ai {
    pub provider: Provider,
    pub model: String,
    pub url: String,
    pub key: String,
}

pub struct Question {
    pub rules: String,
    pub text: String,
    pub pictures: Vec<Picture>,
    pub schema: Value,
    pub effort: Option<&'static str>,
    pub bill: Option<Bill>,
}

pub struct Picture {
    pub label: String,
    pub jpeg: Vec<u8>,
}

impl Ai {
    pub fn chosen(&self) -> bool {
        self.provider != Provider::None
    }

    fn name(&self) -> &'static str {
        match self.provider {
            Provider::None => "",
            Provider::Ollama => "Ollama",
            Provider::OpenRouter => "OpenRouter",
            Provider::OpenAi => "OpenAI",
            Provider::ClaudeCode => "Claude Code",
        }
    }

    pub fn label(&self) -> String {
        format!("{} ({})", self.name(), self.model)
    }

    pub fn set(&mut self, input: AiInput) -> Result<(), String> {
        let AiInput {
            provider,
            model,
            url,
            key,
        } = input;
        if provider == Provider::None {
            *self = Self::default();
            return Ok(());
        }
        let model = model.trim().to_string();
        if model.is_empty() {
            return Err("Enter the AI’s model.".into());
        }
        valid_model(&model)?;
        let key = key.unwrap_or_default().trim().to_string();
        if key.len() > 512 || !is_graphic(&key) {
            return Err("That key is not valid.".into());
        }
        let key = match provider {
            Provider::Ollama => String::new(),
            _ if key.is_empty() && provider == self.provider => self.key.clone(),
            _ => key,
        };
        if key.is_empty() && matches!(provider, Provider::OpenRouter | Provider::OpenAi) {
            return Err("Enter the AI’s API key.".into());
        }
        let url = if provider == Provider::Ollama {
            let url = normalise_frigate_url(&url)
                .map_err(|_| "Enter an Ollama URL starting with http:// or https://.")?;
            url.strip_suffix("/v1").unwrap_or(&url).to_string()
        } else {
            String::new()
        };
        *self = Self {
            provider,
            model,
            url,
            key,
        };
        Ok(())
    }

    pub async fn ask(&self, question: &Question, claude: &Path) -> Result<String, String> {
        self.ask_within(TIMEOUT, question, claude, None).await
    }

    pub async fn ask_within(
        &self,
        limit: Duration,
        question: &Question,
        claude: &Path,
        hear: Option<Hear<'_>>,
    ) -> Result<String, String> {
        let mut asked = question.bill.as_ref().map(|bill| bill.asked(self.label()));
        let mut uncounted = Tokens::default();
        let used = asked
            .as_mut()
            .map_or(&mut uncounted, |asked| &mut asked.used);
        let mut refusal = None;
        let answer = async {
            let refusal = &mut refusal;
            match self.provider {
                Provider::None => Err("No AI is chosen.".into()),
                Provider::Ollama => {
                    self.chat(&format!("{}/v1", self.url), question, hear, used, refusal)
                        .await
                }
                Provider::OpenRouter => {
                    self.chat(
                        "https://openrouter.ai/api/v1",
                        question,
                        hear,
                        used,
                        refusal,
                    )
                    .await
                }
                Provider::OpenAi => {
                    self.chat("https://api.openai.com/v1", question, hear, used, refusal)
                        .await
                }
                Provider::ClaudeCode => {
                    let program = find_claude().ok_or(
                        "Claude Code was not found. Install it for the account Ruru runs as.",
                    )?;
                    self.claude(&program, claude, question, hear, used).await
                }
            }
        };
        tokio::time::timeout(limit, answer)
            .await
            .unwrap_or_else(|_| {
                Err(format!(
                    "{} did not answer within {} seconds.",
                    self.name(),
                    limit.as_secs()
                ))
            })
            .map_err(|why| refusal.unwrap_or(why))
    }

    fn body(&self, question: &Question, stream: bool, counted: bool, most: u32) -> Value {
        let mut content = vec![json!({ "type": "text", "text": question.text })];
        for picture in &question.pictures {
            let data = STANDARD.encode(&picture.jpeg);
            content.push(json!({ "type": "text", "text": picture.label }));
            content.push(json!({
                "type": "image_url",
                "image_url": { "url": format!("data:image/jpeg;base64,{data}") },
            }));
        }
        let mut body = json!({
            "model": self.model,
            "stream": stream,
            "messages": [
                { "role": "system", "content": question.rules },
                { "role": "user", "content": content },
            ],
            "response_format": {
                "type": "json_schema",
                "json_schema": {
                    "name": "assessment",
                    "strict": true,
                    "schema": question.schema,
                },
            },
        });
        match self.provider {
            Provider::OpenAi => {
                body["max_completion_tokens"] = most.into();
                body["store"] = false.into();
            }
            Provider::OpenRouter => {
                body["max_tokens"] = most.into();
                body["provider"] = json!({
                    "require_parameters": true,
                    "data_collection": "deny",
                });
            }
            _ => body["max_tokens"] = most.into(),
        }
        if counted {
            body["stream_options"] = json!({ "include_usage": true });
        }
        body
    }

    async fn chat(
        &self,
        base: &str,
        question: &Question,
        hear: Option<Hear<'_>>,
        used: &mut Tokens,
        refusal: &mut Option<String>,
    ) -> Result<String, String> {
        let client = crate::frigate::client_builder()
            .timeout(TIMEOUT * 2)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|err| err.to_string())?;
        let send = |counted: bool, most: u32| {
            let mut request = client
                .post(format!("{base}/chat/completions"))
                .header("Content-Type", "application/json")
                .body(
                    self.body(question, hear.is_some(), counted, most)
                        .to_string(),
                );
            if !self.key.is_empty() {
                request = request.bearer_auth(&self.key);
            }
            request.send()
        };
        let counted = hear.is_some()
            && question.bill.is_some()
            && match self.provider {
                Provider::OpenAi => true,
                Provider::Ollama => !uncounted().contains(base),
                _ => false,
            };
        let lost = |err: reqwest::Error| {
            let cause = crate::frigate::describe(&err.without_url());
            format!("Could not reach {}: {cause}", self.name())
        };
        *used = Tokens::unknown();
        let (mut counts, mut most) = (counted, MAX_TOKENS);
        let mut response = loop {
            let mut response = send(counts, most).await.map_err(|err| {
                if err.is_connect() {
                    *used = Tokens::default();
                }
                lost(err)
            })?;
            if response.status().is_success() {
                if counted && !counts {
                    uncounted().insert(base.into());
                }
                *refusal = None;
                break response;
            }
            let status = response.status().as_u16();
            let first = refusal.is_none();
            refusal.get_or_insert_with(|| self.refused(status, ""));
            let said = match status {
                400 | 402 | 403 | 422 => why(&mut response).await,
                _ => String::new(),
            };
            if first {
                *refusal = Some(self.refused(status, &said));
            }
            if counts
                && self.provider == Provider::Ollama
                && matches!(status, 400 | 422)
                && said.contains("stream_options")
            {
                counts = false;
            } else if most > FEWER_TOKENS && self.may_want_fewer(status, &said) {
                most = FEWER_TOKENS;
            } else {
                *used = Tokens::default();
                return Err(self.refused(status, &said));
            }
        };
        let priced = self.provider == Provider::OpenRouter;
        let mut reply = Reply::default();
        let mut size = 0;
        while let Some(chunk) = response.chunk().await.map_err(lost)? {
            size += chunk.len();
            let grown = reply.take(&chunk);
            if let Some(tokens) = spent::chat(&reply.usage, priced) {
                *used = tokens.so_far();
            }
            if size > MAX_STREAM || reply.size() > MAX_REPLY {
                return Err(format!("{}’s answer was too long.", self.name()));
            }
            if grown && let Some(hear) = hear {
                hear(&reply.text);
            }
        }
        let (answer, usage) = reply.answer();
        if let Some(tokens) = spent::chat(&usage, priced) {
            *used = tokens;
        }
        answer.map_err(|lost| self.explain(&lost))
    }

    fn may_want_fewer(&self, status: u16, said: &str) -> bool {
        said.contains("max_tokens")
            || said.contains("max_completion_tokens")
            || (self.provider == Provider::OpenRouter && matches!(status, 404 | 503))
    }

    fn explain(&self, lost: &Lost) -> String {
        let name = self.name();
        match lost {
            Lost::Nothing => format!("{name} gave no answer."),
            Lost::Refused => format!("{name} refused to answer."),
            Lost::CutOff if self.provider == Provider::Ollama => format!(
                "{name}’s answer was cut off at its length limit. Raise Ollama’s context length, or choose a model that thinks less."
            ),
            Lost::CutOff => format!(
                "{name}’s answer was cut off at its length limit. Choose a model that thinks less."
            ),
            Lost::Failed(error) => match error["code"].as_u64() {
                Some(code @ 400..600) => {
                    self.refused(code as u16, &json!({ "error": error }).to_string())
                }
                _ => format!("{name} stopped with an error."),
            },
        }
    }

    fn refused(&self, status: u16, said: &str) -> String {
        let name = self.name();
        match (status, self.provider) {
            (401 | 403, Provider::Ollama) => format!(
                "Ollama’s address refused Ruru with HTTP {status}. Check the Ollama URL, and that it lets this computer in without signing in."
            ),
            (403, Provider::OpenRouter) => {
                let said: Value = serde_json::from_str(said).unwrap_or_default();
                let details = &said["error"]["metadata"];
                if !details["reasons"].is_null() {
                    "OpenRouter’s moderation refused the question.".into()
                } else if !details["limit_source"].is_null() {
                    "OpenRouter says a spending limit is reached.".into()
                } else {
                    format!(
                        "OpenRouter did not allow the question. Check the key, and that its rules and your region allow {}.",
                        self.model
                    )
                }
            }
            (401 | 403, _) => format!("{name} refused the key."),
            (402, _) => format!("{name} says there is no credit left."),
            (404, Provider::OpenRouter) => format!(
                "OpenRouter has nobody to run {} that reads pictures, keeps to an answer format and does not store what it is sent.",
                self.model
            ),
            (404, _) => format!("{name} does not have the model {}.", self.model),
            (429, _) => format!("{name} says its limit is reached."),
            (400 | 422, _) => format!(
                "{name} did not accept the request. Check that {} reads pictures.",
                self.model
            ),
            _ => format!("{name} answered with HTTP {status}."),
        }
    }

    async fn claude(
        &self,
        program: &Path,
        folder: &Path,
        question: &Question,
        hear: Option<Hear<'_>>,
        used: &mut Tokens,
    ) -> Result<String, String> {
        private_dir(folder).map_err(|err| format!("Claude Code could not start: {err}"))?;
        let mut content = vec![json!({ "type": "text", "text": question.text })];
        for picture in &question.pictures {
            content.push(json!({ "type": "text", "text": picture.label }));
            content.push(json!({
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": "image/jpeg",
                    "data": STANDARD.encode(&picture.jpeg),
                },
            }));
        }
        let mut input =
            json!({ "type": "user", "message": { "role": "user", "content": content } })
                .to_string();
        input.push('\n');

        let mut command = Command::new(program);
        command
            .args(["-p", "--input-format", "stream-json"])
            .args(["--output-format", "stream-json", "--verbose"])
            .args(["--tools", "", "--safe-mode", "--strict-mcp-config"])
            .arg("--no-session-persistence")
            .args(["--model", &self.model])
            .args(["--system-prompt", &question.rules])
            .args(["--json-schema", &question.schema.to_string()])
            .env_clear()
            .envs(
                [
                    "HOME",
                    "USER",
                    "LANG",
                    "CLAUDE_CONFIG_DIR",
                    "HTTPS_PROXY",
                    "https_proxy",
                    "NO_PROXY",
                    "no_proxy",
                ]
                .iter()
                .filter_map(|name| Some((*name, env::var_os(name)?))),
            )
            .env("PATH", search_path(program))
            .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
            .env("DISABLE_PROMPT_CACHING", "1")
            .current_dir(folder)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        if let Some(effort) = question.effort {
            command.args(["--effort", effort]);
        }
        if hear.is_some() {
            command.arg("--include-partial-messages");
        }
        if !self.key.is_empty() {
            command.env("CLAUDE_CODE_OAUTH_TOKEN", &self.key);
        }
        unsafe { command.pre_exec(killed_first) };
        let mut child = command
            .spawn()
            .map_err(|err| format!("Claude Code could not start: {err}"))?;
        *used = Tokens::unknown();
        let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
            return Err("Claude Code could not start.".into());
        };
        let mut stdout = BufReader::new(stdout.take(MAX_STREAM as u64));
        let output = async {
            let (mut line, mut last) = (Vec::new(), Vec::new());
            let mut written = String::new();
            while stdout.read_until(b'\n', &mut line).await? > 0 {
                if let Ok(said) = serde_json::from_slice::<Value>(&line) {
                    if said["type"] == "result" {
                        last.clone_from(&line);
                        if let Some(tokens) = spent::claude(&said) {
                            *used = tokens;
                        } else if said["subtype"] == "success"
                            && said["is_error"] == true
                            && *used == Tokens::unknown()
                        {
                            *used = Tokens::default();
                        }
                    }
                    if let Some(hear) = hear
                        && follow_claude(&said, &mut written)
                    {
                        hear(&written);
                    }
                }
                line.clear();
            }
            io::Result::Ok(last)
        };
        let write = async {
            let _ = stdin.write_all(input.as_bytes()).await;
            drop(stdin);
        };
        let (_, output) = tokio::join!(write, output);
        let output = output.map_err(|err| format!("Claude Code’s answer was lost: {err}"))?;
        let answer = read_claude(&output);
        if answer.is_err() && child.wait().await.is_ok_and(killed) {
            return Err("Claude Code was stopped, probably because it ran out of memory.".into());
        }
        answer
    }
}

async fn why(refused: &mut reqwest::Response) -> String {
    let mut said = Vec::new();
    let _ = tokio::time::timeout(SAYING_WHY, async {
        while said.len() < MAX_REPLY
            && let Ok(Some(part)) = refused.chunk().await
        {
            said.extend_from_slice(&part);
        }
    })
    .await;
    String::from_utf8_lossy(&said).into_owned()
}

fn uncounted() -> MutexGuard<'static, BTreeSet<String>> {
    static ADDRESSES: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());
    ADDRESSES.lock().unwrap_or_else(PoisonError::into_inner)
}

#[derive(Debug, PartialEq)]
enum Lost {
    Nothing,
    CutOff,
    Refused,
    Failed(Value),
}

#[derive(Default)]
struct Reply {
    rest: Vec<u8>,
    plain: Vec<u8>,
    text: String,
    usage: Value,
    finish: String,
    refused: bool,
    error: Value,
}

impl Reply {
    fn take(&mut self, bytes: &[u8]) -> bool {
        let before = self.text.len();
        self.rest.extend_from_slice(bytes);
        while let Some(end) = self.rest.iter().position(|byte| *byte == b'\n') {
            let line: Vec<u8> = self.rest.drain(..=end).collect();
            self.line(&line);
        }
        self.text.len() > before
    }

    fn line(&mut self, line: &[u8]) {
        let Some(data) = line.strip_prefix(b"data:") else {
            if !line.starts_with(b":") {
                self.plain.extend_from_slice(line);
            }
            return;
        };
        if let Ok(event) = serde_json::from_slice::<Value>(data) {
            self.read(&event, "delta");
        }
    }

    fn read(&mut self, event: &Value, part: &str) {
        if event["usage"].is_object() {
            self.usage.clone_from(&event["usage"]);
        }
        let choice = &event["choices"][0];
        for error in [&event["error"], &choice["error"]] {
            if !error.is_null() {
                self.error.clone_from(error);
            }
        }
        if let Some(finish) = choice["finish_reason"].as_str() {
            self.finish = finish.into();
        }
        let said = &choice[part];
        self.refused |= said["refusal"].as_str().is_some_and(|why| !why.is_empty());
        self.text
            .push_str(said["content"].as_str().unwrap_or_default());
    }

    fn size(&self) -> usize {
        self.rest.len() + self.plain.len() + self.text.len()
    }

    fn answer(mut self) -> (Result<String, Lost>, Value) {
        let rest = std::mem::take(&mut self.rest);
        self.line(&rest);
        if self.text.is_empty()
            && let Ok(reply) = serde_json::from_slice::<Value>(&self.plain)
        {
            self.read(&reply, "message");
        }
        let whole = serde_json::from_str::<Value>(&self.text).is_ok_and(|text| text.is_object());
        let answer = if !self.error.is_null() {
            Err(Lost::Failed(self.error))
        } else if self.refused || (self.finish == "content_filter" && !whole) {
            Err(Lost::Refused)
        } else if self.finish == "length" && !whole {
            Err(Lost::CutOff)
        } else if self.text.is_empty() {
            Err(Lost::Nothing)
        } else {
            Ok(self.text)
        };
        (answer, self.usage)
    }
}

fn follow_claude(said: &Value, written: &mut String) -> bool {
    let event = &said["event"];
    if event["content_block"]["type"] == "tool_use" {
        written.clear();
    }
    let more = event["delta"]["partial_json"].as_str().unwrap_or_default();
    written.push_str(more);
    !more.is_empty()
}

pub fn valid_model(model: &str) -> Result<(), String> {
    if model.len() > 200 || model.starts_with('-') || !is_graphic(model) {
        return Err("That model name is not valid.".into());
    }
    Ok(())
}

fn is_graphic(text: &str) -> bool {
    text.bytes().all(|byte| byte.is_ascii_graphic())
}

fn killed_first() -> io::Result<()> {
    let _ = std::fs::write("/proc/self/oom_score_adj", "1000");
    Ok(())
}

fn killed(status: ExitStatus) -> bool {
    status.signal().is_some() || status.code() == Some(128 + 9)
}

fn read_claude(output: &[u8]) -> Result<String, String> {
    let result = output
        .split(|byte| *byte == b'\n')
        .rev()
        .filter_map(|line| serde_json::from_slice::<Value>(line).ok())
        .find(|line| line["type"] == "result")
        .ok_or(
            "Claude Code stopped without an answer. Update it, and check that it is signed in.",
        )?;
    let text = result["result"].as_str().unwrap_or_default();
    if result["is_error"] != false || result["subtype"] != "success" {
        let reason: String = text
            .chars()
            .map(|c| if c.is_control() { ' ' } else { c })
            .take(200)
            .collect();
        return Err(if reason.is_empty() {
            "Claude Code did not finish its answer.".into()
        } else {
            format!("Claude Code did not answer: {reason}")
        });
    }
    Ok(match &result["structured_output"] {
        Value::Null => text.to_string(),
        answer => answer.to_string(),
    })
}

fn folders() -> Vec<PathBuf> {
    let mut folders: Vec<PathBuf> = env::var_os("PATH")
        .map(|path| env::split_paths(&path).collect())
        .unwrap_or_default();
    if let Some(home) = env::var_os("HOME").map(PathBuf::from) {
        folders.extend(
            [".local/bin", ".claude/local", ".npm-global/bin", ".bun/bin"]
                .map(|folder| home.join(folder)),
        );
    }
    folders.extend(["/usr/local/bin", "/usr/bin", "/bin"].map(PathBuf::from));
    folders
}

fn find_claude() -> Option<PathBuf> {
    folders()
        .into_iter()
        .map(|folder| folder.join("claude"))
        .find(|path| path.is_absolute() && path.is_file())
}

fn search_path(program: &Path) -> std::ffi::OsString {
    let beside = program.parent().map(Path::to_path_buf);
    env::join_paths(beside.into_iter().chain(folders())).unwrap_or_else(|_| "/usr/bin:/bin".into())
}

pub fn on_this_computer(url: &str) -> bool {
    let Some(host) = normalise_frigate_url(url)
        .ok()
        .and_then(|url| url::Url::parse(&url).ok())
        .and_then(|url| Some(url.host_str()?.trim_matches(['[', ']']).to_string()))
    else {
        return false;
    };
    (host.as_str(), 0)
        .to_socket_addrs()
        .is_ok_and(|mut found| found.any(|address| UdpSocket::bind(address).is_ok()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::{
        config::Files,
        report::tests::incident,
        spent::Purpose,
        store::{Store, TestDir},
        testing::{answer_once, server},
    };

    fn ai(provider: Provider, url: &str) -> Ai {
        Ai {
            provider,
            model: "eyes-1".into(),
            url: url.into(),
            key: "secret".into(),
        }
    }

    fn question() -> Question {
        Question {
            rules: "Ruru's rules".into(),
            text: "The owner's words".into(),
            pictures: vec![Picture {
                label: "Picture 1".into(),
                jpeg: vec![0xff, 0xd8, 0xff],
            }],
            schema: json!({ "type": "object" }),
            effort: Some("low"),
            bill: None,
        }
    }

    #[test]
    fn chat_completions_get_the_schema_and_the_pictures() {
        tauri::async_runtime::block_on(async {
            let reply = json!({ "choices": [{ "message": { "content": "{\"a\":1}" } }] });
            let (url, mut seen) = server(move |_| reply.to_string().into_bytes()).await;
            let ai = ai(Provider::Ollama, &url);
            let answer = ai.ask(&question(), Path::new("/")).await.unwrap();
            assert_eq!(answer, "{\"a\":1}");
            let seen = seen.recv().await.unwrap();
            assert!(seen.starts_with("POST /v1/chat/completions HTTP/1.1"));
            let body: Value = serde_json::from_str(seen.split("\r\n\r\n").nth(1).unwrap()).unwrap();
            assert_eq!(body["model"], "eyes-1");
            assert_eq!(body["messages"][0]["content"], "Ruru's rules");
            let content = &body["messages"][1]["content"];
            assert_eq!(content[0]["text"], "The owner's words");
            assert_eq!(content[1]["text"], "Picture 1");
            assert_eq!(
                content[2]["image_url"]["url"],
                "data:image/jpeg;base64,/9j/"
            );
            assert_eq!(
                body["response_format"]["json_schema"]["schema"]["type"],
                "object"
            );
            assert!(body.get("tools").is_none());
        });
    }

    #[test]
    fn openrouter_and_openai_are_asked_not_to_keep_pictures() {
        let body = ai(Provider::OpenRouter, "").body(&question(), false, false, MAX_TOKENS);
        assert_eq!(body["provider"]["data_collection"], "deny");
        let body = ai(Provider::OpenAi, "").body(&question(), false, false, MAX_TOKENS);
        assert_eq!(body["store"], false);
        assert!(body.get("max_tokens").is_none());
    }

    #[test]
    fn refusals_silence_and_empty_answers_are_errors() {
        tauri::async_runtime::block_on(async {
            for (status, body, error) in [
                ("401 Unauthorized", &b""[..], "refused Ruru with HTTP 401"),
                ("404 Not Found", b"", "does not have the model eyes-1"),
                ("307 Temporary Redirect", b"", "HTTP 307"),
                ("200 OK", b"{}", "gave no answer"),
            ] {
                let (url, _seen) = answer_once(status, body).await;
                let result = ai(Provider::Ollama, &url)
                    .ask(&question(), Path::new("/"))
                    .await;
                assert!(result.unwrap_err().contains(error), "{status}");
            }
            let silent = tokio::net::TcpListener::bind(("127.0.0.1", 0))
                .await
                .unwrap();
            let url = format!("http://{}", silent.local_addr().unwrap());
            let error = ai(Provider::Ollama, &url)
                .ask_within(Duration::from_secs(1), &question(), Path::new("/"), None)
                .await
                .unwrap_err();
            assert_eq!(error, "Ollama did not answer within 1 seconds.");
        });
    }

    async fn listen(ai: &Ai) -> (Result<String, String>, Vec<String>) {
        let heard = std::sync::Mutex::new(Vec::new());
        let hear = |text: &str| heard.lock().unwrap().push(text.to_string());
        let answer = ai
            .ask_within(TIMEOUT, &question(), Path::new("/"), Some(&hear))
            .await;
        (answer, heard.into_inner().unwrap())
    }

    #[test]
    fn an_answer_is_heard_while_it_is_written() {
        tauri::async_runtime::block_on(async {
            let events = b": waiting\r\n\r\ndata: {\"choices\":[{\"delta\":{\"role\":\"assistant\",\"content\":\"\"}}]}\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"{\\\"a\\\":\"}}]}\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"1}\"}}]}\n\ndata: {\"choices\":[],\"usage\":{}}\n\ndata: [DONE]\n\n";
            let (url, mut seen) = server(move |_| events.to_vec()).await;
            let (answer, heard) = listen(&ai(Provider::Ollama, &url)).await;
            assert_eq!(answer.unwrap(), "{\"a\":1}");
            assert_eq!(heard.last().unwrap(), "{\"a\":1}");
            assert!(seen.recv().await.unwrap().contains("\"stream\":true"));

            let (url, _seen) = answer_once(
                "200 OK",
                b"{\"choices\":[{\"message\":{\"content\":\"yes\"}}]}",
            )
            .await;
            let (answer, heard) = listen(&ai(Provider::Ollama, &url)).await;
            assert_eq!((answer.unwrap().as_str(), heard.len()), ("yes", 0));

            let (url, _seen) = answer_once(
                "200 OK",
                b"data: {\"choices\":[{\"delta\":{\"content\":\"{\"}}]}\n\ndata: {\"error\":{\"code\":502},\"choices\":[{\"delta\":{\"content\":\"\"}}]}\n\n",
            )
            .await;
            let (answer, _) = listen(&ai(Provider::Ollama, &url)).await;
            assert!(answer.unwrap_err().contains("HTTP 502"));
        });
    }

    async fn told(provider: Provider, url: &str, hear: Option<Hear<'_>>) -> Result<String, String> {
        let (mut used, mut first) = (Tokens::default(), None);
        ai(provider, "")
            .chat(url, &question(), hear, &mut used, &mut first)
            .await
            .map_err(|why| first.unwrap_or(why))
    }

    #[test]
    fn why_there_is_no_answer_is_told() {
        tauri::async_runtime::block_on(async {
            let length = "cut off at its length limit";
            for (provider, said, wanted) in [
                (
                    Provider::OpenAi,
                    json!({ "finish_reason": "length", "PART": { "content": "" } }),
                    length,
                ),
                (
                    Provider::Ollama,
                    json!({ "finish_reason": "length", "PART": { "content": "{\"a\":" } }),
                    "Raise Ollama’s context length",
                ),
                (
                    Provider::OpenAi,
                    json!({ "finish_reason": "stop", "PART": { "content": null, "refusal": "I can't." } }),
                    "OpenAI refused to answer.",
                ),
                (
                    Provider::OpenRouter,
                    json!({ "finish_reason": "content_filter", "PART": { "content": "" } }),
                    "OpenRouter refused to answer.",
                ),
                (
                    Provider::OpenRouter,
                    json!({ "finish_reason": "error", "error": { "code": 429 }, "PART": { "content": "{" } }),
                    "its limit is reached",
                ),
                (
                    Provider::OpenRouter,
                    json!({ "finish_reason": "error", "error": { "code": "odd" }, "PART": {} }),
                    "OpenRouter stopped with an error.",
                ),
            ] {
                for part in ["message", "delta"] {
                    let choice = said.to_string().replace("PART", part);
                    let reply = format!("{{\"choices\":[{choice}]}}");
                    let streamed = part == "delta";
                    let reply = if streamed {
                        format!("data: {reply}\n\ndata: {{\"choices\":[]}}\n\ndata: [DONE]\n\n")
                    } else {
                        reply
                    };
                    let (url, _seen) = server(move |_| reply.clone().into_bytes()).await;
                    let hear = |_: &str| {};
                    let hear = streamed.then_some(&hear as Hear<'_>);
                    let why = told(provider, &url, hear).await.unwrap_err();
                    assert!(why.contains(wanted), "{why}, not {wanted}");
                }
            }
            let whole =
                r#"{"choices":[{"finish_reason":"length","message":{"content":"{\"a\":1}"}}]}"#;
            let (url, _seen) = server(move |_| whole.into()).await;
            let answer = told(Provider::OpenAi, &url, None).await;
            assert_eq!(answer.unwrap(), "{\"a\":1}", "whole after all");
        });
    }

    #[test]
    fn openrouter_s_403_is_not_always_the_key() {
        tauri::async_runtime::block_on(async {
            for (body, wanted) in [
                (
                    r#"{"error":{"code":403,"metadata":{"reasons":["x"]}}}"#,
                    "moderation",
                ),
                (
                    r#"{"error":{"code":403,"metadata":{"limit_source":"key"}}}"#,
                    "spending limit",
                ),
                (
                    r#"{"error":{"code":403,"message":"not in your region"}}"#,
                    "your region",
                ),
            ] {
                let (url, _asked) = stand(false, move |_| ("403 Forbidden", body.into())).await;
                let why = told(Provider::OpenRouter, &url, None).await.unwrap_err();
                assert!(why.contains(wanted), "{why}");
            }
        });
    }

    #[test]
    fn there_is_room_to_think_and_less_is_asked_for_only_when_that_is_refused() {
        tauri::async_runtime::block_on(async {
            for (provider, field, head, body) in [
                (
                    Provider::OpenAi,
                    "max_completion_tokens",
                    "400 Bad Request",
                    "max_tokens is too large",
                ),
                (
                    Provider::OpenRouter,
                    "max_tokens",
                    "402 Payment Required",
                    "or fewer max_tokens",
                ),
                (Provider::OpenRouter, "max_tokens", "404 Not Found", ""),
                (
                    Provider::Ollama,
                    "max_tokens",
                    "400 Bad Request",
                    "max_tokens is too large",
                ),
            ] {
                let (url, mut asked) = stand(false, move |sent| {
                    if sent[field].as_u64() > Some(4096) {
                        (head, body.into())
                    } else {
                        (
                            "200 OK",
                            r#"{"choices":[{"message":{"content":"yes"}}]}"#.into(),
                        )
                    }
                })
                .await;
                assert_eq!(told(provider, &url, None).await.unwrap(), "yes");
                let first = asked.recv().await.unwrap();
                assert_eq!(first[field], 16_384);
                assert!(
                    first.get("reasoning_effort").is_none() && first.get("reasoning").is_none()
                );
                assert_eq!(asked.recv().await.unwrap()[field], 4096);
            }
            let (url, mut asked) = stand(false, |_| ("404 Not Found", String::new())).await;
            let why = told(Provider::OpenRouter, &url, None).await.unwrap_err();
            assert!(why.contains("nobody to run"));
            asked.recv().await.unwrap();
            asked.recv().await.unwrap();
            assert!(asked.try_recv().is_err(), "twice at most");
        });
    }

    fn billed(files: &Files) -> Question {
        let store = Store::open(files.incidents()).unwrap();
        store.save(&incident()).unwrap();
        Question {
            bill: Some(Bill::to(files, "1000-ab", Purpose::Look)),
            ..question()
        }
    }

    #[test]
    fn each_ai_s_tokens_and_cost_are_read_from_its_own_reply() {
        let openrouter = r#"{"choices":[{"message":{"content":"yes"}}],"usage":{"prompt_tokens":194,"prompt_tokens_details":{"cached_tokens":100,"cache_write_tokens":50},"completion_tokens":6,"completion_tokens_details":{"reasoning_tokens":2},"total_tokens":200,"cost":0.95,"is_byok":false,"cost_details":{"upstream_inference_cost":null}}}"#;
        let openrouter_stream = "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"yes\"},\"finish_reason\":\"stop\"}]}\n\ndata: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"\",\"role\":\"assistant\"},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":190,\"completion_tokens\":10,\"total_tokens\":200,\"cost\":0.95}}\n\ndata: [DONE]\n\n";
        let openai_stream = "data: {\"choices\":[{\"delta\":{\"content\":\"yes\"}}],\"usage\":null}\n\ndata: {\"choices\":[],\"usage\":{\"prompt_tokens\":190,\"completion_tokens\":10,\"total_tokens\":200,\"prompt_tokens_details\":{\"cached_tokens\":128,\"audio_tokens\":0},\"completion_tokens_details\":{\"reasoning_tokens\":5}}}\n\ndata: [DONE]\n\n";
        let ollama = r#"{"choices":[{"message":{"content":"yes"}}],"usage":{"prompt_tokens":190,"completion_tokens":10,"total_tokens":200}}"#;
        let dir = TestDir::new();
        let billed = billed(&Files::at(&dir.0));
        tauri::async_runtime::block_on(async {
            for (provider, reply, streamed, cost) in [
                (Provider::OpenRouter, openrouter, false, Some(0.95)),
                (Provider::OpenRouter, openrouter_stream, true, Some(0.95)),
                (Provider::OpenAi, openai_stream, true, None),
                (Provider::Ollama, openai_stream, true, None),
                (Provider::Ollama, ollama, false, None),
            ] {
                for (question, counted) in [(&billed, true), (&question(), false)] {
                    let (url, mut asked) = server(move |_| reply.as_bytes().to_vec()).await;
                    let hear = |_: &str| {};
                    let hear = streamed.then_some(&hear as Hear<'_>);
                    let mut used = Tokens::unknown();
                    let answer = ai(provider, "")
                        .chat(&url, question, hear, &mut used, &mut None)
                        .await;
                    assert_eq!(answer.unwrap(), "yes");
                    assert_eq!((used.all(), used.cost), (200, cost), "{reply}");
                    assert!(!used.partial, "{reply}");
                    let asked = asked.recv().await.unwrap();
                    assert_eq!(
                        asked.contains("\"stream_options\":{\"include_usage\":true}"),
                        counted && streamed && provider != Provider::OpenRouter
                    );
                }
            }
        });
    }

    #[test]
    fn counting_leaves_the_question_as_it_was() {
        for provider in [Provider::Ollama, Provider::OpenRouter, Provider::OpenAi] {
            let ai = ai(provider, "");
            let mut plain = ai.body(&question(), true, false, MAX_TOKENS);
            let counted = ai.body(&question(), true, true, MAX_TOKENS);
            plain["stream_options"] = json!({ "include_usage": true });
            assert_eq!(counted, plain);
        }
    }

    #[test]
    fn an_answer_that_is_no_object_is_an_error_and_never_a_crash() {
        let odd = [
            "[]",
            "[1]",
            "\"yes\"",
            "3",
            "true",
            "null",
            "{}",
            "{\"choices\":3,\"usage\":[]}",
            "{\"choices\":[\"x\"],\"usage\":\"x\"}",
            "{\"choices\":[{\"message\":[]}],\"usage\":{\"prompt_tokens\":\"x\"}}",
        ];
        tauri::async_runtime::block_on(async {
            for provider in [Provider::Ollama, Provider::OpenRouter, Provider::OpenAi] {
                for body in odd {
                    let event = format!("data: {body}\n\ndata: [DONE]\n\n");
                    for (reply, streamed) in [
                        (body.to_string(), false),
                        (body.to_string(), true),
                        (event.clone(), true),
                        (event, false),
                    ] {
                        let sent = reply.clone();
                        let (url, _seen) = server(move |_| sent.clone().into_bytes()).await;
                        let hear = |_: &str| {};
                        let hear = streamed.then_some(&hear as Hear<'_>);
                        let mut used = Tokens::default();
                        let answer = ai(provider, "")
                            .chat(&url, &question(), hear, &mut used, &mut None)
                            .await;
                        assert!(answer.unwrap_err().ends_with("gave no answer."), "{reply}");
                        assert_eq!(used, Tokens::unknown(), "{reply}");
                    }
                }
            }
        });

        let dir = TestDir::new();
        let program = dir.0.join("claude");
        let hear = |_: &str| {};
        for body in odd {
            let result = format!(
                r#"{{"type":"result","subtype":"success","is_error":false,"structured_output":{body},"modelUsage":{body}}}"#
            );
            let event = format!(r#"{{"type":"stream_event","event":{body}}}"#);
            for hear in [None, Some(&hear as Hear<'_>)] {
                let ask = |lines: &str| {
                    let script = format!("#!/bin/sh\ncat > /dev/null\ncat <<'END'\n{lines}\nEND\n");
                    write_program(&program, &script);
                    let mut used = Tokens::default();
                    let answer =
                        tauri::async_runtime::block_on(ai(Provider::ClaudeCode, "").claude(
                            &program,
                            &dir.0.join("empty"),
                            &question(),
                            hear,
                            &mut used,
                        ));
                    (answer, used)
                };
                let (answer, used) = ask(&format!("{body}\n{event}"));
                assert!(answer.is_err(), "{body}");
                assert_eq!(used, Tokens::unknown(), "{body}");
                assert!(ask(&format!("{body}\n{event}\n{result}")).0.is_ok());
            }
        }
    }

    async fn stand(
        stay: bool,
        respond: impl Fn(&Value) -> (&'static str, String) + Send + 'static,
    ) -> (String, tokio::sync::mpsc::UnboundedReceiver<Value>) {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let (seen, asked) = tokio::sync::mpsc::unbounded_channel();
        tokio::spawn(async move {
            let mut open = Vec::new();
            while let Ok((mut stream, _)) = listener.accept().await {
                let mut request = Vec::new();
                let body: Value = loop {
                    let mut part = [0; 4096];
                    let read = stream.read(&mut part).await.unwrap();
                    assert!(read > 0);
                    request.extend_from_slice(&part[..read]);
                    let text = String::from_utf8_lossy(&request);
                    let body = text.split_once("\r\n\r\n").map(|(_, body)| body);
                    if let Some(Ok(body)) = body.map(serde_json::from_str) {
                        break body;
                    }
                };
                let (head, answer) = respond(&body);
                let missing = if head.ends_with("Cut") { 99 } else { 0 };
                let length = answer.len() + missing;
                let reply = format!(
                    "HTTP/1.1 {head}\r\nConnection: close\r\nContent-Length: {length}\r\n\r\n{answer}"
                );
                stream.write_all(reply.as_bytes()).await.unwrap();
                let _ = seen.send(body);
                open.extend(stay.then_some(stream));
            }
        });
        (url, asked)
    }

    const COUNTED: &str = "data: {\"choices\":[{\"delta\":{\"content\":\"yes\"}}]}\n\ndata: {\"choices\":[],\"usage\":{\"prompt_tokens\":190,\"completion_tokens\":10}}\n\n";

    #[test]
    fn an_address_that_refuses_to_count_is_asked_again_at_once_without_it() {
        tauri::async_runtime::block_on(async {
            let dir = TestDir::new();
            let billed = billed(&Files::at(&dir.0));
            let hear = |_: &str| {};
            for refusal in ["400 Bad Request", "422 Unprocessable Content"] {
                let (url, mut asked) = stand(false, move |body| {
                    if body.get("stream_options").is_some() {
                        (
                            refusal,
                            r#"{"error":"unknown field \"stream_options\""}"#.into(),
                        )
                    } else {
                        ("200 OK", COUNTED.into())
                    }
                })
                .await;
                let ai = ai(Provider::Ollama, &url);
                for _ in 0..2 {
                    let answer = ai
                        .ask_within(TIMEOUT, &billed, Path::new("/"), Some(&hear))
                        .await;
                    assert_eq!(answer.unwrap(), "yes", "{refusal}");
                }
                let mut first = asked.recv().await.unwrap();
                let again = asked.recv().await.unwrap();
                assert!(
                    first
                        .as_object_mut()
                        .unwrap()
                        .remove("stream_options")
                        .is_some()
                );
                assert_eq!(first, again);
                assert_eq!(asked.recv().await.unwrap(), again, "remembered");
                assert!(asked.try_recv().is_err());
            }

            let (url, mut asked) =
                stand(false, |_| ("400 Bad Request", "context length".into())).await;
            let answer = ai(Provider::Ollama, &url)
                .ask_within(TIMEOUT, &billed, Path::new("/"), Some(&hear))
                .await;
            assert!(answer.unwrap_err().contains("reads pictures"));
            asked.recv().await.unwrap();
            assert!(asked.try_recv().is_err(), "asked once");
        });
    }

    #[test]
    fn a_second_try_that_fails_leaves_the_first_refusal() {
        tauri::async_runtime::block_on(async {
            let dir = TestDir::new();
            let billed = billed(&Files::at(&dir.0));
            let hear = |_: &str| {};
            for (head, limit) in [
                ("503 Service Unavailable", TIMEOUT),
                ("100 Continue", Duration::from_millis(500)),
            ] {
                let (url, mut asked) = stand(true, move |body| {
                    if body.get("stream_options").is_some() {
                        ("400 Bad Request", "stream_options".into())
                    } else {
                        (head, String::new())
                    }
                })
                .await;
                let answer = ai(Provider::Ollama, &url)
                    .ask_within(limit, &billed, Path::new("/"), Some(&hear))
                    .await;
                assert!(answer.unwrap_err().contains("reads pictures"), "{head}");
                assert!(asked.recv().await.is_some() && asked.recv().await.is_some());
            }
        });
    }

    #[test]
    fn a_question_dropped_after_its_usage_arrived_keeps_it() {
        tauri::async_runtime::block_on(async {
            let dir = TestDir::new();
            let files = Files::at(&dir.0);
            let billed = billed(&files);
            let (url, _asked) = stand(true, |_| ("200 Cut", COUNTED.into())).await;
            let ai = ai(Provider::Ollama, &url);
            let (heard, hearing) = std::sync::mpsc::channel();
            let hear = move |_: &str| heard.send(()).unwrap();
            let asking = ai.ask_within(TIMEOUT, &billed, Path::new("/"), Some(&hear));
            tokio::select! {
                biased;
                () = async { while hearing.try_recv().is_err() { tokio::task::yield_now().await } } => {}
                _ = asking => panic!("it must still be going on"),
            }
            let cost = spent::cost(&files, "1000-ab").unwrap();
            assert_eq!((cost.tokens, cost.questions, cost.at_least), (200, 1, true));
        });
    }

    #[test]
    fn what_was_used_is_kept_when_the_rest_never_comes() {
        tauri::async_runtime::block_on(async {
            let dir = TestDir::new();
            let files = Files::at(&dir.0);
            let billed = billed(&files);
            let hear = |_: &str| {};
            let (url, _asked) = stand(false, |_| ("200 Cut", COUNTED.into())).await;
            let answer = ai(Provider::Ollama, &url)
                .ask_within(TIMEOUT, &billed, Path::new("/"), Some(&hear))
                .await;
            assert!(answer.unwrap_err().starts_with("Could not reach Ollama"));
            let cost = spent::cost(&files, "1000-ab").unwrap();
            assert_eq!((cost.tokens, cost.at_least), (200, true));
        });
    }

    #[test]
    fn a_question_that_reached_nobody_costs_nothing_and_one_cut_off_is_at_least() {
        tauri::async_runtime::block_on(async {
            let dir = TestDir::new();
            let files = Files::at(&dir.0);
            let question = billed(&files);
            let ask = |url: String| {
                let question = &question;
                async move {
                    let ai = ai(Provider::Ollama, &url);
                    let limit = Duration::from_millis(500);
                    ai.ask_within(limit, question, Path::new("/"), None).await
                }
            };
            let closed = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
            let nobody = format!("http://{}", closed.local_addr().unwrap());
            drop(closed);
            assert!(ask(nobody).await.is_err());
            let (refused, _seen) = answer_once("429 Too Many Requests", b"").await;
            assert!(ask(refused).await.is_err());
            let cost = spent::cost(&files, "1000-ab").unwrap();
            assert_eq!((cost.questions, cost.tokens, cost.at_least), (2, 0, false));

            let silent = tokio::net::TcpListener::bind(("127.0.0.1", 0))
                .await
                .unwrap();
            let url = format!("http://{}", silent.local_addr().unwrap());
            assert!(ask(url).await.unwrap_err().contains("did not answer"));
            let cost = spent::cost(&files, "1000-ab").unwrap();
            assert_eq!((cost.questions, cost.at_least), (3, true));
        });
    }

    #[test]
    fn claude_code_s_own_totals_are_read_even_when_it_fails() {
        let dir = TestDir::new();
        let program = dir.0.join("claude");
        let used = r#""total_cost_usd":0.0305,"usage":{"input_tokens":3,"output_tokens":9},"modelUsage":{"eyes-1":{"inputTokens":20000,"outputTokens":900,"cacheReadInputTokens":50,"cacheCreationInputTokens":50,"webSearchRequests":0,"costUSD":0.0305,"costBasis":"list"}}"#;
        let empty = r#""total_cost_usd":0,"modelUsage":{}"#;
        for (result, tokens) in [
            (
                format!(r#""subtype":"success","is_error":false,"result":"yes",{used}"#),
                Some((21_000, Some(0.0305))),
            ),
            (
                format!(
                    r#""subtype":"error_max_structured_output_retries","is_error":true,{used}"#
                ),
                Some((21_000, Some(0.0305))),
            ),
            (
                format!(
                    r#""subtype":"success","is_error":true,"result":"Please run /login",{empty}"#
                ),
                Some((0, None)),
            ),
            (
                format!(r#""subtype":"error_during_execution","is_error":true,{empty}"#),
                None,
            ),
            (
                r#""subtype":"success","is_error":false,"result":"yes""#.into(),
                None,
            ),
        ] {
            write_program(
                &program,
                &format!("#!/bin/sh\ncat > /dev/null\necho '{{\"type\":\"result\",{result}}}'\n"),
            );
            let mut used = Tokens::default();
            let _ = tauri::async_runtime::block_on(ai(Provider::ClaudeCode, "").claude(
                &program,
                &dir.0.join("empty"),
                &question(),
                None,
                &mut used,
            ));
            let read = (!used.partial).then(|| (used.all(), used.cost));
            assert_eq!(read, tokens, "{result}");
        }
    }

    #[test]
    fn a_reply_may_be_cut_anywhere_on_its_way() {
        let events = "data: {\"choices\":[{\"delta\":{\"content\":\"Zoë \"}}]}\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"waits.\"}}]}";
        for size in 1..events.len() {
            let mut reply = Reply::default();
            for part in events.as_bytes().chunks(size) {
                reply.take(part);
            }
            assert_eq!(reply.answer().0.unwrap(), "Zoë waits.", "{size}");
        }
    }

    fn write_program(path: &Path, script: &str) {
        let status = std::process::Command::new("/bin/sh")
            .args(["-c", "printf %s \"$2\" > \"$1\" && chmod 700 \"$1\"", "sh"])
            .arg(path)
            .arg(script)
            .status()
            .unwrap();
        assert!(status.success());
    }

    #[test]
    fn claude_code_gets_no_tools_and_the_question_over_standard_input() {
        let dir = TestDir::new();
        let program = dir.0.join("claude");
        write_program(
            &program,
            r#"#!/bin/sh
printf '%s\n' "$@" > args
echo "$CLAUDE_CODE_OAUTH_TOKEN" > token
cat > input
echo '{"type":"system"}'
echo '{"type":"result","subtype":"success","is_error":false,"result":"","structured_output":{"a":1}}'
"#,
        );
        let folder = dir.0.join("empty");
        let answer = tauri::async_runtime::block_on(ai(Provider::ClaudeCode, "").claude(
            &program,
            &folder,
            &question(),
            None,
            &mut Tokens::default(),
        ));
        assert_eq!(answer.unwrap(), "{\"a\":1}");
        let read = |name: &str| std::fs::read_to_string(folder.join(name)).unwrap();
        assert!(read("args").contains("--tools\n\n--safe-mode\n--strict-mcp-config\n"));
        assert!(!read("args").contains("owner's words") && !read("args").contains("secret"));
        assert_eq!(read("token"), "secret\n");
        let input: Value = serde_json::from_str(&read("input")).unwrap();
        assert_eq!(input["message"]["content"][2]["source"]["data"], "/9j/");
    }

    #[test]
    fn claude_code_is_heard_from_its_last_answer_only() {
        let dir = TestDir::new();
        let program = dir.0.join("claude");
        write_program(
            &program,
            r#"#!/bin/sh
cat > /dev/null
case "$*" in *--include-partial-messages*) ;; *) exit 1 ;; esac
say() { echo '{"type":"stream_event","event":'"$1"'}'; }
say '{"type":"content_block_start","content_block":{"type":"text"}}'
say '{"type":"content_block_delta","delta":{"type":"text_delta","text":"Let me see."}}'
say '{"type":"content_block_start","content_block":{"type":"tool_use","name":"StructuredOutput"}}'
say '{"type":"content_block_delta","delta":{"type":"input_json_delta","partial_json":"{\"b\""}}'
say '{"type":"content_block_start","content_block":{"type":"tool_use","name":"StructuredOutput"}}'
say '{"type":"content_block_delta","delta":{"type":"input_json_delta","partial_json":"{\"a\""}}'
say '{"type":"content_block_delta","delta":{"type":"input_json_delta","partial_json":":1}"}}'
echo '{"type":"result","subtype":"success","is_error":false,"result":"","structured_output":{"a":1}}'
"#,
        );
        let heard = std::sync::Mutex::new(Vec::new());
        let hear = |text: &str| heard.lock().unwrap().push(text.to_string());
        let answer = tauri::async_runtime::block_on(ai(Provider::ClaudeCode, "").claude(
            &program,
            &dir.0.join("empty"),
            &question(),
            Some(&hear),
            &mut Tokens::default(),
        ));
        assert_eq!(answer.unwrap(), "{\"a\":1}");
        assert_eq!(
            heard.into_inner().unwrap(),
            ["{\"b\"", "{\"a\"", "{\"a\":1}"]
        );
    }

    #[test]
    fn claude_code_and_what_it_starts_run_out_of_memory_before_the_agent() {
        let dir = TestDir::new();
        let program = dir.0.join("claude");
        write_program(
            &program,
            r#"#!/bin/sh
cat > /dev/null
read -r own < /proc/self/oom_score_adj
echo "$own" > own
cat /proc/self/oom_score_adj > started
echo '{"type":"result","subtype":"success","is_error":false,"result":"yes"}'
"#,
        );
        let folder = dir.0.join("empty");
        tauri::async_runtime::block_on(ai(Provider::ClaudeCode, "").claude(
            &program,
            &folder,
            &question(),
            None,
            &mut Tokens::default(),
        ))
        .unwrap();
        let score = |path: &Path| -> i32 {
            let text = std::fs::read_to_string(path).unwrap();
            text.trim().parse().unwrap()
        };
        let agent = score(Path::new("/proc/self/oom_score_adj"));
        assert!(score(&folder.join("own")) > agent);
        assert!(score(&folder.join("started")) > agent);
    }

    #[test]
    fn a_killed_claude_code_is_told_apart_from_one_that_gave_up() {
        let dir = TestDir::new();
        let program = dir.0.join("claude");
        for (script, error) in [
            ("kill -9 $$", "ran out of memory"),
            ("sh -c 'kill -9 $$'\nexit $?", "ran out of memory"),
            ("exit 1", "signed in"),
        ] {
            write_program(&program, &format!("#!/bin/sh\ncat > /dev/null\n{script}\n"));
            let result = tauri::async_runtime::block_on(ai(Provider::ClaudeCode, "").claude(
                &program,
                &dir.0.join("empty"),
                &question(),
                None,
                &mut Tokens::default(),
            ));
            assert!(result.unwrap_err().contains(error), "{script}");
        }
    }

    #[test]
    fn claude_code_s_failures_are_explained() {
        let failed = br#"{"type":"result","subtype":"success","is_error":true,"result":"Please run /login"}"#;
        assert!(
            read_claude(failed)
                .unwrap_err()
                .ends_with("Please run /login")
        );
        assert!(read_claude(b"").unwrap_err().contains("signed in"));
    }

    #[test]
    fn a_saved_key_is_kept_only_for_its_own_ai() {
        let input = |provider, key: Option<&str>| AiInput {
            provider,
            model: " eyes-1 ".into(),
            url: "http://ollama:11434/v1/".into(),
            key: key.map(str::to_owned),
        };
        let mut ai = Ai::default();
        assert!(ai.set(input(Provider::OpenAi, None)).is_err());
        ai.set(input(Provider::OpenAi, Some("secret"))).unwrap();
        ai.set(input(Provider::OpenAi, None)).unwrap();
        assert_eq!((ai.key.as_str(), ai.model.as_str()), ("secret", "eyes-1"));
        assert!(ai.url.is_empty());
        assert!(ai.set(input(Provider::OpenRouter, None)).is_err());
        ai.set(input(Provider::ClaudeCode, None)).unwrap();
        assert!(ai.key.is_empty(), "Claude Code may be signed in already");
        ai.set(input(Provider::Ollama, Some("x"))).unwrap();
        assert_eq!(ai.url, "http://ollama:11434");
        assert!(ai.key.is_empty());
        let option = AiInput {
            model: "--continue".into(),
            ..input(Provider::ClaudeCode, None)
        };
        assert!(ai.set(option).is_err());
        ai.set(input(Provider::None, None)).unwrap();
        assert!(!ai.chosen());
    }

    #[test]
    fn this_computer_is_recognised() {
        assert!(on_this_computer("http://localhost:11434"));
        assert!(on_this_computer("http://127.0.0.1:11434"));
        assert!(!on_this_computer("http://192.0.2.1:11434"));
        assert!(!on_this_computer("localhost"));
    }
}
