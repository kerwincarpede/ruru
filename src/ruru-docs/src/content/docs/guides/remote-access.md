---
title: Remote access
description: Change Ruru's settings, arrange the wall and look at incidents from a browser on another computer or your phone, through your own reverse proxy.
sidebar:
  order: 4
---

Ruru often runs on a wall display without a keyboard. Remote access opens its settings, the wall's layout and the security agent's incidents in a browser on another computer or your phone. It is off until you turn it on.

In the browser, **Home** says whether everything is well and **Wall** arranges the cameras. You can change the **Frigate**, **Home Assistant**, **Appearance** and **Updates** settings, and the wall follows at once. **Remote access** there lists the browsers signed in. **Incidents** shows what the [security agent](/ruru/guides/security-agent/) saved. The browser never shows your cameras live. Host controls, the security agent and remote access itself stay on Ruru's computer.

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

With another proxy, do the same: pass on the `Host` header, connect to Ruru over HTTPS, trust that certificate, and check it for `ruru.internal`.

## Use it

Open the address and enter the password. It opens **Home**. On a phone, choose a page from **Settings**; on a computer, the pages stay beside the open one. Each page has its own address, such as `https://ruru.example.net/settings/appearance`, so you can bookmark it. If you need to sign in first, it opens afterwards.

After 5 wrong passwords, signing in pauses for a minute.

### See how Ruru is doing

**Home** shows the newest incident you have not confirmed or dismissed, the last three incidents, and the state of each part of Ruru. When something is wrong, the heading says **Ruru needs attention** and that line is red:

- **Frigate** is there only when it can't be reached or isn't set up.
- **Wall** says how long Ruru has been running, or that its streams are stopped or its window is hidden. Home then does not say that everything is well.
- **Security agent** and **Home Assistant** say whether they are on and connected.
- A camera is there from when its tile can't play until its video is back. After that, the line says how often it reconnected today. Ruru forgets this when it restarts.
- The last line is Ruru's version, and whether there is an update. **Home** checks for one when you open it and every 10 minutes while you look at it.

### Arrange the wall

**Wall** shows your cameras as named boxes, where they are on the wall. Drag a box to move it, or its corner to resize it. The wall only follows when you choose **Save to wall**.

- **Undo** takes back one step at a time, until you save. If you open another page before that, Ruru asks first.
- **Hide camera** takes the chosen camera off the wall, and **Add camera** lists the hidden ones.
- **On a keyboard**, press `Tab` to choose a box, the arrow keys to move it, `Shift` with the arrow keys to resize it, and `Delete` to hide it.

If someone changed the layout on the wall after you opened the page, Ruru asks before it saves. **Replace it** saves yours, and **Use the wall’s layout** drops your changes.

Under **Display**, **Dynamic wall**, **Keep tiles 16:9**, **Fit to window** and **Full screen** change the wall straight away. **Keep tiles 16:9** is **Lock to 16:9** on the wall.

### Look at incidents

With the [security agent](/ruru/guides/security-agent/) on, **Incidents** lists what it saved, newest first. Search it, or narrow it by threat, camera and date. An incident has its pictures, timeline, assessments and report. Choose the picture or event named after a statement to see what it is based on. An open incident updates by itself every few seconds.

- **Play clip** plays Frigate's recording of an event, from 5 seconds before it to 5 seconds after, and at most 5 minutes. A long one takes a moment to start. Frigate needs up to a minute to save what it records, so you may have to try a new one again. Frigate deletes recordings after the days you set there, and Ruru then says that it is gone.
- **Confirm** and **Dismiss** save your answer with the incident, like a [response](/ruru/guides/security-agent/#responses) from Home Assistant.
- **Export** downloads one HTML file with the report and its pictures.
- **Delete** asks first, then removes the incident with its pictures and report from Ruru's computer. It does not take back messages already sent.

The security agent's Gotify messages [become short](/ruru/guides/security-agent/#short-messages-that-open-the-incident) and open the incident here. Anyone who signs in can see the pictures and clips.

### Stay signed in

A browser stays signed in for 12 hours, or until Ruru restarts. Tick **Keep me signed in** as you sign in, and it stays signed in for 30 days, even when Ruru restarts. Only tick it on a phone or computer that is yours.

**Settings → Remote access** in the browser lists every browser signed in and when it was last used. Choose **Sign out** beside any of them. If you lose a phone, sign it out there.

To sign every browser out at once, choose a new **Password** in **Settings → Remote access** on Ruru's computer, or turn remote access off.

### Good to know

- **Changing the broker:** to change the MQTT broker, its port, or turn off TLS from a browser, enter the MQTT password again. Ruru never sends the saved one somewhere new.
- **Installing an update:** the page waits while Ruru installs it and restarts, then opens the new version, or asks you to sign in if you didn't tick **Keep me signed in**. Where the system asks for an administrator password, such as for the Linux `.deb`, it asks on Ruru's computer.

## If it doesn't work

- **The proxy shows an error such as 502:** Ruru isn't running, remote access is off, **Allowed proxy** isn't the address the proxy connects from, or the proxy doesn't trust the certificate. **Settings → Remote access** says whether Ruru is waiting for the proxy.
- **This is not the address saved in Settings → Remote access:** open the address you saved, and check that the proxy passes on the `Host` header.
- **A new certificate:** quit Ruru, delete the `remote-access` folder beside [`settings.json`](/ruru/reference/settings/#where-settings-are-kept) and start Ruru again. Then give the proxy the new certificate. Every browser must sign in again.
