//! Asking the AI the owner chose: Ollama, OpenRouter or OpenAI over chat
//! completions, or Claude Code as a child process. It gets words and pictures
//! and no tools. The pictures go to that AI and nowhere else.

use std::{
    env, io,
    net::{ToSocketAddrs, UdpSocket},
    os::unix::process::ExitStatusExt,
    path::{Path, PathBuf},
    process::{ExitStatus, Stdio},
    time::Duration,
};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::Command,
};

use super::{AiInput, Provider, store::private_dir};
use crate::settings::normalise_frigate_url;

/// How long the AI has for one answer, reading the pictures included.
const TIMEOUT: Duration = Duration::from_secs(60);
/// The most an answer may think and write, in tokens.
const MAX_TOKENS: u32 = 4096;
/// The largest reply read, in bytes. One sent as it is written comes in very
/// many small wrappings, which are not kept.
const MAX_REPLY: usize = 1024 * 1024;
const MAX_STREAM: usize = 32 * 1024 * 1024;

/// Hears an answer while it is being written: all there is of it each time.
pub type Hear<'a> = &'a (dyn Fn(&str) + Sync);

/// The AI the owner chose.
#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(Debug))]
#[serde(default)]
pub struct Ai {
    pub provider: Provider,
    pub model: String,
    /// Where Ollama is. Empty for the others.
    pub url: String,
    /// The API key, or Claude Code's token from `claude setup-token`.
    pub key: String,
}

/// What the AI is asked.
pub struct Question {
    /// Ruru's fixed rules.
    pub rules: String,
    /// The owner's instructions and what is known about the incident.
    pub text: String,
    pub pictures: Vec<Picture>,
    pub schema: Value,
}

pub struct Picture {
    /// What it shows, sent just before it.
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

    /// The AI and its model, for people.
    pub fn label(&self) -> String {
        format!("{} ({})", self.name(), self.model)
    }

    /// Checks what the page sent and puts it here. A missing key keeps the
    /// saved one, but only for the AI it was saved for.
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
        // A leading dash would be an option to Claude Code.
        if model.len() > 200 || model.starts_with('-') || !is_graphic(&model) {
            return Err("That model name is not valid.".into());
        }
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

    /// Asks for an answer in the question's schema, giving back its text. An
    /// error is for the owner to read.
    pub async fn ask(&self, question: &Question, claude: &Path) -> Result<String, String> {
        self.ask_within(TIMEOUT, question, claude, None).await
    }

    /// [`Ai::ask`] with a time limit of its own, and with `hear`, if any,
    /// following the answer.
    pub async fn ask_within(
        &self,
        limit: Duration,
        question: &Question,
        claude: &Path,
        hear: Option<Hear<'_>>,
    ) -> Result<String, String> {
        let answer = async {
            match self.provider {
                Provider::None => Err("No AI is chosen.".into()),
                Provider::Ollama => self.chat(&format!("{}/v1", self.url), question, hear).await,
                Provider::OpenRouter => {
                    self.chat("https://openrouter.ai/api/v1", question, hear)
                        .await
                }
                Provider::OpenAi => self.chat("https://api.openai.com/v1", question, hear).await,
                Provider::ClaudeCode => {
                    let program = find_claude().ok_or(
                        "Claude Code was not found. Install it for the account Ruru runs as.",
                    )?;
                    self.claude(&program, claude, question, hear).await
                }
            }
        };
        // Dropping the work closes the connection or ends the process.
        tokio::time::timeout(limit, answer)
            .await
            .unwrap_or_else(|_| {
                Err(format!(
                    "{} did not answer within {} seconds.",
                    self.name(),
                    limit.as_secs()
                ))
            })
    }

