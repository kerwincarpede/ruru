---
title: Settings
description: Every Ruru setting, and where Ruru keeps them on your computer.
sidebar:
  order: 2
---

Open **Settings** from the gear at the top right, with `Ctrl+,`, or by right-clicking the wall and choosing **Settings…**.

The pages are in a list beside the open one. On a phone, in a browser, the list comes first. Once you change something, a bar at the bottom offers **Save**. Beside it, **Cancel** closes Settings without saving, and **Discard** in a browser puts the page back as it was. Ruru asks before you leave a page with changes you didn't save.

**Save** changes only what you changed on the page. What someone else, a browser or Home Assistant changed in the meantime stays. If you both changed the same setting, the last **Save** wins. Settings that belong together, such as a server and its account, are saved as one, so Ruru can ask for a password again when the server was changed somewhere else.

## Security agent

Only in Ubuntu's `.deb`. See [Security agent](/ruru/guides/security-agent/). **Save** saves your changes in every part of the page.

**Turn on the security agent** runs the service that sends a picture and updates during an incident. It is off until you turn it on.

### Looks while it happens

| Setting | What it does |
| --- | --- |
| **AI** | Who assesses incidents: **None** (the default), **Ollama**, **OpenRouter**, **OpenAI** or **Claude Code**. Below it are its **Model**, which is a list for **Claude Code**, and its **Ollama URL**, **API key** or **Claude Code token**. Leave a saved key empty to keep it. |
| **Test** | Sends that AI a drawn picture and shows its answer. |

### Reports

| Setting | What it does |
| --- | --- |
| **AI for reports** | **Same as above** (the default), or another AI with its own model and key. |
| **Have a second AI check each report** | Has another model of the same AI provider correct the report and draw what happened. It is one more question for each report. On by default with **Claude Code**. |
| **Reviewer model** | The model that checks. It uses the address and key of the AI for reports, and goes back to the default when you choose another provider. |

### Your home and pictures

| Setting | What it does |
| --- | --- |
| **What is normal at home** | What should not worry the AI. **Restore default** brings Ruru's own text back. |
| **Seconds before the trigger** | How long before an alert, an alarm or a request the agent also takes a picture, from Frigate's recording, and where the incident's video starts, from 0 to 60 seconds. 5 by default. With 0 it takes no such picture, and the video starts at the trigger. |
| **Days to keep** | How long incidents, with their pictures and videos, and reports stay on this computer, from 1 to 365 days. 30 by default. |

### More

What you set once is under **More**, in parts that you open one at a time. Each says in a line how it is set.

**What to watch:**

| Setting | What it does |
| --- | --- |
| **Incident analysis** | Starts an incident when Frigate reports one. Turned off, only requests run, and checks for the alarm while it is on. Home Assistant's **Incident analysis** switch changes it too. |
| **Start on** | Which of Frigate's reviews start an incident: **Alerts** (ticked by default), which Frigate finds important, **Detections**, which are the rest, or both for everything. |
| **Cameras** | **All cameras**, or the ones you tick. |

**Home Assistant and the alarm:**

