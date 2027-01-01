<div align="center">

# Ruru

### Eyes on every camera.

**A fast, free, low-latency camera wall for [Frigate](https://frigate.video/), on Linux.**<br>
Point it at your Frigate server, and every camera is live on one screen, laid out how you want.

<a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue"></a>

**[Read the Ruru guide →](https://kerwincarpede.github.io/ruru/)**

</div>

---

Watching all your cameras at once, live, on a spare monitor or a wall display, shouldn't mean a browser tab full of lagging tiles. Ruru is a desktop app built for that one job:

- **Synced from Frigate:** enter your Frigate address once. There are no stream URLs to copy, and a camera you add to Frigate shows up in Ruru.
- **Live, with little delay:** video plays straight from Frigate's own restreamer (go2rtc), over WebRTC or MSE. Ruru never copies or re-encodes it.
- **Your layout:** drag and resize tiles until the wall looks right. Ruru remembers it.
- **Always on:** Ruru runs full screen, reconnects on its own when a camera or the network drops, and is light enough to leave running all day.
- **More when you want it:** show Frigate's motion and alerts on the tiles, control the wall from [Home Assistant](https://kerwincarpede.github.io/ruru/guides/home-assistant/), and on Ubuntu get told about incidents by a [security agent](https://kerwincarpede.github.io/ruru/guides/security-agent/). With [remote access](https://kerwincarpede.github.io/ruru/guides/remote-access/), everyone at home can open them on their own phone, each with their own access. All of it is off until you turn it on. The security agent needs Ruru 0.17.3 or newer, and remote access 0.18.0 or newer. If yours is older, the [Edge channel](https://kerwincarpede.github.io/ruru/get-started/updates/) can have a newer one.

Ruru is named after the ruru, the morepork: a small New Zealand owl that keeps watch through the night.

## Install

Ruru runs on Linux x86_64. Install the latest release with one command:

```sh
curl -fsSL https://raw.githubusercontent.com/kerwincarpede/ruru/main/install.sh | sh
```

It uses the `.deb` on Debian and Ubuntu, the `.rpm` on Fedora and openSUSE, and the `.AppImage` anywhere else. You can also download any of them from the [latest release](https://github.com/kerwincarpede/ruru/releases/latest). [Install Ruru](https://kerwincarpede.github.io/ruru/get-started/install/) has the script's options.

Ruru checks for a newer release when it starts and asks before installing it. To get every change as soon as it's built, or to install updates without being asked, see [Updates](https://kerwincarpede.github.io/ruru/get-started/updates/).

## Get started

1. Open Ruru and choose **Connect to Frigate**.
2. Enter the address you open Frigate at, such as `http://frigate.local:5000`, choose **Test connection** to check it, then **Save**.
3. Every camera appears on the wall and plays live. Choose **Edit layout** to arrange them.

Ruru connects to Frigate's unauthenticated port, usually 5000. Logging in to Frigate's port 8971 is not supported yet.

## Privacy

No analytics, no telemetry, no cloud account. Ruru talks to your Frigate server and checks GitHub for updates. It talks to anything else, such as your MQTT broker or the AI you choose for the security agent, only when you turn that on. [How it works and privacy](https://kerwincarpede.github.io/ruru/reference/privacy/) lists every connection.

## Documentation

| | |
| --- | --- |
| 📘 [Get started](https://kerwincarpede.github.io/ruru/get-started/) | Install Ruru and connect it to Frigate |
| 🧱 [The wall](https://kerwincarpede.github.io/ruru/wall/) | Watch, arrange and choose streams |
| 🏠 [Home Assistant](https://kerwincarpede.github.io/ruru/guides/home-assistant/) | Show and control the wall in Home Assistant as a device |
| 🛡️ [Security agent](https://kerwincarpede.github.io/ruru/guides/security-agent/) | Get a picture and updates on your phone during an incident, then a report |
| 🌐 [Remote access](https://kerwincarpede.github.io/ruru/guides/remote-access/) | Watch each incident as one video and change settings from a browser, through your own reverse proxy |
| ⌨️ [Keyboard shortcuts](https://kerwincarpede.github.io/ruru/reference/keyboard-shortcuts/) | Every key |
| 🛟 [Troubleshooting](https://kerwincarpede.github.io/ruru/reference/troubleshooting/) | Fixes for the most common problems |
| 🛠️ [Developing Ruru](docs/development.md) | Build from source, run the checks, and contribute |

## Inspiration

Ruru is inspired by [CCTV Viewer](https://github.com/iEvgeny/cctv-viewer), a simple Qt app for watching many RTSP streams at once. Ruru takes the same idea and builds it around Frigate, so your cameras are found for you.

## Contributing

Ideas and bug reports are welcome. [Open an issue](https://github.com/kerwincarpede/ruru/issues) to get started.

## License

[MIT](LICENSE).
