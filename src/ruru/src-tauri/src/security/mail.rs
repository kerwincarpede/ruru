//! Sending reports through the owner's mail server: a short text with the
//! whole report attached as one HTML file.

use std::time::Duration;

use lettre::{
    Address, AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor,
    message::{Attachment, Mailbox, MultiPart, SinglePart, header::ContentType},
    transport::smtp::authentication::Credentials,
};
use serde::{Deserialize, Serialize};

use super::{MailInput, MailSecurity};

/// How long each step of handing a message over may take.
const TIMEOUT: Duration = Duration::from_secs(30);
/// How long the whole message may take.
const WHOLE: Duration = Duration::from_secs(120);
/// The most addresses a report goes to.
const MAX_RECIPIENTS: usize = 10;

/// The mail server and who writes to whom.
#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(Debug))]
#[serde(default)]
pub struct Mail {
    pub host: String,
    pub port: u16,
    pub security: MailSecurity,
    pub username: String,
    pub password: String,
    pub from: String,
    pub to: Vec<String>,
}

/// One message.
pub struct Letter {
    /// The same for every attempt, so a mail server or app that gets a report
    /// twice can tell.
    pub id: String,
    pub subject: String,
    pub text: String,
    /// The attached file's name and contents.
    pub html: Option<(String, String)>,
}

fn address(text: &str) -> Result<String, String> {
    let text = text.trim();
    text.parse::<Address>()
        .map(|address| address.to_string())
        .map_err(|_| format!("{text} is not an email address."))
}

impl Mail {
    pub fn chosen(&self) -> bool {
        !self.host.is_empty()
    }

    /// Checks what the page sent and puts it here. An empty server clears it
    /// all. A missing password keeps the saved one, but only for the server
    /// and account it was saved for.
    pub fn set(&mut self, input: MailInput) -> Result<(), String> {
        let host = input.host.trim().to_string();
        if host.is_empty() {
            *self = Self::default();
            return Ok(());
        }
        if host.len() > 253
            || !host
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_' | b':'))
        {
            return Err("Enter the mail server’s name without http://.".into());
        }
        if input.port == 0 {
            return Err("Enter the mail server’s port.".into());
        }
        let username = input.username.trim().to_string();
        let password = input.password.unwrap_or_default();
        if username.len() > 256
            || password.len() > 512
            || username
                .chars()
                .chain(password.chars())
                .any(char::is_control)
        {
            return Err("That mail account is not valid.".into());
        }
        let same = (&self.host, self.port, self.security, &self.username)
            == (&host, input.port, input.security, &username);
        let password = match password {
            _ if username.is_empty() => String::new(),
            password if password.is_empty() && same => self.password.clone(),
            password => password,
        };
        if !username.is_empty() {
            if password.is_empty() {
                return Err(if self.password.is_empty() {
                    "Enter the mail account’s password.".into()
                } else {
                    "Enter the mail password again. It is needed when you change the mail server, its port, encryption or username.".into()
                });
            }
            if input.security == MailSecurity::None {
                return Err("Choose TLS or STARTTLS to sign in to the mail server, so the password is not sent in the clear.".into());
            }
        }
        let from = address(&input.from)?;
        let to = input
            .to
            .split([',', ';'])
            .filter(|text| !text.trim().is_empty())
            .map(address)
            .collect::<Result<Vec<_>, _>>()?;
        if to.is_empty() || to.len() > MAX_RECIPIENTS {
            return Err(format!(
                "Enter from 1 to {MAX_RECIPIENTS} addresses to send reports to."
            ));
        }
        *self = Self {
            host,
            port: input.port,
            security: input.security,
            username,
            password,
            from,
            to,
        };
        Ok(())
    }

    fn message(&self, letter: Letter) -> Result<Message, String> {
        let failed = |err: &dyn std::fmt::Display| format!("The email could not be written: {err}");
        let mailbox = |name: Option<String>, text: &str| {
            text.parse::<Address>()
                .map(|address| Mailbox::new(name, address))
                .map_err(|err| failed(&err))
        };
        let domain = self.from.rsplit('@').next().unwrap_or_default();
        let mut builder = Message::builder()
            .from(mailbox(Some("Ruru".into()), &self.from)?)
            .subject(letter.subject)
            .message_id(Some(format!("<{}@{domain}>", letter.id)))
            .date_now();
        for to in &self.to {
            builder = builder.to(mailbox(None, to)?);
        }
        let text = SinglePart::plain(letter.text);
        match letter.html {
            None => builder.singlepart(text),
            Some((name, html)) => {
                let kind =
                    ContentType::parse("text/html; charset=utf-8").map_err(|err| failed(&err))?;
                builder.multipart(
                    MultiPart::mixed()
                        .singlepart(text)
                        .singlepart(Attachment::new(name).body(html.into_bytes(), kind)),
                )
            }
        }
        .map_err(|err| failed(&err))
    }