| Setting | What it does |
| --- | --- |
| **Home Assistant address** | Where Ruru reads your sensors, such as `http://homeassistant.local:8123`. Empty for none. |
| **Home Assistant token** | A [long-lived access token](/ruru/guides/security-agent/#let-it-see-your-sensors). Leave it empty to keep the saved one. A new address needs it again. |
| **Test** | Connects and lists your entities. |
| **Sensors** | The entities Ruru follows and tells the AI about. Tick those that can set off your alarm, so Ruru can [say which one did](/ruru/guides/security-agent/#which-sensor-set-off-the-alarm). **Find an entity** searches them. |
| **Alarm** | While it is on, the AI [checks the cameras](/ruru/guides/security-agent/#check-the-cameras-for-your-alarm) more often, and can turn **Threat detected** on, also with **Incident analysis** off. |
| **Alarm cameras** | **All cameras**, or the ones you tick. The line below counts the last hour's checks. |

**Alerts and reports:**

| Setting | What it does |
| --- | --- |
| **Link address** | Where your phone reaches this computer for the pictures in Gotify messages, such as `http://192.168.1.10:8790`. Empty for messages without pictures. With [remote access](/ruru/guides/remote-access/) on, messages also open the incident in a browser. Whose Gotify gets them is in [**People**](#people). |
| **Send reports to** | **Gotify** and **Home Assistant** (both on by default), and **Email**. |
| **Mail server**, **Port**, **Encryption**, **Mail username**, **Mail password**, **From** and **To** | How reports are emailed. Leave the password empty to keep the saved one. A new server, port, encryption or username needs it again. **Test** sends a test email. |

**What the AI is told:**

| Setting | What it does |
| --- | --- |
| **Live assessment instructions** | How the AI judges a threat. **Restore default** works here too. |
| **Try on a past incident** | Asks about a saved incident again with what is on the page, beside the saved answer. It sends no messages. |
| **Report instructions** | What a report covers and how. **Restore default** works here too. |
| **Try on a saved report** | Writes a saved report again with what is on the page, beside the saved one. It sends nothing. |

**Saved reports:**

| Setting | What it does |
| --- | --- |
| **The list** | The newest five, or all of them with **Show all**. Each has **Open**, **Export as HTML** (to your Downloads folder; **Download** in a browser) and **Delete**. |
| **Make one now** | **Analyse recent events** writes a report on the **Cameras to analyse**, for the **Last minutes** you enter (1 to 60). |

**What is sent where** lists what each service gets.

## People

Who may open Ruru in a browser, and where their alerts go. Choose a name for **Edit**, their devices and, for everyone but the owner, **Remove**.

| Setting | What it does |
| --- | --- |
| **Add a person** | Adds someone, up to 16 people with the owner. |
| **Name** | Shown in Ruru, up to 40 characters. When this person's Gotify fails, **Agent fault** also gives Home Assistant their name. |
| **Access** | **Incidents only** (the default) or **Admin**. The owner is always an admin. |
| **Gotify URL** and **Application token** | Where this person's alerts and reports go, in Ubuntu's `.deb` only. Leave the URL empty to send them none. Leave the token empty to keep the saved one. A new URL needs the token again. |
| **Test** | Sends a test message to that Gotify, and says whether it worked. |
| **Add a device** | Shows a QR code and link that sign one device in as this person, once, within 10 minutes. Needs remote access on. |
| **Sign out** | Signs one of their devices out. |

In a browser, saving or removing a person and adding a device need the remote access password. See [Add people and their devices](/ruru/guides/remote-access/#add-people-and-their-devices) and [Send alerts to several people](/ruru/guides/security-agent/#send-alerts-to-several-people).

## Home Assistant

| Setting | What it does |
| --- | --- |
| **Connect to Home Assistant** | Connects Ruru to the MQTT broker below. Off until you turn it on. |
| **Broker** and **Port** | The MQTT broker Home Assistant uses, such as `homeassistant.local`, on port 1883 (8883 with TLS). |
| **Use TLS** | Connects over TLS and checks the broker's certificate against the ones your computer trusts. |
| **Username** and **Password** | The broker login. Leave the password empty to keep the saved one. To remove the saved password, clear the username and save. |
| **Discovery prefix** | Where Home Assistant looks for new devices. Usually `homeassistant`. |
| **Frigate prefix** | The topic prefix set in Frigate's `mqtt` settings. Usually `frigate`. |
| **Test connection** | Connects to the broker once, and says whether it worked. |

Choose **Save** to connect, or to disconnect when **Connect to Home Assistant** is off. See [Home Assistant](/ruru/guides/home-assistant/).

## Frigate

| Setting | What it does |
| --- | --- |
| **Frigate URL** | The address you open Frigate at, on its unauthenticated port (usually 5000), such as `http://frigate.local:5000`. |
| **Test connection** | Checks the address, and shows the Frigate version and how many cameras it has. |

Choose **Save** to use the address. See [Connect to Frigate](/ruru/get-started/connect/).

## Appearance

| Setting | What it does |
| --- | --- |
| **Show activity** | Shows Frigate's motion, objects and alerts on each tile. On by default. Also in the wall's right-click menu. |
| **Activity style** | How a tile is marked for motion and alerts: **Outline between tiles** (the default), **Thin outline**, **Corner marks**, **Top edge** or **Name only**. See [Activity on the tiles](/ruru/guides/home-assistant/#activity-on-the-tiles). |
| **Show stream info** | Shows playback details on each tile. Also in the tile’s right-click menu. See [Stream info](/ruru/wall/streams/#stream-info). |
| **Use main stream for enlarged cameras** | Plays the main stream while a camera is maximised, a hero or a priority takeover. On by default. See [Main and sub streams](/ruru/wall/streams/#main-and-sub-streams). |
| **Dynamic wall** | Shows busy cameras large above the rest while Frigate sees objects. Off by default. The preview shows how it looks at your wall's size. Home Assistant's **Dynamic wall** switch changes it too. See [Dynamic wall](/ruru/wall/watch/#dynamic-wall). |
| **First hero slot**, **Second hero slot** | **Automatic**, or two tiles of your layout that busy cameras swap into. Saved for each Frigate server. |
| **Hero objects** | The objects Frigate tracks on your wall's cameras. Untick one, such as a dog, so it no longer makes a camera a hero. All are ticked by default. Saved for each Frigate server. |
| **Priority cameras** | Cameras that fill the wall while Frigate sees a person there. Press `Esc` to go back. Saved for each Frigate server. |

Choose **Save** to apply these settings. Activity on the tiles and the Dynamic wall need the MQTT broker in **Settings → Home Assistant**. Ruru is always dark.

## Remote access

| Setting | What it does |
| --- | --- |
| **Change settings from a browser** | Lets a browser change Ruru's settings, arrange the wall and open the security agent's incidents, through your reverse proxy. Off until you turn it on. |
| **Address** | The `https://` address your proxy gives Ruru, such as `https://ruru.example.net`. |
| **Password** | What signs a browser in as the owner, at least 12 characters. Leave it empty to keep the saved one. |
| **Allowed proxy** | The proxy's IP address, the only one Ruru takes connections from. `127.0.0.1` when it runs on this computer. |
| **Port** | Where Ruru listens for the proxy. 8791 by default. |
| **Certificate** | What the proxy must trust, for the name `ruru.internal`. Shown once remote access has been turned on. |

A new password signs everyone out, and stops every alert link and unused device code. Turning remote access off signs everyone out too. A browser asks for the password again before it saves these settings. The signed-in browsers are in [**People**](#people). A wrong address, port or proxy can only be put right on Ruru's computer. See [Remote access](/ruru/guides/remote-access/).

## Host controls

Only in Ubuntu's `.deb`, on a GNOME Wayland desktop. See [Ubuntu host controls](/ruru/guides/home-assistant/#ubuntu-host-controls).

| Setting | What it does |
| --- | --- |
| **Enable host controls** | Lets Home Assistant control the display and Ruru while the wall is closed. It shows the settings below. |
| **Use Ruru’s Home Assistant account** | On by default. Turn it off to enter a **Host controls MQTT username** and **Host controls MQTT password**. |
| **Test host controls connection** | Connects to the broker once, and says whether it worked. |
| **Let Ruru manage its user service** | Allows Ruru to change how it starts. **Enable and restart Ruru** needs it. |
| **Enable host reboot** | Adds **Reboot host** to Home Assistant, once host controls are connected. See [Reboot the Ubuntu host](/ruru/guides/home-assistant/#reboot-the-ubuntu-host). |
| **Disable host controls** | Stops them and restores how Ruru started before. |

## Updates

| Setting | What it does |
| --- | --- |
| **Update channel** | **Stable** or **Edge**. See [Updates](/ruru/get-started/updates/). |
| **Install updates automatically** | Off by default. When on, Ruru checks at startup and every 6 hours, then installs a newer version and restarts without asking. See [Automatic updates](/ruru/get-started/updates/#automatic-updates). |
| **Check for updates** | Checks the channel now. When there is a newer version, the button becomes **Install and restart**. |

Changes on this page save as you make them.

## On the wall

These are set on the wall itself and remembered for next time:

- **Lock to 16:9**, **Fit to window**, **Show stream info** and **Show activity**. See [Arrange the wall](/ruru/wall/arrange/), [Stream info](/ruru/wall/streams/#stream-info) and [Activity on the tiles](/ruru/guides/home-assistant/#activity-on-the-tiles).
- Each tile's position, size and stream choice, and which cameras are hidden, saved for each Frigate server.
- Whether Ruru was full screen.

## Where settings are kept

Ruru saves everything but the people and the security agent's settings in `settings.json` in its config folder, `~/.config/com.kerwincarpede.ruru/`. Only your desktop account can read the file. Quit Ruru before you change it. If Ruru [can't read it](/ruru/reference/troubleshooting/#ruru-says-it-cant-read-its-settings) afterwards, it says so and leaves the file alone.

The MQTT broker password is kept in your computer's keychain, through the Secret Service (such as GNOME Keyring). When there is no keychain Ruru can use, including a locked one that would ask for its password, the password goes in `settings.json`, and **Settings → Home Assistant** says so.

The remote access password is kept in `settings.json` as a salted hash, which can't be turned back into the password. Its certificate and private key are in the `remote-access` folder beside it. So is `sessions.json`, with the browsers that stay signed in: whose each is, a name such as "Safari on iPhone", when it was last used and when it ends, and a hash of its session, which can't be used to sign in. The key that alert links are made with is there too.

People, with their access, Gotify URLs and tokens, are in `people.json` beside `settings.json`, in a file only your desktop account can read.

The security agent keeps its settings, a copy of the broker password, the AIs' keys, the mail password, the Home Assistant token, the alarm's last known state and the sensor that began its entry delay, and its incidents and reports in the `security-agent` folder beside `settings.json`, in files only your desktop account can read.

To start again from **Connect to Frigate**, quit Ruru and delete `settings.json`.
