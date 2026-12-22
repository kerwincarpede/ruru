//! Approving reboot from a browser. The packaged helper runs through `sudo`
//! with the administrator password on standard input, where no process list or
//! log shows it. The password is used once and kept nowhere.

use std::{
    fs,
    io::{Read, Write},
    path::PathBuf,
    process::{self, Child, Command, ExitStatus, Stdio},
    sync::{Mutex, PoisonError, mpsc},
    thread,
    time::{Duration, Instant, SystemTime},
};

use crate::attempts::Attempts;

/// The longest password handed to `sudo`.
const MAX_PASSWORD: usize = 1024;
/// How long `sudo` may take, such as for a login check that hangs.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub const LIMIT: Duration = Duration::from_secs(60);
/// How much later systemd ends the unit, should Ruru not have done so.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
const FALLBACK: Duration = Duration::from_secs(15);
/// How long ending it may hold up the answer.
const ENDING: Duration = Duration::from_secs(5);

/// A name for one [`sudo`] unit, unlike any other's, since one that hung may
/// still be there.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn unit() -> String {
    let now = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default();
    format!(
        "ruru-approve-reboot-{}-{}.service",
        process::id(),
        now.as_nanos()
    )
}

/// The helper through `sudo`, which must ask for the password (`-k`) and read
/// it from standard input (`-S`). It answers in English, for [`read`].
///
/// It runs in `unit`, one of its own, for [`end`] to end. `RuntimeMaxSec` only
/// matters if Ruru stops first: systemd signals each process as Ruru's account,
/// which may not reach root's.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn sudo(helper: &str, unit: &str, limit: Duration) -> Command {
    let mut command = Command::new("/usr/bin/systemd-run");
    command
        .args(["--user", "--quiet", "--collect", "--wait", "--pipe"])
        .arg(format!("--unit={unit}"))
        .arg(format!(
            "--property=RuntimeMaxSec={}",
            (limit + FALLBACK).as_secs()
        ))
        .args(["--property=KillSignal=SIGKILL", "--setenv=LC_ALL=C"])
        .args(["/usr/bin/sudo", "-k", "-S", helper]);
    command
}

/// The file that ends everything in `unit`, whose control group is `group`.
/// `None` when the unit is not running.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn kill_file(unit: &str, group: &str) -> Option<PathBuf> {
    let group = group.trim();
    (group.starts_with('/') && group.ends_with(&format!("/{unit}")))
        .then(|| PathBuf::from(format!("/sys/fs/cgroup{group}/cgroup.kill")))
}

