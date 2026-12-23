---
title: Remote access
description: Change Ruru's settings, arrange the wall and look at incidents from a browser on another computer or your phone, through your own reverse proxy.
sidebar:
  order: 4
---

Ruru often runs on a wall display without a keyboard. Remote access opens its settings, the wall's layout and the security agent's incidents in a browser on another computer or your phone. It is off until you turn it on.

In the browser, **Home** says whether everything is well, **Wall** arranges the cameras, and **Settings** has every page of Ruru's settings. The wall follows a saved change at once. With Ubuntu's `.deb`, the settings include the [security agent](/ruru/guides/security-agent/) and [host controls](/ruru/guides/home-assistant/#ubuntu-host-controls), and **Incidents** shows what the agent saved. The browser never shows your cameras live. Its pages are always dark, whatever you choose in **Settings → Appearance** for the wall.

## Before you start

You need a reverse proxy, such as [Caddy](https://caddyserver.com/), that gives Ruru an `https://` address your browser trusts. Ruru has no address of its own to open: it answers only the proxy.

```
your browser → HTTPS → your proxy → HTTPS → Ruru
```

Keep the address on your home network or VPN. Don't open it to the internet.

## Turn it on

1. On Ruru's computer, open **Settings → Remote access** and tick **Change settings from a browser**.
2. In **Address**, enter the address you will open, such as `https://ruru.example.net`. Ruru refuses requests for any other.
3. Choose a **Password** of at least 12 characters.
4. In **Allowed proxy**, enter the proxy's IP address. Ruru refuses connections from every other computer. Use `127.0.0.1` when the proxy runs on Ruru's computer; Ruru then keeps the port off the network.
5. Choose **Save**. Ruru makes a certificate and shows it on the page, with the file it is in.

If Ruru's computer has a firewall, let the proxy reach the **Port**, 8791 unless you change it.

## Set up Caddy

Copy the certificate to a file Caddy can read, such as `/etc/caddy/trust/ruru.pem`, and add the site. This example is for Ruru at `192.168.1.20`:

```text
ruru.example.net {
	reverse_proxy https://192.168.1.20:8791 {
		header_up Host {host}
		transport http {
			tls_server_name ruru.internal
			tls_trust_pool file /etc/caddy/trust/ruru.pem
		}
	}
}
```

The certificate is always for the name `ruru.internal`, whatever your address is. It keeps the connection between Caddy and Ruru encrypted, so your passwords never cross your network in the clear. Copy only `certificate.pem`; `key.pem` beside it is private and stays where it is.

With another proxy, do the same: pass on the `Host` header, connect to Ruru over HTTPS, trust that certificate, and check it for `ruru.internal`. An open page keeps one request to `/changes` going, so that it hears of news at once. A proxy that holds back or ends long answers only makes the page a few seconds slower.

## Use it

Open the address and enter the password. That signs the browser in as you, the owner. To let someone else in, or to skip typing the password on a phone, [add a device](#add-people-and-their-devices). Ruru opens at **Home**. On a phone, choose a page from **Settings**; on a computer, the pages stay beside the open one. Each page has its own address, such as `https://ruru.example.net/settings/appearance`, so you can bookmark it. If you need to sign in first, it opens afterwards.

After 5 wrong passwords, signing in pauses for a minute.

### See how Ruru is doing

With the security agent on, **Home** starts with the state of your home: **Something is happening now**, how many things need you, or **All quiet**. Below that is the incident that matters most, with what else waits for your answer below or beside it. An incident that already has an answer stays there too until it is over. Then come the last 24 hours and the incidents you already answered. You can [answer from there](#answer-incidents).

**Status**, at the bottom, opens the state of each part of Ruru. When something is wrong, Home lists it further up and marks that line red. The heading says **Ruru needs attention**, unless an incident needs you more:

- **Frigate** is there only when it can't be reached or isn't set up.
- **Wall** says how long Ruru has been running, or that its streams are stopped or its window is hidden.
- **Security agent** and **Home Assistant** say whether they are on and connected. While the security agent is off, the heading says **Nobody is watching**.
- A camera is there from when its tile can't play until its video is back. After that, the line says how often it reconnected today. Ruru forgets this when it restarts.
- The last line is Ruru's version, and whether there is an update. **Home** checks for one when you open it and every 10 minutes while you look at it.

### Arrange the wall

**Wall** shows your cameras as named boxes, where they are on the wall, each with its place and width. Drag a box onto another and the two change places and sizes, while the rest stay put. An empty place, or **Move to the bottom**, takes the box there. A dashed outline shows where it will go, and `Esc` puts it back. Drag a box's corner to resize it. The wall only follows when you choose **Save to wall**.

On a touch screen, hold a box until it lifts, then drag it. Tap a box to show the corner that resizes it.

- **Undo** takes back one step at a time, until you save. If you open another page before that, Ruru asks first.
- **−** and **+** make the chosen camera smaller or larger, and **Hide** takes it off the wall. Hidden cameras are listed below the wall. Choose one, such as **Show Porch**, to put it back.
- **On a keyboard**, press `Tab` to choose a box, the arrow keys to move it, `Shift` with the arrow keys to resize it, and `Delete` to hide it.

If someone changed the layout on the wall after you opened the page, Ruru asks before it saves. **Replace it** saves yours, and **Use the wall’s layout** drops your changes.

Under **Display**, **Dynamic wall**, **Keep tiles 16:9**, **Fit to window** and **Full screen** change the wall straight away. **Keep tiles 16:9** is **Lock to 16:9** on the wall.

### Look at incidents

With the [security agent](/ruru/guides/security-agent/) on, **Incidents** lists what it saved, newest first. Search it, show only those with **No answer yet**, or narrow it by threat, camera and date. On a phone, threat, camera and date are under **Filters**. The small chart shows the week: choose a day in it to see only that day. Three or more harmless incidents in a row that were all fine fold into one line, which you can open.

While you scroll, a new incident does not move the list. A button at the top names it, and shows it when you choose it.

#### Answer incidents

**All fine** and **Real concern** are beside each incident without an answer, on **Home** and in the list. On a phone, you can also swipe a row to the right for **All fine**.

- For a high threat, Ruru asks **Mark a high threat as fine?** first, also after a swipe and on the incident’s own page. Choose **Yes, all fine** or **Cancel**.
- **Undo** is there for 10 seconds, and `Ctrl+Z` does the same. Ruru saves the answer after that, or at once when you leave the page. If it can't be saved, the page says so and offers **Try again**.
- **Review** shows the incidents that are over, have no answer, and that the AI judged no threat or low. Untick any you want to look at first, then mark the rest all fine together. It never includes one that is medium, high, not assessed or still going on.

#### Open an incident

You can open an incident while it is still going on. The page says what Ruru is doing, such as getting pictures or writing the report, and new pictures, events, assessments and each finished sentence of the report appear as they come.

An incident starts with what happened, how serious it is and its main picture, and asks **Was this all fine?**, or **Is this fine?** while it is still going on. Below the summary, **Report** shows:

- **How it happened**, for incidents where a second AI checked the report: a map of the places seen from above, with a numbered line for the way each person, animal or vehicle went. A dashed line was worked out and not on camera. Choose a step to see its picture, or **Walk through it** to go through them in order. You can pause it, or go back and forward a step at a time. On a phone, **How it happened** beside **Report** and **Timeline** starts it straight away.
- **What the cameras recorded**, **What it probably means** and what is **Not certain**.
- Which AI wrote the report, which one checked it, and what the check corrected.

The small numbered marks after a statement are the pictures and events it is based on. Choose one to see it.

**Timeline** lists everything in order. Below it, an admin sees [what the AI cost](/ruru/guides/security-agent/#what-it-costs). The lanes, under the picture on a computer or tablet, have a row for each camera, with its events and pictures. Drag along them, or choose something in them, to go to that moment.

- **All fine** and **Real concern** save your answer with the incident, like a [response](/ruru/guides/security-agent/#responses) from Home Assistant: **All fine** dismisses it, **Real concern** confirms it. The incident then shows who answered. An answer from Home Assistant has no name. **Change** lets you answer again, and **Next** opens the next incident without an answer.
- **Full screen**, or a press on the picture itself, fills the screen with it, with its time, camera and place in the order. Swipe or use the arrow keys for the picture before and after, and pinch, double-tap or scroll to zoom. `Esc` closes it.
- **Play clip** plays Frigate's recording of an event, from 5 seconds before it to 5 seconds after, and at most 5 minutes. A long one takes a moment to start. Frigate needs up to a minute to save what it records, so you may have to try a new one again. Frigate deletes recordings after the days you set there, and Ruru then says that it is gone.
- **Play through** plays the incident's clips one after another. **Speed** makes them faster.
- The lanes leave out long stretches in which nothing happened. **Show quiet time** puts them back, and the plus and minus buttons zoom.
- **On a keyboard**, press the left and right arrow keys for the picture or event before and after, `Shift` with them to move by a second, the space bar to play or pause, and `Esc` to close a clip.
- **Export**, under **More** (the three dots), downloads one HTML file with the report and its pictures.
- **Delete**, also under **More**, asks first, then removes the incident with its pictures and report from Ruru's computer. It does not take back messages already sent.

The security agent's Gotify messages [become short](/ruru/guides/security-agent/#short-messages-that-open-the-incident) and open the incident here, [without a password](#open-an-alert-without-a-password).

### Add people and their devices

**Settings → People** lists who may open Ruru. You are there as the owner, who is always an admin and can't be removed. Choose **Add a person** for anyone else, up to 16 people in all, and pick their access:

- **Incidents only:** they see all incidents, answer them, and download reports. They can't delete an incident or see what the AI cost, and have no other page.
- **Admin:** they can do everything you can in a browser.

To sign in their phone or computer:

1. Choose **Add a device** beside their name.
2. Scan the QR code with the device's camera, or open the link on it.
3. Choose **Sign in** on the device.

The code works once, within 10 minutes. Whoever uses it is signed in as that person, so show it only to them. The device then opens Ruru without a password.

A changed access counts from the next thing they do. **Remove** signs a person's devices out, stops their alert links and drops messages still waiting for them.

With the security agent, each person can also have [their own Gotify](/ruru/guides/security-agent/#send-alerts-to-several-people).

### Open an alert without a password

Tapping a Gotify message from the security agent opens its incident, even on a phone that isn't signed in. There you can look at that incident, answer it, and download its report, but not delete it or open anything else. On a device that is signed in, the link opens Ruru with that device's own access.

A link works until 24 hours after its incident ends, or until the remote access password changes, or the person or incident is removed. After that, the page says **This link has expired** and asks for the password. Whoever has the link can open the incident, so don't forward the message.

### Stay signed in

A device you added stays signed in, and so does a browser where **Keep me signed in** was ticked, as it is to begin with. Each visit renews it, so it ends only after 400 days without one. Untick **Keep me signed in** on a computer that isn't yours: the browser is then signed out after 12 hours, or when Ruru restarts.

**Settings → People** lists each person's devices and when they were last used. Choose **Sign out** beside any of them. If you lose a phone, sign it out there. At most 32 browsers stay signed in; one more signs out the one used longest ago. Alert links do not count.

To sign everyone out at once, choose a new **Password** in **Settings → Remote access**, in the browser or on Ruru's computer. That also stops every alert link and every device code not yet used. Turning remote access off signs everyone out too.

### Enter the password again

A browser left signed in is not enough for the changes that matter most. Ruru asks an admin for the remote access password again before it:

- adds, changes or removes a person, or adds a device
- approves reboot
- changes anything on **Remote access**

Wrong passwords here count towards the same pause as at sign-in.

### Approve reboot

If Ubuntu wants an administrator to approve [host reboot](/ruru/guides/home-assistant/#reboot-the-ubuntu-host), choose **Approve reboot** on **Settings → Host controls**. Enter the remote access password, and the password of the account Ruru runs in on its computer. Ruru hands that second password to `sudo` once, and never saves or logs it. After 5 wrong ones, approving pauses for a minute.

If that account can't use `sudo`, approve reboot at the computer instead.

### Change remote access from a browser

You can change the address, proxy, port and password on **Settings → Remote access**, or turn it off. Check them first: with a wrong address, port or proxy no browser can open Ruru, and you can only put it right on Ruru's computer. The same goes for turning it off.

### Good to know

- **Changing the broker:** to change the MQTT broker, its port, or turn off TLS from a browser, enter the MQTT password again. Ruru never sends the saved one somewhere new.
- **Changing Gotify, email or the AI:** a saved token, password or key also goes only where it was saved for. Enter it again when you change the Gotify URL, the mail server, its port, encryption or username, or the AI.
- **Turning on host controls:** Ruru closes and opens again. The page waits, or asks you to sign in if you unticked **Keep me signed in**.
- **Reports:** **Download** saves a report on the phone or computer you are using. Its pictures come from your cameras, so take care where you keep it.
- **Installing an update:** the page waits while Ruru installs it and restarts, then opens the new version, or asks you to sign in if you unticked **Keep me signed in**. Where the system asks for an administrator password, such as for the Linux `.deb`, it asks on Ruru's computer.

## If it doesn't work

- **The proxy shows an error such as 502:** Ruru isn't running, remote access is off, **Allowed proxy** isn't the address the proxy connects from, or the proxy doesn't trust the certificate. **Settings → Remote access** says whether Ruru is waiting for the proxy.
- **This is not the address saved in Settings → Remote access:** open the address you saved, and check that the proxy passes on the `Host` header.
- **A new certificate:** quit Ruru, delete the `remote-access` folder beside [`settings.json`](/ruru/reference/settings/#where-settings-are-kept) and start Ruru again. Then give the proxy the new certificate. Everyone must sign in again, and alert links already sent stop working.
