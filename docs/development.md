# Developing Ruru

Ruru is built with Rust and [Tauri 2](https://tauri.app/), with a React + TypeScript frontend. This page covers building it from source, running the checks, and how releases are made.

## Layout

| Path | Contents |
| --- | --- |
| `package.json` | npm workspace root over `src/*`; holds the one lockfile |
| `src/ruru/` | The Tauri project |
| `src/ruru/src/` | Frontend: React + TypeScript + Vite. `app/` is what the window and the browser share, with the colours and sizes in `tokens.css`. `ui/` holds the shared parts, such as buttons and menus, `settings/` the settings pages, `wall/` the camera wall, its layout and its go2rtc player, and `browser/` the pages for remote access: `home/`, `incidents/` (timeline and picture), `details/` (with the report), `grid/`, `activity/`, `wall/` and `settings/` |
| `src/ruru/src-tauri/` | Backend: Rust |
| `src/ruru/src-tauri/icons/` | App icons, generated from `icons/source/app-icon.svg` (see the README there) |
| `.github/workflows/release.yml` | Edge releases for code pushes to `main` |
| `.github/workflows/promote.yml` | Makes a chosen Edge release Stable |
| `.github/workflows/docs.yml` | Builds the docs site and publishes it to GitHub Pages |
| `src/ruru-docs/` | The [docs site](https://kerwincarpede.github.io/ruru/), in [Starlight](https://starlight.astro.build/) |
| `AGENTS.md` | The rules every change follows, and which standard to read for which task |
| `docs/standards/` | The Rust, frontend, writing and PR standards |

## Prerequisites

1. Install [Node.js 22](https://nodejs.org/) and the stable Rust toolchain via [rustup](https://rustup.rs/), with `rustup component add rustfmt clippy`.
2. Install the Tauri system dependencies for your OS, see [Tauri prerequisites](https://tauri.app/start/prerequisites/). On Debian/Ubuntu:

   ```sh
   sudo apt-get install -y libwebkit2gtk-4.1-dev libayatana-appindicator3-dev \
     librsvg2-dev libxdo-dev libssl-dev patchelf build-essential curl wget file \
     gstreamer1.0-libav
   ```

3. Install the frontend dependencies from the repository root, which is an npm workspace over `src/*`:

   ```sh
   npm ci
   ```

## Run

```sh
cd src/ruru
npm run tauri dev
```

This starts Vite on port 1420 and opens the Ruru window. Frontend changes reload at once; Rust changes rebuild and restart the app.

### Connecting to Frigate

Ruru needs a Frigate server to show anything. Choose **Connect to Frigate**, enter the server's unauthenticated address (port 5000 by default), and **Save**. The Rust backend fetches `/api/version`, `/api/config` and `/api/go2rtc/streams` itself, because Frigate sends no CORS headers. Video and snapshots go from Frigate straight to the webview: WebRTC over `/live/webrtc/api/ws` first, then MSE over `/live/mse/api/ws`, and snapshots from `/api/<camera>/latest.webp`.

For each camera, Ruru takes the main and sub go2rtc streams from `live.streams` when it names more than one; otherwise from the `rtsp://127.0.0.1:8554/<name>` paths of the `record` (main) and `detect` (sub) inputs; otherwise `<camera>` and `<camera>_sub` when go2rtc has them. A camera with one stream uses it for both.

Settings are saved as `settings.json` in the app config folder (for example `~/.config/com.kerwincarpede.ruru/` on Linux). Delete it to start again from **Connect to Frigate**. A file that exists but can't be read is never written over: `SettingsStore` refuses every change but full screen, which it keeps in memory, and `get_settings` fails with the reason, which the window shows.

WebKitGTK needs some care to play video well: see [Playback on Linux](#playback-on-linux).

The frontend tests fake the backend with `mockCommands` and stub `WebSocket`, `RTCPeerConnection` and `MediaSource`; the Rust tests parse trimmed copies of Frigate's answers in `src-tauri/src/frigate/fixtures/`. No test needs a Frigate server.

### Fake updates

To see the update prompt without a newer release, set `RURU_FAKE_UPDATE` in a debug build. `1` offers version 99.0.0; any other value is the version offered:

```sh
RURU_FAKE_UPDATE=1 npm run tauri dev
```

Choosing **Install and restart** on a fake update only closes the prompt. With **Settings → Home Assistant** on, the device's **Update** entity offers the same version, and **Install** there saves `full_screen: true` in `settings.json` without restarting. With **Install updates automatically** on, each check shows the installing notice and installs nothing, so the notice stays until you restart Ruru. Release builds ignore the variable.

### Installers

To build the installers for your platform:

```sh
cd src/ruru
npm run tauri build
```

### Playback on Linux

- **WebRTC:** WebKitGTK ships with it turned off, so Ruru turns it on for the main window at startup (`src-tauri/src/webview.rs`). Most distributions, Ubuntu and Debian among them, build WebKitGTK without it, so there tiles play over MSE.
- **H.264 decoder:** WebKitGTK plays only what GStreamer can decode. The `.deb` and `.rpm` recommend the package with a decoder, in `tauri.linux.conf.json`. Never move it to `depends`: the updater runs `dpkg -i`, which fails when a dependency is missing. Fedora's `gstreamer1-plugin-libav` does not decode H.264, so the `.rpm` names `gstreamer1-plugin-openh264` for Fedora and `gstreamer-plugins-bad` for openSUSE. When the webview plays no codec at all, the wall shows the command from `src-tauri/src/decoder.rs`. GStreamer looks for plugins once, so Ruru must restart after the install.
- **Never change `playbackRate`.** WebKitGTK does a flushing seek for it, which restarts the decoder and blanks or repeats frames.
- **Late frames:** a hardware H.264 decoder holds each frame back until its picture buffer is full. The player reads that depth from the stream's init segment and stays far enough behind the newest frame.
- **DMABuf sink off:** Ruru sets `WEBKIT_GST_DMABUF_SINK_DISABLED=1` before anything else starts, because that sink lets a hardware decoder reuse a frame that is still on screen ([WebKit bug 253807](https://bugs.webkit.org/show_bug.cgi?id=253807)). Set the variable yourself, such as to `0`, and Ruru leaves it alone.
- **DMABuf renderer on:** don't set `WEBKIT_DISABLE_DMABUF_RENDERER=1`. It roughly triples the web process's CPU use and stops `requestVideoFrameCallback`.
- **Frozen frames:** hardware-decoded video can draw as a transparent canvas. A tile whose picture stops then shows the owl instead of its last frame.
- **WebCodecs does not help:** it decodes on the GPU, but drawing each 1080p frame takes about 11 ms on the main thread.
- **One beat for all tiles:** WebKitGTK redraws the whole window for each new video frame, so tiles that show their frames at unrelated moments cost close to 60 redraws a second. Before it appends a frame of a steady stream, the player moves the frame's time in its fMP4 header, by less than one frame, onto a grid all tiles share (`beat.ts`). Streams of the same rate, or of rates that divide each other, then change together. A stream whose rate is slightly off, such as 29.97, moves on by a frame when it has drifted three quarters of one. The player moves a frame at most 40 ms further from the one before it, and never by more than half a frame, so a slow stream takes a few frames to get onto the grid. WebKitGTK stops at a hole of more than 83 ms in the buffered video, and drops everything up to the next keyframe after a gap of more than two frames. Uneven streams, and those slower than 5 frames a second, keep their own times.
- **No standing `requestVideoFrameCallback`:** while one is pending, WebKitGTK updates the page on every screen refresh. The player asks for one frame per tile every 5 seconds, all at once (`sampling.ts`), and works out the shown and dropped frames from `presentedFrames`.
- **Lost time:** some cameras now and then stamp a run of frames almost the same, and go2rtc squeezes a jump of more than a second, or a step back, to 1 ms. Either way the stream's own time falls behind the clock. After losing about 0.8 seconds at once, WebKitGTK's clock runs ahead of the video and it drops nearly every frame as late. It never reports a position past the last frame the decoder gave it, so the distance behind still looks right, and pausing does not move the clock. When more than half the frames miss their turn in two checks in a row, the player skips to its place, at most once a minute.
- **Joined fragments:** go2rtc sends one fragment for each frame. Once a tile plays, the player appends what arrived in the last 100 ms at once. A longer hold would eat into the reserve that late frames need.
- **Resting tiles:** over MSE, a tile nobody can see is paused after 2 seconds but stays connected. The player keeps the newest groups of pictures in memory, up to 8 MiB, appends them when the tile is seen again and seeks to near live. While it rests, arriving fragments show that the stream is healthy. WebKitGTK pauses a video that is scrolled out of view by itself, without telling the page, so a tile that did not rest would look frozen.
- **Trim to a keyframe:** WebKitGTK extends a removal up to the next keyframe, so the player only removes video before a keyframe it no longer needs.
- **Coming back after an outage:** tiles that lost the server take turns to try it at least once a second, and all reconnect as soon as one of them gets an answer (`recovery.ts`).

Once a minute the page writes a `Ruru playback` line to the journal, with numbers only (`src-tauri/src/playback.rs`). Each stream is one row: connections, pauses, skips, frames arrived, presented and dropped, then the lag in seconds, the lag in frames and the target lag in seconds.

### Ubuntu host controls

Only the `.deb` includes the user agent unit and the managed wall unit. The agent runs the packaged binary with `--host-agent` and creates no window. The managed wall waits up to 60 seconds for GNOME's Wayland display at login, then creates its window and reports readiness to systemd. `ruru.service` allows 120 seconds for that, so a cold session can finish its GTK and EGL setup.

Test on a disposable Ubuntu GNOME Wayland machine with an MQTT 5 broker, Home Assistant and synthetic Frigate streams. Check:

- **Settings → Host controls → Enable host controls**, with the wall's account (the default) and with a separate account scoped to the agent topics.
- The display state, after local input as well as after a command.
- Opening Ruru locally, a remote stop then start, and all three ways to update. The service's main PID changes once per relaunch and stays inside `ruru.service`, and CPU sampling starts over.
- Turning the feature off restores the previous service and GNOME autostart files.
- `sudo apt remove ruru` with the display off. The agent reports itself offline, turns the display on and stops. After an update or a downgrade it starts again instead, by exiting with an error, which the unit's `Restart=on-failure` picks up.

To diagnose a failure, use `systemctl --user status ruru.service ruru-host-agent.service` and the user journal.

The `.deb` also packages the reboot approval helper and its polkit action. Installing it grants no reboot permission. From a browser, `approval.rs` runs the same helper through `sudo -k -S`, in a `systemd-run` unit that Ruru ends after a minute through the unit's `cgroup.kill`, since it may not signal root's processes. The tests use a stand-in for `sudo`, so on that machine also check:

- A real approval, on a release with the C `sudo` and one with `sudo-rs`.
- An approval that hangs. Add `auth optional pam_exec.so /usr/bin/sleep 600` at the top of `/etc/pam.d/sudo`, keeping a root shell open to take it out again. After a minute the browser must say that it took too long, and `pgrep -x sudo` and `systemctl --user list-units --all 'ruru-approve-reboot-*'` must list nothing from it.
- A reboot from Home Assistant, after checking the desktop policy and an inhibitor. The boot ID changes, the agent reconnects, and one managed Ruru process starts at graphical sign-in.

### Security agent

`src-tauri/src/security/` is the opt-in security agent. The `.deb` installs `security-agent/ruru-security-agent.service`, which runs the packaged binary with `--security-agent` and creates no window. It starts with the user's systemd manager, not the graphical session, and is capped at half a core and 1 GB, with low CPU and idle disk priority. The wall only edits its files in the `security-agent` folder of Ruru's config folder, starts the unit, and reads its state from `$XDG_RUNTIME_DIR/ruru-security-agent.status`. The agent reads its files every second and follows changes. Turned off, it empties its retained topics, deletes `active` and disables its own unit. After an update replaces its program it exits with status 75, which makes systemd start the new one.

**Test**, for Gotify, the mail server and the AIs, and trying the live and report instructions on a past incident run `ruru --security-agent-test` through `systemd-run` with the same limits, as does **Test** for Home Assistant, so sending never happens in the wall. Gotify is tested from **Settings → People**. The job goes in over standard input and an answer comes back on standard output. Keep `LIMITS` in `setup.rs` the same as the unit; a test compares them.

`assess.rs` holds the AI's fixed rules, the default texts, the answer format, what counts as confirmed, and the hourly count, which the service and the one-off units share through `usage.json` and `asking.lock`. Alarm checks count in `alarm-usage.json` and take no lock, so a report being written never holds one up. `ai.rs` talks to each AI. Claude Code runs as a child of the unit, inside its limits.

`spent.rs` keeps what the AI used for each incident, in `calls.jsonl` beside its `incident.json`. Keeping it never stops, delays or changes a question, an answer, an incident or a report: `Ai::ask_within` only hands over a line before it asks and one with the tokens and cost after, also when the question is cancelled, and a thread of its own writes them in that order. The agent is the only writer, and waits up to a second for that thread when it stops.

The total is "at least" when a question was cut off, when its answer line is missing, when the AI reported only half of its usage, and when a line was torn or lost. For a lost line, the agent sets the file's permissions to `0700`, which works on a full disk and tells the app, a separate process, at once. If that fails too, it tries again with the next line and when it stops. A refused question, or one that reached nobody, counts as nothing. The first line is written with the folder, so an incident without it is from before, or was going on when Ruru was updated. Past 64 KB, the thread adds the finished questions up into one line for each purpose and model and replaces the file in one step.

OpenAI and Ollama only send the tokens of a streamed answer when `stream_options.include_usage` is set, which changes nothing the model reads. Ruru sets it for the questions it counts. An Ollama address may be another server that speaks the same language, so when it answers with HTTP 400 or 422 and names `stream_options`, Ruru asks once more without it. If that works, Ruru leaves it out for that address until it restarts.

`home.rs` follows the chosen Home Assistant entities over its WebSocket API. It uses any token Home Assistant accepts, and may never call an action. A token that is refused at sign-in is not tried again until the settings change or the agent restarts, because repeated failures could ban Ruru's address. `alarm.json` keeps the alarm's last known state, the last confirmation, what began an entry delay and when the last alarm went off, so that a restart does not lose it.

`home.rs` also finds the sensor that set off the alarm, and names one only when Home Assistant's messages prove it:

- **An automation.** Its action carries a context whose parent is the context of the change that started it, so that parent is looked up among the chosen entities' changes in the 10 minutes before the alarm. It counts only when one entity has it, leaving out a group that lists another of them. A change that itself has a parent or a user came from an action, which can have changed other entities too, so it never counts. Nor does any when the panel lists `open_sensors`: Home Assistant keeps a context on a panel for 5 seconds, also from a request Alarmo ignored.
- **Alarmo's `open_sensors` in an entry delay.** Alarmo goes to `pending` only for a sensor, so every sensor listed then has tripped, also when a shorter delay replaces the list without a new state. They set off the alarm only if it comes when `delay` runs out, within a second. Sooner, someone may have set it off by hand.
- **Alarmo's `open_sensors` without one.** Only a sensor that is new in the list counts, and only on the panel of one area, because the master panel can also show what an area still lists from failing to arm. The entity registry's unique ID, `alarmo_area_…` since Alarmo 1.10.20, tells the two apart. Ruru asks for it after it has subscribed and never waits for the answer: without one, only the name is missing.

Naming a sensor may never make an alarm silent, late or unanalysed. `alarm_is` in `agent.rs` decides that, and uses the names for nothing:

- An entry delay is the same one when Ruru saw it turn into `triggered`, or when `last_changed` or the context is the same after a gap. An alarm stays Ruru's own only through the same delay with the same `open_sensors`, and a delay that did not begin as Ruru's own never becomes it.
- After a gap, a confirmation counts only if it came before the panel changed. `alarm.json` keeps both to the microsecond. An older file has whole seconds, and when that leaves the order open, the alarm sounds.
- An alarm's message goes even when the incident cannot be saved, as on a full disk, or when an earlier message waits to be tried again. After a crash it can then go twice.
- `alarm.json` keeps the `last_changed` of the last alarm, so another one is not taken for the same.

Home Assistant sends only the parts of a context that changed. Anything else is not known, never guessed.

The names are held in `Incident.alarms`. `brief::went_off` is the only place that puts them in a message, and `alarms` in `incidents.rs` the only one that gives them to browsers, each alarm with its own time and mode. There `sensors` is `null` for not shared and empty for not known. `startedBy` says what opened the incident, from `Incident.opened_by`, so an alarm that only joined one is in `alarms` alone. The AI's questions, reports and email do not read them.

`checks.rs` decides, without a clock, network or files, what to ask the AI about and when: each camera Frigate sees something on, and a scan of several cameras after a request or an alarm. `package.rs` takes the pictures as it happens, because Frigate's recordings lag. A failed question keeps its package and is asked again with it. `agent.rs` runs up to three alarm checks at once. When the alarm goes off again while a scan for it waits for the AI, one more scan follows with new pictures.

The picture from just before the trigger has to come from the recordings. `incident.rs` asks for it when a camera joins or a request comes in, and again every 5 seconds for 30 seconds. Those tries hold up neither the first message nor the first question. In every queue the cameras in a request's `near` go first, and `checks.rs` scans them as a group of their own. If that finds nothing, and the picture from before arrives after it, they get one more question. `assess::choose` picks saved pictures only from the cameras a question is about, nearest to the request.

`report.rs` holds a report's facts, the AI's rules and answer format for it, and drops claims that cite no picture or event. It always keeps the pictures taken at a request or alarm and just before it, and picks the others from the moments in the paths `frigate.rs` reads from `/api/events`, nearest to the trigger first, and `shrink.rs` makes them smaller for the AI. `review.rs` asks the second model to correct the draft, answering only with what changes, and `diagram.rs` checks the map it draws: places on a grid of three columns, and steps whose time, place and actor the report has. `map.rs` draws it as SVG for the exported file; the browser draws its own. `reporter.rs` is the queue that gathers, writes and sends reports, without a clock, network or files. `render.rs` turns a report into Markdown, text or one HTML file, and `mail.rs` sends it. `library.rs` is what Settings does with saved reports. Each is `report.json` beside its `incident.json`; a report on recent events has no incident. Settings asks for one by leaving `recent.json`, which the agent takes, and deletes one by removing its folder, which the agent notices.

`footage.rs` keeps one video of each incident, as `footage-<number>.mp4` and its index `footage.json` beside `incident.json`. `Reels` is the queue, without files or network: which stretches of which cameras belong in it, what is still missing, and when to make a new version. `agent.rs` runs one step of it at a time, and only while there is a `remote_address`, since only a browser can play the video. `Reels::follow` takes an incident that has ended too. **Make video** leaves `videos.json` for the agent, as an answer leaves `responses.json`, and `Reels::ask` follows that incident after all others, so an alarm never waits for it. It gives up once Frigate has not answered for a minute. How it went goes to the browser through `live.json`, and is forgotten when the agent restarts.

- Frigate joins whatever recordings it has without a word about gaps, so the agent first asks `/api/<camera>/recordings` which segments there are and fetches only a stretch without one, about a minute at a time. A stretch of up to 5 minutes takes one list and up to five clips. Frigate lists segments from the whole second they start in, and adds the segment before when that ends later, so the agent asks from the end of a segment's first second, which Frigate rounds back to its start. Only the first part can start within a segment. It is placed on the clock by its end, because Frigate starts it at the key frame before the moment asked for.
- At a file it cannot read, Frigate stops and still answers with `200`. A clip more than 2 seconds shorter than its segments is therefore taken only up to where it stops. The agent asks again from there, and leaves out a segment that gives nothing. `missing` in `footage.json` says so.
- `plan()` decides what belongs in the video: 5 minutes from where a camera's stretch begins, and 5 more from each alert, alarm or request that those do not hold. A detection that became an alert over 2 minutes later counts from the start of the incident. The list gives the size of each segment, so a part that does not fit in what is left of 20 minutes or 1 GB is not fetched. After that only those moments are added. The newest parts without one make room, and alarms and requests go before alerts.
- `film.rs` reads Frigate's fragmented MP4 and writes one ordinary MP4, with the index first so that it plays from any place at once. It copies the H.264 and never encodes it again. Each camera has its own sample entry, and its parameter sets are also written before every key frame: Safari needs the first and Firefox the second, when cameras differ in size or profile. A pause of more than a second is cut to one frame.
- A new version is written once there is a quarter more to add, or twice as much once the incident is over, so a long incident is not copied over and over, and always at the end. The old file goes only once the new one is listed. A browser that still plays the old one gets a `404` and carries on in the new one from the same moment.
- `footage.json` lists the pieces with their camera, time of day and place in the video, when Frigate was tracking something in each, and the triggers.
- After a restart, a video that was not finished is made again from Frigate, and replaces the last version only when it covers at least as much of what belongs in it. Seconds that are in a video twice count once.

**Make video again** asks the same way for an incident that has a video. `replaces()` keeps the old one unless the new one covers at least as much, or everything asked for was read, and the browser then hears `kept`.

`edit.rs` asks the AI for reports for an **AI cut**, when an admin chooses it. The answer is only a list of scenes: which cameras, from when to when, and why. It is saved as `edit.json`, and no video is written. The times are times of day, so a cut still fits after the video is made again. It takes one of the hour's questions, and lets go of the turn before it asks. It is refused while an incident is open, and dropped within a second when one opens, so an alarm does not wait for it, even when both use one Ollama server.

The file holds one camera's stretches after another's, so the browser does not play it from start to end. `incidents/footage.ts` makes a `Reel` of the index, with or without the AI's scenes: every piece at its time of day, and the time without any left out. `useWallClock.ts` is the one clock that **Play all** shares with it. Each camera has its own `<video>` of the same file, at its own place in it, and the clock seeks the ones that drift and waits for the ones that are not ready. `busy.ts` takes out of the whole video's `Reel` the cameras on which nothing was tracked at that time. It never changes the clock, and `recorded` keeps every piece, so a camera someone chooses is still found. It leaves the AI's scenes alone. `WallGrid.tsx` puts the cameras where `arrange.ts` says, each in the shape of its picture, and `Footage.tsx` puts the controls on top. `quiet.ts` works out from the index which parts **Skip quiet parts** jumps over. `place.ts` decides whether the footage or the pictures show.

`spoken.rs` decides which incidents are announced in Home Assistant, and writes the message a speaker reads out. `brief.rs` writes the short Gotify messages that link to an incident. The agent uses them while its settings have a `remote_address`, which the wall writes there at startup and when Remote access is saved, with the `link_key` that alert links are made with. `incidents.rs` is what a browser does with saved incidents. An answer given there waits in `responses.json` for a running agent to take.

`src-tauri/src/people.rs` keeps the people in `people.json`, which the wall writes and the agent only reads. Until that file exists, the owner has the Gotify details older versions kept in the agent's own settings. When either can't be read, the wall saves no people until it starts again, so nothing is lost. Each message and report is queued once per person, and the agent sends one of each at a time to each of them (`post.rs`), so a server that fails delays nobody else. One that was on its way when the agent stopped is not sent again, since it may have arrived. No name may reach the AI, a message, a report or an email.

`incident.rs` holds the rules (when an incident opens, joins, sends and ends) without a clock, network or files. `agent.rs` is the loop around it, and its test runs it against a stand-in broker, Frigate, Gotify, Home Assistant, AI and mail server. To check a build by hand, use a stand-in Frigate, broker, Gotify and AI (any server that answers `/v1/chat/completions` can stand in as Ollama) with `XDG_CONFIG_HOME` set to a folder of its own. Read the journal with `journalctl --user -u ruru-security-agent.service`.

### Remote access

`src-tauri/src/remote/` serves Ruru's settings and incidents to a browser behind the user's reverse proxy.

- `server.rs` is the HTTPS server. It drops connections from any address but the proxy's, and checks the `Host`, the `Origin` and the session. A request that takes longer than 20 seconds gets a `202` with a name, and the page asks `/api/work` for its answer, since phones give up after a minute. The answer stays for 10 minutes after it was last asked for. A page that asks for the same thing again and again, such as the list of incidents, sends the stamp of the answer it has in `Ruru-Known`. When the new answer would be the same, it gets a `204` without one. The stamp is a hash of that answer alone, made after the access was checked, so it tells nobody anything new.
- `places.rs` shares out the server's connections, since they all come from the proxy and look alike. When all 320 are taken, a new one waits up to 8 seconds. A connection is a stranger's until a request on it has a session or a good alert link. There are never more than 256 of those: one more, and the one that has been quiet longest is closed, so silent or slow visitors keep nobody out. Ruru does not use the visitor's address a proxy passes on, such as `X-Forwarded-For`, since a proxy that is not set up for it lets visitors choose it.
- `auth.rs` holds the sessions, each tied to a person, and keeps the ones to remember in `remote-access/sessions.json`, as hashes. It also holds the codes that sign a device in once.
- `commands.rs` lists every command a browser may call. Anything not in its `Request` stays on Ruru's computer, so add a command there only when it is safe to run from away. A new command is for admins only, unless `allowed` lists it for others too. Those in `needs_password` run only through `/api/confirmed/<command>`, with the remote access password sent again.
- `status.rs` gathers what the tiles and problems on **Home** show.
- `files.rs` answers `/files/`, an incident's pictures, video, clips and exported report, with byte ranges.
- `clips.rs` fetches a whole clip from Frigate to the `remote-clips` folder in Ruru's cache folder first. Frigate sends a clip as it makes it and cannot start in the middle, which an iPhone needs. For 65 seconds after an event ends, `clipAddress` in `incidentData.ts` gives its clip another name every 10 seconds, so opening it again asks Frigate again, and one that plays keeps its file. Clips that new are not fetched early. The last 80 are kept, enough for two people who each play all the clips of an incident, which has up to 40 once its report is written, but only the newest ones that fit in 4 GB. One that was dropped is fetched again when it is played. The folder is emptied when the server starts.

**Play all** in the browser puts an incident's clips on one clock. `reel.ts` lays them out: which camera plays what and when, without time that no clip covers and without the same recording twice. `ClipWall.tsx` holds the clock while a camera loads or falls behind, for at most 15 seconds, so nothing is skipped and the cameras stay together.

A saved change reaches the wall as the `settings-changed` event, and a layout as `layout-changed`. `replace_layout` takes the layout the browser started from and saves nothing when the wall has another one by now, so nobody's move on the wall is undone. A settings page with several fields keeps only what was edited (`settings/edits.ts`): it follows newer settings for the rest, reads them once more just before it saves, and treats fields that belong together as one.

An alert link ends in `#` and a code, which is an HMAC of the person and the incident under the link key. Browsers send nothing after the `#`, so no proxy logs it. The agent and the wall both work the code out, so neither keeps a list, and a new remote access password makes a new key. The page sends the code once and gets a cookie for that incident alone, apart from the session cookie, so an alert link never signs anyone out. That cookie lasts 2 days, so opened alerts do not pile up in the `Cookie` header. `server.rs` checks the access again on every command, file and `/changes`.

The page is the same bundle: `main.tsx` shows `App` in Ruru's window and `browser/BrowserApp` in a browser, and `app/bridge.ts` sends commands over HTTPS there. The browser app has its own frame, `Shell.tsx`, around its pages and the same settings pages, which take `remote` there. `is_page` in `server.rs` must answer every address in `browser/address.ts` with the page, or a reload fails. In `npm run tauri dev`, the server reads the page from `dist/`, so run `npm run build` first.

To try it, run Caddy on the same computer with the example in the [remote access guide](https://kerwincarpede.github.io/ruru/guides/remote-access/), `tls internal`, and **Address** set to `https://ruru.localhost:8443`.

## Checks

Run these from `src/ruru/` before you push:

| Command | What it checks |
| --- | --- |
| `npm run lint` | ESLint and `tsc --noEmit` |
| `npm run test` | The Vitest tests |
| `npm run test:coverage` | The Vitest tests, failing below 90% of lines or 83% of branches |
| `npm run build` | The frontend type-checks and bundles |
| `cargo fmt --manifest-path src-tauri/Cargo.toml --check` | Rust formatting |
| `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings` | Rust lints, with warnings as errors |
| `cargo test --manifest-path src-tauri/Cargo.toml` | The Rust tests |

The coverage report is written to `src/ruru/coverage/`. The release scripts have their own tests; from the repository root, run `python3 -m unittest discover .github/scripts`.

## CI

[`.github/workflows/ci.yml`](../.github/workflows/ci.yml) runs on every pull request except those that change only docs (the site, `docs/` or Markdown), and never publishes anything. Release builds call it through `workflow_call` with a `version` and a draft `release_id`.

| Job | Runs on | What it does |
| --- | --- | --- |
| Checks | Ubuntu 24.04 | Everything in [Checks](#checks), with the Rust tests under `cargo llvm-cov` |
| build-route | Ubuntu 24.04 | Decides whether the Build job packages installers |
| Build | Ubuntu 24.04 | Builds the app |

Ruru ships for Linux x86_64 only, so CI tests and builds nothing else. The code for macOS and Windows stays so that Ruru still runs on a developer's computer, but only a local build checks it.

`cargo llvm-cov` is pinned in `ci.yml` and needs the `llvm-tools-preview` rustup component. It fails below 61% of lines; raise that floor as Rust code gains tests. The HTML and lcov reports for both languages are uploaded as one `coverage` artifact, even when a test or a floor fails.

On Windows, Tauri embeds the Common Controls 6 manifest only in the app, so the test executables would fail to start. `build.rs` turns that off and has the linker embed `windows-app-manifest.xml`, the same manifest, in every binary instead.

### Packaging

Ordinary pull requests link the native app with `tauri build --no-bundle` and produce no installers. [`.github/scripts/packaging_route.sh`](../.github/scripts/packaging_route.sh) switches a pull request to full packaging when it changes a packaging input:

- anything in `src/ruru/src-tauri/` outside `src/` and `tests/` (such as `tauri.conf.json`, `Cargo.toml`, icons and `build.rs`), or a binary in `src/bin/`
- `.github/scripts/` or a workflow
- a `package.json`, `package-lock.json`, `.cargo/` or `.gitattributes`

A packaging build runs `tauri-action` and uploads the `.deb`, `.rpm` and `.AppImage` as one `ruru-installers` artifact.

The AppImage finds GStreamer plugins only inside itself. Tauri's `bundleMediaFramework` copies every plugin that is installed on the build machine, so the Build job installs `gstreamer1.0-libav`, which has the H.264 decoder. The decoder also needs `libasound.so.2`, which linuxdeploy leaves out because most desktops have it, so `tauri.linux.conf.json` adds it. [`.github/scripts/check_playback.py`](../.github/scripts/check_playback.py) then starts the AppImage in an Ubuntu container without GStreamer, against a stand-in Frigate that sends a test pattern, and fails the job unless the pattern appears on the screen. A release publishes only after that. To run it yourself, with Docker and `ffmpeg` installed:

```sh
python3 .github/scripts/check_playback.py path/to/Ruru.AppImage
```

Some of the AppImage's libraries have the GNU GPL or LGPL. Before bundling, [`.github/scripts/third_party.py`](../.github/scripts/third_party.py) collects the licence of every Ubuntu package it uses, and lists each one's version with a link to its source in `usr/share/doc/ruru/third-party.md` inside the AppImage. The Build job fails when a bundled library has no licence or source link.

To force packaging for any branch, run the workflow by hand from **Actions** on GitHub, or:

```sh
gh workflow run ci.yml --ref my-branch -f package=true
```

[`.github/scripts/install_linux_deps.py`](../.github/scripts/install_linux_deps.py) downloads the Linux dependencies from the Ubuntu archive, with a time limit on each attempt and a second mirror. Downloads finish before installation, so a timeout never interrupts dpkg.

Release builds run the Build job in the `release` environment, which holds the updater signing key. It stamps the release version into `tauri.conf.json`, signs the installers for the updater and uploads them to the draft release. Other builds do not get the key.

## Docs site

The user guide at [kerwincarpede.github.io/ruru](https://kerwincarpede.github.io/ruru/) is a [Starlight](https://starlight.astro.build/) site in `src/ruru-docs/`, a workspace of the root `package.json`. Its pages are Markdown in `src/ruru-docs/src/content/docs/`, and the sidebar groups them by folder (`astro.config.mjs`). The landing page, `src/pages/index.astro`, is its own Astro page. Its wall of tiles plays CSS test patterns, never camera video. Both are always dark, like the app. They share the colours in `src/styles/tokens.css`, taken from the app's `tokens.css`, and its font, Hanken Grotesk, from npm. The build fails when the owl no longer matches the app's.

Run it from `src/ruru-docs/` (Astro needs Node 22.23.4 or later):

```sh
npm run dev      # http://localhost:4321/ruru/
npm run build    # into dist/
```

[`.github/workflows/docs.yml`](../.github/workflows/docs.yml) builds the site on pull requests that touch it, and publishes it to GitHub Pages when such a change reaches `main`. Pages must use **GitHub Actions** as its source. Changes only to the site, `docs.yml`, `docs/` or Markdown are not released as an Edge build, and CI skips them. A change to the site's dependencies also changes `package-lock.json`, which CI and the release still run for.

## Releases

Each non-docs push to `main`, such as a merged code pull request, is released as an Edge build: a [GitHub release](https://github.com/kerwincarpede/ruru/releases) of that commit, marked as a pre-release, with the `.AppImage`, `.deb` and `.rpm` attached. A Stable release is an Edge release promoted later, with the same installers (see [Promoting to Stable](#promoting-to-stable)).

`install.sh` at the repository root is the one-line installer from the README. It reads the latest Stable release from the GitHub API (or the tag in `RURU_VERSION`) and picks the installer by its file name, so renaming the installers means updating its patterns. `.github/scripts/test_install.py` runs it against stand-ins for `curl` and the package managers. Also run it in Ubuntu, Fedora and openSUSE containers after changing how it installs.

[`.github/workflows/release.yml`](../.github/workflows/release.yml) has four jobs:

| Job | What it does |
| --- | --- |
| Version | Reserves the next version and opens a draft release for it |
| CI | Runs `ci.yml` with that `version` and `release_id`: every check, and the installers uploaded into the draft |
| Publish release | Writes `latest.json`, attaches it, and publishes the draft as an Edge pre-release, which creates its tag |
| Offer on Edge | Copies `latest.json` to `edge.json` on the `updates` branch, unless a newer release got there first ([`.github/scripts/edge_manifest.py`](../.github/scripts/edge_manifest.py)). Re-run it by itself if it fails |

Only the short Version job runs one at a time (`queue: max`); two installer pipelines can run together. Every code merge keeps its release, even if a later one finishes first.

To force a bump the commits would not give, or to retry a failed release, open **Actions → Release → Run workflow**, or from a terminal:

```sh
gh workflow run release.yml -f bump=minor  # force patch, minor or major
gh run watch                               # follow it
```

A release runs only from `main`, and refuses a commit that is already released.

### Versions

Versions come from published `v*` tags and from drafts that reserve versions for builds still running. [`.github/scripts/release_version.py`](../.github/scripts/release_version.py) walks main's first-parent history from the nearest reservation, skipping docs-only commits, so each code merge takes its own version in commit order. The default `auto` bump takes the highest [Conventional Commits](https://www.conventionalcommits.org/) bump from the commit message and any commits it merges, including the subjects GitHub lists in a squash message:

| Conventional Commit marker | Bump |
| --- | --- |
| `!` after the type, or a `BREAKING CHANGE:` footer | major |
| `feat:` | minor |
| anything else | patch |

The first release takes the version in `src/ruru/src-tauri/tauri.conf.json`. CI stamps the reserved version into `tauri.conf.json` before building, so no version field is bumped by hand.

A failed run leaves a hidden draft that keeps its version. Retrying that commit with `auto` replaces the draft and keeps the version; other commits never take it. Each release is named by its version, for example `0.2.1` for the tag `v0.2.1`, and its notes open with a one-line **Edge build** paragraph.

Before publishing, the workflow cleans up GitHub's generated **What's Changed** list: it removes Conventional Commits prefixes and skips `ci`, `docs`, `chore`, `build`, `refactor`, `style` and `test` entries. Releases are immutable once published, so every asset, `latest.json` included, is attached first.

### Promoting to Stable

[`.github/workflows/promote.yml`](../.github/workflows/promote.yml) makes an Edge release the latest release, which Stable copies update to. Nothing is rebuilt. Run it from `main` with **Actions → Promote to Stable → Run workflow**, or:

```sh
gh workflow run promote.yml                  # the newest Edge release
gh workflow run promote.yml -f version=0.2.1 # a chosen one
```

It runs in the `stable` environment, which only `main` may deploy to and which waits for the owner's approval. [`.github/scripts/promote.py`](../.github/scripts/promote.py) picks the newest `v*` pre-release when no version is given, and refuses a draft or any version not newer than the current Stable release. [`.github/scripts/check_manifest.py`](../.github/scripts/check_manifest.py) checks that the release's `latest.json` has the right version and a signed HTTPS package for Linux x86_64. The workflow then drops the **Edge build** line from the notes and marks the release as the latest and no longer a pre-release.

### Updates

Installed copies update themselves with Tauri's [updater plugin](https://v2.tauri.app/plugin/updater/), driven from Rust (`src/ruru/src-tauri/src/update.rs`): `check_update` checks and keeps the update it finds, and `install_update` downloads and installs it, then restarts Ruru. The page (`src/ruru/src/app/updates.ts`) checks once at startup. A failed startup check shows nothing.

The channel is `updateChannel` in `settings.json`, `stable` or `edge`; anything else reads as Stable.

- **Stable** reads the latest release's manifest, `https://github.com/kerwincarpede/ruru/releases/latest/download/latest.json` (also `plugins.updater.endpoints` in `tauri.conf.json`).
- **Edge** reads `https://raw.githubusercontent.com/kerwincarpede/ruru/updates/edge.json`, a copy of the newest release's `latest.json`, which GitHub caches for about five minutes. Never delete the `updates` branch: Edge copies can't check for updates without it.

Neither uses GitHub's API, whose hourly limit is shared by everything on the same network. Only a newer version counts as an update, so a copy moved from Edge back to Stable keeps its version until Stable passes it. Switching channel (`set_update_channel`) forgets the update the old channel offered, and `install_update` refuses an update found on a channel that is no longer picked.

**Install updates automatically** (`autoUpdate` in `settings.json`, off by default) hands updates to Rust. `start_auto_updates` runs a thread that checks at startup, every 6 hours (`AUTO_CHECK_INTERVAL`) and whenever the setting is turned on, and the page skips its own startup check. A failed install waits for the next check.

Every install, whoever started it, takes the pending update, so the same one is never installed twice, and a failed install stays pending. As it goes it emits `update-status`, which the page shows as a notice: `{"state": "downloading", "version", "percent"}` (`percent` is null until the size is known), then `{"state": "installing", "version"}`, or `{"state": "failed", "version", "message", "automatic"}`.

A release builds the update packages because CI turns on `bundle.createUpdaterArtifacts` when it stamps the version: the installers themselves, each with a `.sig`. The publish job writes `latest.json` from those signatures ([`.github/scripts/updater_manifest.py`](../.github/scripts/updater_manifest.py)) and refuses to publish a release without a signed Linux x86_64 package.

### Signing

Releases run in the `release` environment, which only `main` may deploy to. Its secrets:

| Secret | What it is |
| --- | --- |
| `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | The updater key. The updater accepts only packages signed with it; its public half is `plugins.updater.pubkey` in `tauri.conf.json` |
| `MACOS_CERTIFICATE`, `MACOS_CERTIFICATE_PASSWORD` | The "Ruru Self-Signed Code Signing" certificate, a base64 `.p12`, and its password. Nothing uses it while Ruru has no macOS release |

Pull request builds get neither, so they make no update packages.

The certificate signed the macOS releases, so each one kept the permissions and keychain access of the last. It was made once with [`.github/scripts/make_macos_signing_cert.sh`](../.github/scripts/make_macos_signing_cert.sh), is valid for 20 years, and is kept in case those releases return.

**Never regenerate either one.** A new updater key strands every installed copy, which then has to be updated by hand; a new certificate makes macOS treat Ruru as a new app. The owner keeps the backups in `~/.ruru-signing/`: `updater.key`, `updater.key.pub` and `updater.password` for the updater key, and `ruru-signing.p12`, `ruru-signing.password` and `cert.pem` for the certificate.