/// Ends `unit` with everything in it. Ruru may not signal root's `sudo`, but
/// the unit's control group belongs to Ruru's account, and the kernel ends all
/// of it without looking at whose each process is.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn end(unit: &str) {
    let shown = Command::new("/usr/bin/systemctl")
        .args(["--user", "show", "--property=ControlGroup", "--value", unit])
        .output();
    let ended = shown.and_then(|shown| {
        kill_file(unit, &String::from_utf8_lossy(&shown.stdout))
            .map_or(Ok(()), |file| fs::write(file, "1"))
    });
    if let Err(error) = ended {
        eprintln!("Ruru host controls: could not end {unit}: {error}");
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Answer {
    Approved,
    Wrong,
    /// The password was right, but the account may not use `sudo`.
    NoRights,
    /// `systemd-run` could not start `sudo`, so no password was tried.
    NotAsked,
    Failed,
}

/// How `systemd-run` starts its answer when it could not start `sudo`, such as
/// without a user bus. Only these exact ones, since anything else may be a
/// wrong password.
const NOT_STARTED: [&str; 5] = [
    "failed to connect to bus:",
    "failed to connect to user scope bus",
    "failed to create bus connection:",
    "failed to start transient service unit:",
    "failed to find executable /usr/bin/sudo",
];

/// What `sudo` said, from both the one in C and the one in Rust that newer
/// Ubuntu releases have.
fn read(approved: bool, said: &str) -> Answer {
    let said = said.to_lowercase();
    let any = |texts: &[&str]| texts.iter().any(|text| said.contains(text));
    if approved {
        Answer::Approved
    } else if NOT_STARTED
        .iter()
        .any(|text| said.trim_start().starts_with(text))
    {
        Answer::NotAsked
    } else if any(&[
        "not in the sudoers",
        "not allowed to",
        "may not run sudo",
        "i'm afraid i can't do that",
    ]) {
        Answer::NoRights
    } else if any(&[
        "try again",
        "incorrect password",
        "incorrect authentication",
        "no password was provided",
        "a password is required",
        "authentication fail",
    ]) {
        Answer::Wrong
    } else {
        Answer::Failed
    }
}

/// Waits for `child` until `limit` has passed, then ends it, with `end` for
/// what it started. Gives how it ended and what it said, or `None` when it took
/// too long.
fn finish(
    mut child: Child,
    limit: Duration,
    end: impl FnOnce() + Send + 'static,
) -> std::io::Result<Option<(ExitStatus, String)>> {
    let (says, said) = mpsc::channel();
    if let Some(mut stderr) = child.stderr.take() {
        thread::spawn(move || {
            let mut text = Vec::new();
            let _ = stderr.read_to_end(&mut text);
            let _ = says.send(String::from_utf8_lossy(&text).into_owned());
        });
    }
    let until = Instant::now() + limit;
    loop {
        if let Some(status) = child.try_wait()? {
            let said = said.recv_timeout(Duration::from_secs(1));
            return Ok(Some((status, said.unwrap_or_default())));
        }
        if Instant::now() >= until {
            // Apart, so one that won't end can't hold up the caller for long.
            let (ends, ended) = mpsc::channel();
            thread::spawn(move || {
                end();
                let _ = child.kill();
                let _ = child.wait();
                let _ = ends.send(());
            });
            let _ = ended.recv_timeout(ENDING);
            return Ok(None);
        }
        thread::sleep(Duration::from_millis(50));
    }
}

/// Runs `command`, a [`sudo`] one, with `password`, for at most `limit`, after
/// which `end` ends what the command itself can't. Counts wrong passwords in `attempts`, which it holds so guesses go one at a
/// time. Blocks.
pub fn approve(
    mut command: Command,
    password: &str,
    attempts: &Mutex<Attempts>,
    limit: Duration,
    end: impl FnOnce() + Send + 'static,
) -> Result<(), String> {
    const WRONG: &str = "The administrator password is not right.";
    let now = Instant::now;
    let mut attempts = attempts.lock().unwrap_or_else(PoisonError::into_inner);
    if attempts.paused(now()) {
        return Err("Too many wrong administrator passwords. Try again in a minute.".into());
    }
    // A second line would be a second guess.
    if password.is_empty() || password.len() > MAX_PASSWORD || password.contains(char::is_control) {
        return Err(WRONG.into());
    }
    const UNAVAILABLE: &str = "Ruru could not ask for approval. Approve reboot at Ruru’s computer.";
    let unavailable = |_| UNAVAILABLE.to_string();
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(unavailable)?;
    if let Some(mut stdin) = child.stdin.take() {
        // One that gave up before reading says why on standard error.
        let _ = stdin.write_all(format!("{password}\n").as_bytes());
    }
    let Some((status, said)) = finish(child, limit, end).map_err(unavailable)? else {
        // Otherwise guesses that hang would never pause.
        attempts.failed(now());
        return Err("Ruru’s computer took too long to check the password. Try again, or approve reboot at the computer.".into());
    };
    match read(status.success(), &said) {
        Answer::Approved => {
            attempts.passed();
            Ok(())
        }
        Answer::NoRights => Err(
            "Ruru’s account on this computer can’t use sudo. Approve reboot at Ruru’s computer."
                .into(),
        ),
        Answer::NotAsked => Err(UNAVAILABLE.into()),
        Answer::Wrong => {
            attempts.failed(now());
            Err(WRONG.into())
        }
        // It may be a wrong password in words Ruru doesn't know.
        Answer::Failed => {
            attempts.failed(now());
            Err("Reboot was not approved. Approve it at Ruru’s computer.".into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsStr;

    fn approve(command: Command, password: &str, attempts: &Mutex<Attempts>) -> Result<(), String> {
        super::approve(command, password, attempts, LIMIT, || ())
    }

    /// Stands in for `sudo`: takes "right", and turns down everything else in
    /// the words of the real one.
    fn stand_in(then: &str) -> Command {
        let script = format!(
            "read -r password; if [ \"$password\" = right ]; then {then}; fi\n\
             read -r again && exit 0\n\
             echo '[sudo] password for me: Sorry, try again.' >&2\n\
             echo 'sudo: 1 incorrect password attempt' >&2; exit 1"
        );
        let mut command = Command::new("/bin/sh");
        command.args(["-c", &script]);
        command
    }

    #[test]
    fn sudo_asks_every_time_and_the_password_is_not_an_argument() {
        let command = sudo("/helper", "ruru-1.service", LIMIT);
        let args: Vec<_> = command.get_args().collect();
        assert!(args.ends_with(&["/usr/bin/sudo", "-k", "-S", "/helper"].map(OsStr::new)));
        assert!(args.contains(&OsStr::new("--unit=ruru-1.service")));
        // Later than Ruru's own limit, which says that it took too long.
        assert!(args.contains(&OsStr::new("--property=RuntimeMaxSec=75")));
    }

    #[test]
    fn only_the_unit_s_own_control_group_is_ended() {
        let group = "/user.slice/user-1000.slice/user@1000.service/app.slice/ruru-1.service";
        assert_eq!(
            kill_file("ruru-1.service", &format!("{group}\n")),
            Some(format!("/sys/fs/cgroup{group}/cgroup.kill").into())
        );
        for other in [
            "",
            "\n",
            "/",
            "/user.slice",
            "/app.slice/not-ruru-1.service",
        ] {
            assert_eq!(kill_file("ruru-1.service", other), None, "{other}");
        }
    }

    #[test]
    fn a_unit_that_cannot_start_is_not_a_wrong_password() {
        let attempts = Mutex::default();
        for said in [
            "Failed to connect to bus: No medium found",
            "Failed to connect to user scope bus via local transport: No such file or directory",
            "Failed to create bus connection: No such file or directory",
            "Failed to start transient service unit: Access denied",
            "Failed to find executable /usr/bin/sudo: No such file or directory",
        ] {
            for _ in 0..2 {
                let mut command = Command::new("/bin/sh");
                command.args(["-c", "echo \"$0\" >&2; exit 1", said]);
                let refused = approve(command, "right", &attempts).unwrap_err();
                assert!(refused.contains("could not ask"), "{refused}");
            }
        }
        assert_eq!(approve(stand_in("exit 0"), "right", &attempts), Ok(()));
    }

    #[test]
    fn one_that_hangs_is_ended_and_the_next_can_be_tried() {
        let attempts = Mutex::default();
        let started = Instant::now();
        let mut hangs = Command::new("/bin/sleep");
        hangs.arg("30");
        let limit = Duration::from_millis(200);
        let (ends, ended) = mpsc::channel();
        let end = move || ends.send(()).unwrap();
        let late = super::approve(hangs, "right", &attempts, limit, end).unwrap_err();
        assert!(late.contains("too long"), "{late}");
        assert_eq!(ended.try_recv(), Ok(()), "what it started is ended too");
        assert!(started.elapsed() < Duration::from_secs(10));
        assert_eq!(approve(stand_in("exit 0"), "right", &attempts), Ok(()));
    }

    #[test]
    fn the_right_password_approves_and_a_wrong_one_does_not() {
        let attempts = Mutex::default();
        assert_eq!(approve(stand_in("exit 0"), "right", &attempts), Ok(()));
        for wrong in ["wrong", "", "wrong\nright", "right\0"] {
            let refused = approve(stand_in("exit 0"), wrong, &attempts).unwrap_err();
            assert_eq!(refused, "The administrator password is not right.");
        }
    }

    #[test]
    fn five_wrong_passwords_pause_even_the_right_one() {
        let attempts = Mutex::default();
        for _ in 0..5 {
            assert!(approve(stand_in("exit 0"), "wrong", &attempts).is_err());
        }
        let paused = approve(stand_in("echo asked >&2; exit 0"), "right", &attempts);
        assert!(paused.unwrap_err().contains("in a minute"));
    }

    #[test]
    fn without_sudo_rights_it_points_to_the_computer() {
        let attempts = Mutex::default();
        let refuses = "echo 'me is not in the sudoers file.' >&2; exit 1";
        for _ in 0..6 {
            let refused = approve(stand_in(refuses), "right", &attempts).unwrap_err();
            assert!(refused.contains("can’t use sudo"), "{refused}");
        }
        let missing = approve(Command::new("/nowhere/sudo"), "right", &attempts);
        assert!(missing.unwrap_err().contains("at Ruru’s computer"));
    }

    #[test]
    fn both_kinds_of_sudo_are_understood() {
        for (said, answer) in [
            (
                "Sorry, user me is not allowed to execute '/helper' as root on wall.",
                Answer::NoRights,
            ),
            ("Sorry, user me may not run sudo on wall.", Answer::NoRights),
            (
                "sudo: I'm sorry me. I'm afraid I can't do that",
                Answer::NoRights,
            ),
            ("sudo: Authentication failed, try again.", Answer::Wrong),
            ("sudo: 3 incorrect authentication attempts", Answer::Wrong),
            (
                "[sudo] password for me: mktemp: failed to create file",
                Answer::Failed,
            ),
            (
                "[sudo] password for me: Failed to connect to bus: No medium found",
                Answer::Failed,
            ),
        ] {
            assert_eq!(read(false, said), answer, "{said}");
        }
        assert_eq!(read(true, "[sudo] password for me:"), Answer::Approved);
    }
}