    /// Hands the message to the mail server.
    pub async fn send(&self, letter: Letter) -> Result<(), String> {
        let message = self.message(letter)?;
        let failed = |err: lettre::transport::smtp::Error| {
            if err.is_permanent() || err.is_transient() {
                format!("The mail server refused the message: {err}")
            } else {
                format!("Could not send through the mail server: {err}")
            }
        };
        type Smtp = AsyncSmtpTransport<Tokio1Executor>;
        let mut builder = match self.security {
            MailSecurity::Tls => Smtp::relay(&self.host).map_err(failed)?,
            MailSecurity::Starttls => Smtp::starttls_relay(&self.host).map_err(failed)?,
            MailSecurity::None => Smtp::builder_dangerous(&self.host),
        }
        .port(self.port)
        .timeout(Some(TIMEOUT));
        if !self.username.is_empty() {
            builder = builder.credentials(Credentials::new(
                self.username.clone(),
                self.password.clone(),
            ));
        }
        match tokio::time::timeout(WHOLE, builder.build().send(message)).await {
            Ok(result) => result.map(|_| ()).map_err(failed),
            Err(_) => Err("The mail server took too long.".into()),
        }
    }
}

/// The message behind **Test**.
pub fn test_letter() -> Letter {
    Letter {
        id: format!("test-{}", super::store::Store::new_id(super::now())),
        subject: "Ruru security agent".into(),
        text: "This is a test. Incident reports will arrive here.".into(),
        html: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::testing::mail_server;

    fn input() -> MailInput {
        MailInput {
            host: "mail.local".into(),
            port: 465,
            security: MailSecurity::Tls,
            username: "me".into(),
            password: Some("secret".into()),
            from: "ruru@home.local".into(),
            to: "a@home.local, b@home.local".into(),
        }
    }

    #[test]
    fn a_saved_password_is_kept_only_for_its_own_account() {
        let mut mail = Mail::default();
        mail.set(input()).unwrap();
        assert_eq!(mail.to, ["a@home.local", "b@home.local"]);
        let kept = MailInput {
            password: None,
            ..input()
        };
        mail.set(kept.clone()).unwrap();
        assert_eq!(mail.password, "secret");
        for moved in [
            MailInput {
                host: "other.local".into(),
                ..kept.clone()
            },
            MailInput {
                username: "you".into(),
                ..kept.clone()
            },
        ] {
            assert!(mail.clone().set(moved).unwrap_err().contains("password"));
        }
        mail.set(MailInput {
            host: " ".into(),
            ..input()
        })
        .unwrap();
        assert!(mail == Mail::default());
    }

    #[test]
    fn bad_mail_settings_are_refused() {
        let refused = |input: MailInput| Mail::default().set(input).unwrap_err();
        assert!(
            refused(MailInput {
                security: MailSecurity::None,
                ..input()
            })
            .contains("in the clear")
        );
        assert!(
            refused(MailInput {
                to: "a@home.local\r\nBcc: x@y.z".into(),
                ..input()
            })
            .contains("not an email address")
        );
        assert!(
            refused(MailInput {
                to: " , ".into(),
                ..input()
            })
            .contains("from 1 to")
        );
        assert!(
            refused(MailInput {
                host: "https://mail.local".into(),
                ..input()
            })
            .contains("without http://")
        );
    }

    #[test]
    fn the_report_is_attached_as_one_html_file_and_refusals_are_explained() {
        tauri::async_runtime::block_on(async {
            let (port, mut seen) = mail_server("250 taken").await;
            let mail = Mail {
                host: "127.0.0.1".into(),
                port,
                security: MailSecurity::None,
                from: "ruru@home.local".into(),
                to: vec!["a@home.local".into()],
                ..Mail::default()
            };
            let letter = || Letter {
                id: "1000-ab".into(),
                subject: "High threat".into(),
                text: "In short".into(),
                html: Some(("report.html".into(), "<h1>Report</h1>".into())),
            };
            mail.send(letter()).await.unwrap();
            let seen = seen.recv().await.unwrap();
            assert!(seen.contains("Subject: High threat"));
            assert!(seen.contains("Message-ID: <1000-ab@home.local>"));
            assert!(seen.contains("filename=\"report.html\""));
            assert!(seen.contains("In short"));

            let (port, _seen) = mail_server("554 no thanks").await;
            let error = Mail { port, ..mail }.send(letter()).await.unwrap_err();
            assert!(error.contains("refused the message"), "{error}");
        });
    }
}
