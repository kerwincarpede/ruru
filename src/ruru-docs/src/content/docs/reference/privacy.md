---
title: How it works and privacy
description: What Ruru talks to, how video reaches the screen, and what it never sends.
sidebar:
  label: How it works and privacy
  order: 4
---

Ruru is a [Tauri](https://tauri.app/) desktop app: a Rust backend and a React and TypeScript interface.

## What Ruru talks to

Only these places:

1. **Your Frigate server**, at the address you enter.
2. **GitHub**, to check for a newer release of Ruru on your update channel: at startup, when you ask, when you switch channel, every 6 hours with **Install updates automatically** on, while you look at **Home** in a browser through remote access, at most every 10 minutes, and every 6 hours while Ruru is connected to Home Assistant, and when **Check for updates** is pressed there.
3. **Your MQTT broker**, only if you turn on **Connect to Home Assistant** in **Settings → Home Assistant**. Ruru connects to the broker you enter and nowhere else. See [Home Assistant](/ruru/guides/home-assistant/).
4. **Each person's Gotify server**, only if you turn on the [security agent](/ruru/guides/security-agent/) and enter its address in **Settings → People**.
5. **The AI you choose**, only if you choose one for the security agent: your Ollama server, OpenRouter, OpenAI, or Anthropic through Claude Code. See [What each AI gets](/ruru/guides/security-agent/#what-each-ai-gets).
6. **Your mail server**, only if you turn on emailed reports for the security agent.
7. **Your Home Assistant**, only if you enter its address and a token for the security agent and choose entities. Ruru only reads the ones you choose, and what kind of panel your alarm is. See [Let it see your sensors](/ruru/guides/security-agent/#let-it-see-your-sensors).

Ruru also takes connections only if you turn on [remote access](/ruru/guides/remote-access/), and then only from the reverse proxy you name, or if you give the security agent a link address.

No analytics, no telemetry, no cloud account.

## How it works

- **Discovery:** the backend reads your cameras and their streams from Frigate's HTTP API (`/api/version`, `/api/config` and `/api/go2rtc/streams`) when Ruru starts and whenever its window comes back into focus.
- **Playback:** each tile connects to the camera's stream on Frigate's go2rtc restreamer over WebRTC, the same path Frigate's own live view uses, and falls back to MSE. It shows the camera's latest snapshot until the video starts, reconnects on its own, and stops while the window is hidden.
- **Live video stays between Frigate and the screen:** it goes from Frigate to the tile without passing through Ruru's backend. Ruru never records, copies or re-encodes it.
- **Home Assistant:** over MQTT, Ruru publishes its version, the maximised camera, whether it is full screen and shown, whether each camera's tile has a problem, and the installed and newest versions. It takes commands from Home Assistant to maximise a camera, restore the wall, change full screen, stop or start the streams, turn the display off or on, and install an update. The wall sends no video or snapshots. On the same broker it asks Frigate for its cameras' activity, with `<frigate prefix>/onConnect`, and reads Frigate's motion, object and review topics to draw activity on the tiles. It does not read Frigate's snapshots.
- **Security agent:** when you turn it on in Ubuntu's `.deb`, a service apart from the wall asks Frigate which alerts are still going on when its checks begin or a connection is back, reads pictures from Frigate during an incident, and after it the events, and the path and a close-up of what Frigate followed. While remote access is on, it also copies Frigate's recordings of the incident and joins them into one video, which stays on your computer. It does the same for an older incident when an admin chooses **Make video**, and once more with **Make video again**. The video never goes to an AI, a message, a report or email. It publishes the newest picture and the incident's state to your MQTT broker, and sends messages to the Gotify server of each person you entered one for. When remote access is on, they link to its address, with a code that opens only that incident until 24 hours after it ends. With a link address set, it serves those pictures over plain HTTP on that port, at links that cannot be guessed and stop working after 7 days. If you choose an AI, it sends that AI [pictures and close-ups](/ruru/guides/security-agent/#what-each-ai-gets), the incident's details and the instructions you wrote, at most 30 times an hour, and 60 more while your alarm is on. If you connect Home Assistant to it, the agent follows the entities you choose, never controls anything, and gives the AI their changes and states, with people as home or away and never by name. When the alarm goes off, the [name of the sensor that set it off](/ruru/guides/security-agent/#which-sensor-set-off-the-alarm) goes into the Gotify message, but not to the AI or into reports and email. A report on each incident goes to those Gotify servers and your MQTT broker unless you untick them, and by email through your own mail server only if you turn that on. The AI that writes it gets up to 28 pictures, the events and paths, those changes, the most serious live assessment, your responses and your instructions. If a second model checks the report, which is on to begin with for Claude Code, the same AI company or server gets all of that again, with the draft. When an admin chooses **Make AI cut**, the AI for reports gets those same details and pictures once more, with when each camera recorded and when Frigate was tracking something, to choose the parts of the video to show. The names in **Settings → People** never go to the AI, or into messages, reports or email. When someone's Gotify fails, though, **Agent fault** gives Home Assistant their name, through your MQTT broker. Incidents, with their videos, and reports stay on your computer for 30 days, or the days you choose, in files only your desktop account can read. All the videos together take at most 20 GB: the oldest go first.
- **Remote access:** when you turn it on, Ruru serves its settings and incident pages over HTTPS to the reverse proxy you name and refuses every other computer. A browser signs in with the remote access password, or once with a code from **Settings → People**. An admin's browser gets the settings, the wall's layout, the names of your cameras, how Ruru is doing, and the people with their Gotify URLs and signed-in browsers, never live video, saved passwords or tokens. With the security agent, it also gets whether your alarm is on, which of the doors and windows you chose are open and since when, the saved incidents with their pictures and videos, which sensor set off the alarm and how the alarm was set, the AI's answers, reports, the names of those who answered, when Frigate was tracking something in each video, and the tokens and cost of the AI for each. A person with **Incidents only** gets just the incidents, and an alert link just its own, both without the cost. Codes are not in the part of an address that a browser sends, so your proxy does not log them, and Ruru draws the QR code itself. An incident's video comes from Ruru's computer. When you play an original clip, Ruru fetches that part of Frigate's recording, the next two while clips play one after another, and all of an incident's clips when you play them together. It keeps up to 80 such clips, and at most 4 GB, in its cache folder, in files only your desktop account can read, and deletes them when newer ones replace them or remote access restarts. To approve reboot from a browser you enter the password of Ruru's account on its computer. It goes through your proxy to Ruru, which hands it to Ubuntu's `sudo` once and never saves or logs it.
- **Settings:** the Frigate address, full screen, the wall options, the update channel, whether updates install automatically, the Home Assistant connection, and each server's tile positions and sizes are saved in `settings.json` on your computer. The broker password goes in your computer's keychain, or in `settings.json` when there is no keychain Ruru can use. See [Settings](/ruru/reference/settings/#where-settings-are-kept).

## Open source

Ruru is free and MIT licensed. Read the code on [GitHub](https://github.com/kerwincarpede/ruru).

The AppImage also contains libraries from Ubuntu, such as the ones that decode video. They keep their own licences, and some, such as FFmpeg and x264, are under the GNU GPL. To read the licences, and the list of every library with its version and a link to its source code, unpack them from the AppImage:

```sh
./Ruru_*.AppImage --appimage-extract 'usr/share/doc/*'
./Ruru_*.AppImage --appimage-extract 'usr/share/common-licenses/*'
```

The list is `squashfs-root/usr/share/doc/ruru/third-party.md`.
