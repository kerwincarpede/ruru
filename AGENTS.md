# AGENTS.md

Ruru is a Tauri 2 desktop app that shows every Frigate camera live on one screen, on Linux x86_64: a Rust backend in `src/ruru/src-tauri/` and a React + TypeScript frontend in `src/ruru/src/`. The root is an npm workspace with the one lockfile.

## Rules that are never broken

- **Every merge to `main` ships.** Nothing lands with a failing check. Merge only what is ready for users.
- **Linux x86_64 is what ships.** Code must build and behave there, on X11 and Wayland. Ruru must also still build and run on macOS for development, so Linux-only code sits behind `#[cfg(...)]` with a fallback. Neither CI nor releases cover macOS, Windows or arm64.
- **Nothing new leaves the computer silently.** Ruru talks only to the user's Frigate server, checks GitHub releases for updates (on the Edge channel, by reading `edge.json` from the repository's `updates` branch at `raw.githubusercontent.com`), and, only once the user turns it on in **Settings → Home Assistant**, connects to the MQTT broker they enter. The separately enabled Ubuntu host agent also connects to that broker, with the same account or one of its own, and publishes the display state, service state, and Ruru service CPU and memory. The separately enabled Ubuntu security agent reads which alerts are still going on, camera pictures, events, which objects are being tracked, and their paths and close-ups from the Frigate server, and, only while **Settings → Remote access** is on, the recordings of an incident, also of an older one, or again, when an admin chooses **Make video** or **Make video again**, which it keeps as one video on this computer, publishes incident states, whether a threat is detected, a short message about each incident to read out, which names the Home Assistant sensor that set off the alarm, and pictures to that broker, sends incident messages, which name the Home Assistant sensor that set off the alarm, and reports to the Gotify server the user enters for each person in **Settings → People**, publishes the last report to the broker, emails reports through the mail server the user enters only when they turn that on, and, only when the user sets a link address, serves saved pictures over HTTP on that port. Only once the user enters a Home Assistant address and token there and chooses entities, it connects to that Home Assistant over its WebSocket API and follows only the chosen entities, and asks what kind of panel the chosen alarm is; **Test** also lists all of them, only to fill the picker. The chosen alarm also says which of its own sensors set it off, so one the user did not choose can be named too, from its entity ID. It never controls Home Assistant: it calls no actions, whatever the token allows. Only when the user chooses an AI there, it also sends pictures, incident details, what the chosen Home Assistant entities did, with people only as home or away and never by name, responses and the user's instructions, but not which sensor set off the alarm, to that AI, or to the one they choose for reports, and each report with the same details once more to a second model of that same AI, which is on by default only for Claude Code, and, only when an admin chooses **Make AI cut**, those same details once more to the AI for reports, with when each camera recorded and when Frigate was tracking something, never the video: their Ollama server, `openrouter.ai`, `api.openai.com`, or Anthropic through the installed Claude Code. Only once the user turns on **Settings → Remote access**, Ruru serves its settings and incident pages over HTTPS to the one reverse proxy address they enter. A browser signs in as the owner with a password, or as a person from **Settings → People** with a code that works once, within 10 minutes, and stays signed in until it goes unused for 400 days, or for 12 hours when the user chooses that. The browsers of admins get settings, camera names, the people with their Gotify addresses and signed-in browsers, how Ruru is doing, whether the alarm is on, which of the doors and windows chosen for the security agent are open, both with since when, what the security agent is working on, and saved incidents with their pictures, the name of the sensor that set off the alarm and how the alarm was set, never its entity ID, AI answers, also which parts of the video the AI chose, reports, also while they are being written, how many tokens each incident took from the AI and what that cost, the incident's video from this computer, how making it went, when Frigate was tracking something in it, and Frigate's recorded clips, which Ruru fetches from the Frigate server when one is played, the next two while clips play one after another, and all of an incident's clips when they are played together, never live video, saved passwords or tokens. The browsers of people with incidents only get just the incidents, without that cost, and who answered them. The security agent then also puts that address in its Gotify messages, with a code that opens only that incident, without signing in, until 24 hours after it ends. People's names never go to the AI or into messages, reports or email, where a person or phone in Home Assistant is only **Person or phone**, but when someone's Gotify fails, the security agent's **Agent fault** gives Home Assistant their name through the broker. An administrator password typed in the browser goes only to `sudo` on Ruru's computer, once, and is never saved or logged. No analytics, no telemetry, no cloud account. Any new network request is added to this rule in the same PR.
- **Never show the user's real cameras.** Screenshots, recordings and other evidence never show video or snapshots from the user's own cameras. Capture them against a stand-in Frigate that serves synthetic test-pattern streams.
- **Never touch the signing setup.** Leave the updater key, the macOS certificate and their secrets alone, and never regenerate them. Losing the updater key strands every installed copy.
- **Keep startup thin.** `lib.rs` `run()` only wires modules together; logic lives in modules with their own tests.

## Checks

Run these before you push. CI runs the same ones:

```sh
npm ci                                   # repository root
python3 -m unittest discover .github/scripts
cd src/ruru
npm run lint && npm run test:coverage && npm run build
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml
```

`npm run test:coverage` fails below 90% of lines or 83% of branches. CI runs the Rust tests under `cargo llvm-cov`, which needs the `llvm-tools-preview` rustup component, instead of `cargo test`, and fails below 61% of lines.

## CI

`.github/workflows/ci.yml` runs Checks and builds the app, both on Linux x86_64. Ordinary PRs link the app without installers; PRs that change packaging inputs (`src-tauri/` outside `src/` and `tests/`, `.github/scripts/`, the workflows, package files) build and upload installers. Force packaging with `gh workflow run ci.yml --ref <branch> -f package=true`. See [docs/development.md](docs/development.md#ci).

## Releases

Every non-docs merge to `main` runs `.github/workflows/release.yml`, which publishes a signed Edge pre-release with `latest.json` and copies that file to `edge.json` on the `updates` branch, which copies on the Edge channel read. `.github/workflows/promote.yml` makes a chosen Edge release Stable after the owner approves it. Installed copies check their update channel at startup: Stable by default, or Edge when picked in **Settings → Updates**. The signing secrets live in the `release` environment, with backups in `~/.ruru-signing/`. See [docs/development.md](docs/development.md#releases).

## Read before you start

Load only what the task touches.

| When you are... | Read |
| --- | --- |
| Changing Rust in `src-tauri/` | [docs/standards/rust.md](docs/standards/rust.md) |
| Changing the frontend in `src/ruru/src/` | [docs/standards/frontend.md](docs/standards/frontend.md) |
| Writing UI text, docs or a PR title | [docs/standards/writing.md](docs/standards/writing.md) |
| Branching, committing or opening a PR | [docs/standards/pull-requests.md](docs/standards/pull-requests.md) |
| Changing releases, promotion, signing or updates | [docs/development.md](docs/development.md#releases) |
| Setting up or running the app | [docs/development.md](docs/development.md) |