    /// The chat completions request. `stream` has the answer sent as it is
    /// written.
    fn body(&self, question: &Question, stream: bool) -> Value {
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
                body["max_completion_tokens"] = MAX_TOKENS.into();
                body["store"] = false.into();
            }
            Provider::OpenRouter => {
                body["max_tokens"] = MAX_TOKENS.into();
                // Only companies that follow the schema and do not keep or
                // learn from what they are sent.
                body["provider"] = json!({
                    "require_parameters": true,
                    "data_collection": "deny",
                });
            }
            _ => body["max_tokens"] = MAX_TOKENS.into(),
        }
        body
    }

    async fn chat(
        &self,
        base: &str,
        question: &Question,
        hear: Option<Hear<'_>>,
    ) -> Result<String, String> {
        let client = crate::frigate::client_builder()
            // `ask` keeps the time.
            .timeout(TIMEOUT * 2)
            // Pictures go to the address the owner chose, not where it points.
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|err| err.to_string())?;
        let mut request = client
            .post(format!("{base}/chat/completions"))
            .header("Content-Type", "application/json")
            .body(self.body(question, hear.is_some()).to_string());
        if !self.key.is_empty() {
            request = request.bearer_auth(&self.key);
        }
        let lost = |err: reqwest::Error| {
            let cause = crate::frigate::describe(&err.without_url());
            format!("Could not reach {}: {cause}", self.name())
        };
        let mut response = request.send().await.map_err(lost)?;
        let status = response.status();
        if !status.is_success() {
            return Err(self.refused(status.as_u16()));
        }
        let mut reply = Reply::default();
        let mut size = 0;
        while let Some(chunk) = response.chunk().await.map_err(lost)? {
            size += chunk.len();
            let grown = reply.take(&chunk);
            if size > MAX_STREAM || reply.size() > MAX_REPLY {
                return Err(format!("{}’s answer was too long.", self.name()));
            }
            if grown && let Some(hear) = hear {
                hear(&reply.text);
            }
        }
        reply
            .answer()
            .ok_or_else(|| format!("{} gave no answer.", self.name()))
    }

    fn refused(&self, status: u16) -> String {
        let name = self.name();
        match (status, self.provider) {
            // Ollama has no keys. Something in front of it may ask for one.
            (401 | 403, Provider::Ollama) => format!(
                "Ollama’s address refused Ruru with HTTP {status}. Check the Ollama URL, and that it lets this computer in without signing in."
            ),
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

    /// Runs Claude Code once in `folder`, with no tools and nothing of the
    /// account's own set-up. The rules show in the process list; what the
    /// owner wrote and the pictures go over standard input.
    async fn claude(
        &self,
        program: &Path,
        folder: &Path,
        question: &Question,
        hear: Option<Hear<'_>>,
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
            .current_dir(folder)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        if hear.is_some() {
            command.arg("--include-partial-messages");
        }
        if !self.key.is_empty() {
            command.env("CLAUDE_CODE_OAUTH_TOKEN", &self.key);
        }
        // SAFETY: between fork and exec this only opens, writes and closes a
        // file, without allocating or taking a lock.
        unsafe { command.pre_exec(killed_first) };
        let mut child = command
            .spawn()
            .map_err(|err| format!("Claude Code could not start: {err}"))?;
        let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
            return Err("Claude Code could not start.".into());
        };
        let mut stdout = BufReader::new(stdout.take(MAX_STREAM as u64));
        let output = async {
            let (mut line, mut last) = (Vec::new(), Vec::new());
            let mut written = String::new();
            // Of all it says about itself, only its result is kept.
            while stdout.read_until(b'\n', &mut line).await? > 0 {
                if let Ok(said) = serde_json::from_slice::<Value>(&line) {
                    if said["type"] == "result" {
                        last.clone_from(&line);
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
            // One that stops early explains itself on standard output.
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

/// A chat completion as it comes in: one JSON object, or the events of a
/// streamed one. Something that cannot stream answers in one piece.
#[derive(Default)]
struct Reply {
    /// What has yet to make a whole line.
    rest: Vec<u8>,
    /// What came outside events.
    plain: Vec<u8>,
    /// What the events add up to.
    text: String,
    failed: bool,
}

impl Reply {
    /// Takes in the next bytes, returning whether [`Reply::text`] grew.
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
            // Lines with a colon first only keep the connection open.
            if !line.starts_with(b":") {
                self.plain.extend_from_slice(line);
            }
            return;
        };
        // The last one is no JSON.
        if let Ok(event) = serde_json::from_slice::<Value>(data) {
            self.failed |= !event["error"].is_null();
            if let Some(more) = event["choices"][0]["delta"]["content"].as_str() {
                self.text.push_str(more);
            }
        }
    }

    fn size(&self) -> usize {
        self.rest.len() + self.plain.len() + self.text.len()
    }

    /// The whole answer, once all of it came.
    fn answer(mut self) -> Option<String> {
        let rest = std::mem::take(&mut self.rest);
        self.line(&rest);
        if self.failed {
            return None;
        }
        if !self.text.is_empty() {
            return Some(self.text);
        }
        let reply: Value = serde_json::from_slice(&self.plain).ok()?;
        let text = reply["choices"][0]["message"]["content"].as_str()?;
        Some(text.to_string())
    }
}

/// Adds what Claude Code `said` to the answer it is writing, returning
/// whether that grew. It may begin another one.
fn follow_claude(said: &Value, written: &mut String) -> bool {
    let event = &said["event"];
    if event["content_block"]["type"] == "tool_use" {
        written.clear();
    }
    let more = event["delta"]["partial_json"].as_str().unwrap_or_default();
    written.push_str(more);
    !more.is_empty()
}

fn is_graphic(text: &str) -> bool {
    text.bytes().all(|byte| byte.is_ascii_graphic())
}

/// Makes the process, and all it starts, what the kernel ends when the memory
/// limit is reached, not the agent. Raising it needs no privilege.
fn killed_first() -> io::Result<()> {
    // Without it the AI still works.
    let _ = std::fs::write("/proc/self/oom_score_adj", "1000");
    Ok(())
}

/// Whether a signal ended the process, or the program its script ran.
fn killed(status: ExitStatus) -> bool {
    status.signal().is_some() || status.code() == Some(128 + 9)
}

/// The answer in what Claude Code wrote: one JSON object a line, the last of
/// them its result.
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

/// The folders to look for programs in: the service's own, then where Claude
/// Code's installers put it, which a service's `PATH` often lacks.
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

/// The child's `PATH`. Node is often beside a Claude Code from npm.
fn search_path(program: &Path) -> std::ffi::OsString {
    let beside = program.parent().map(Path::to_path_buf);
    env::join_paths(beside.into_iter().chain(folders())).unwrap_or_else(|_| "/usr/bin:/bin".into())
}

/// Whether `url` names this computer: an address it can bind is its own.
/// Looks the name up, so it blocks.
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
        store::TestDir,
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
        let body = ai(Provider::OpenRouter, "").body(&question(), false);
        assert_eq!(body["provider"]["data_collection"], "deny");
        let body = ai(Provider::OpenAi, "").body(&question(), false);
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
            // A server that takes the connection and never answers.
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

    /// Asks while listening, giving the answer and what was heard of it.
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

            // Something that cannot stream answers in one piece.
            let (url, _seen) = answer_once(
                "200 OK",
                b"{\"choices\":[{\"message\":{\"content\":\"yes\"}}]}",
            )
            .await;
            let (answer, heard) = listen(&ai(Provider::Ollama, &url)).await;
            assert_eq!((answer.unwrap().as_str(), heard.len()), ("yes", 0));

            // A failure halfway is no answer.
            let (url, _seen) = answer_once(
                "200 OK",
                b"data: {\"choices\":[{\"delta\":{\"content\":\"{\"}}]}\n\ndata: {\"error\":{\"code\":502},\"choices\":[{\"delta\":{\"content\":\"\"}}]}\n\n",
            )
            .await;
            let (answer, _) = listen(&ai(Provider::Ollama, &url)).await;
            assert!(answer.unwrap_err().contains("gave no answer"));
        });
    }

    #[test]
    fn a_reply_may_be_cut_anywhere_on_its_way() {
        let events = "data: {\"choices\":[{\"delta\":{\"content\":\"Zoë \"}}]}\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"waits.\"}}]}";
        for size in 1..events.len() {
            let mut reply = Reply::default();
            for part in events.as_bytes().chunks(size) {
                reply.take(part);
            }
            assert_eq!(reply.answer().unwrap(), "Zoë waits.", "{size}");
        }
    }

    /// Writes a stand-in for `claude` from another process. Held open for
    /// writing here, a test starting a program beside this one could keep it
    /// from running.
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
        // `read` is the shell's own, `cat` a program it starts.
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
