---
title: Remote access
description: Change Ruru's settings, arrange the wall and look at incidents from a browser on another computer or your phone, through your own reverse proxy.
sidebar:
  order: 4
---

Ruru often runs on a wall display without a keyboard. Remote access opens its settings, the wall's layout and the security agent's incidents in a browser on another computer or your phone. It is off until you turn it on.

:::note
Remote access needs Ruru 0.18.0 or newer, and **Settings → People** 0.24.0 or newer. Find your version in **Settings → Updates**. A newer one can be on the [Edge channel](/ruru/get-started/updates/#stable-and-edge) before it is Stable.
:::

In the browser, **Home** says whether everything is well, **Wall** arranges the cameras, and **Settings** has every page of Ruru's settings. The wall follows a saved change at once. With Ubuntu's `.deb`, the settings include the [security agent](/ruru/guides/security-agent/) and [host controls](/ruru/guides/home-assistant/#ubuntu-host-controls), **Incidents** shows what the agent saved, and **Activity** plays it back step by step. The browser never shows your cameras live.

## Before you start

You need a reverse proxy, such as [Caddy](https://caddyserver.com/), that gives Ruru an `https://` address your browser trusts. Ruru has no address of its own to open: it answers only the proxy.

```
your browser → HTTPS → your proxy → HTTPS → Ruru
```

Keep the address on your home network or VPN. Don't open it to the internet.

## Turn it on

1. On Ruru's computer, open **Settings → Remote access** and turn on **Change settings from a browser**.
2. In **Address**, enter the address you will open, such as `https://ruru.example.net`. Ruru refuses requests for any other.
3. Choose a **Password** of at least 12 characters.
4. In **Allowed proxy**, enter the proxy's IP address. Ruru refuses connections from every other computer. Use `127.0.0.1` when the proxy runs on Ruru's computer; Ruru then keeps the port off the network.
5. Choose **Save**. Ruru makes a certificate and shows it on the page, with the file it is in.

If Ruru's computer has a firewall, let the proxy reach the **Port**, 8791 unless you change it.

## Set up Caddy

Copy the certificate to a file Caddy can read, such as `/etc/caddy/trust/ruru.pem`, and add the site. This example is for Ruru at `192.168.1.20`:

```text
ruru.example.net {
	encode zstd gzip
	reverse_proxy https://192.168.1.20:8791 {
		header_up Host {host}
		transport http {
			tls_server_name ruru.internal
			tls_trust_pool file /etc/caddy/trust/ruru.pem
		}
	}
}
```

`tls_trust_pool` needs Caddy 2.8 or newer; `caddy version` shows yours. With an older one, such as the 2.6.2 that Ubuntu installs, use this line in its place:

```text
tls_trusted_ca_certs /etc/caddy/trust/ruru.pem
```

The certificate is always for the name `ruru.internal`, whatever your address is. It keeps the connection between Caddy and Ruru encrypted, so your passwords never cross your network in the clear. Copy only `certificate.pem`; `key.pem` beside it is private and stays where it is.

With another proxy, do the same: pass on the `Host` header, connect to Ruru over HTTPS, trust that certificate, and check it for `ruru.internal`. An open page keeps one request to `/changes` going, so that it hears of news at once. A proxy that holds back or ends long answers only makes the page a few seconds slower.

## Use it

Open the address and enter the password. That signs the browser in as you, the owner. To let someone else in, or to skip typing the password on a phone, [add a device](#add-people-and-their-devices).

**Home**, **Incidents**, **Activity**, **Wall** and **Settings** are at the side of the screen, or at the bottom on a phone. The number on **Incidents** is how many you still have to check. Each page has its own address, such as `https://ruru.example.net/settings/appearance`, so you can bookmark it. If you need to sign in first, it opens afterwards. Every [keyboard shortcut](/ruru/reference/keyboard-shortcuts/#in-the-browser) is on its own page.

After 5 wrong passwords, signing in pauses for a minute. To sign out, choose **Sign out** at the bottom of **Settings**. Someone who sees incidents only finds it under their name.

### Install it as an app

Installed, Ruru opens from its own icon in its own window, without the browser's bars. It still needs your proxy, so it opens only where the address does.

- **In Edge or Chrome:** open the address, then choose **Install** in the browser's menu. On Android it may be under **Add to phone** or **Add to Home screen**.
- **On an iPhone or iPad:** in Safari, choose **Share**, then **Add to Home Screen**.

### See how Ruru is doing

**Home** starts with one line about your home: how many incidents are **to check**, or **All quiet**. Below it is the most serious one to check, or the newest when there is none, and the others are under **Lately**. **See all** opens [all incidents](#see-all-incidents). You can [answer from here](#answer-incidents).

Three tiles say how things are. The first two are there when the security agent [follows your Home Assistant](/ruru/guides/security-agent/#let-it-see-your-sensors), and **Home** then shows whichever of the others needs you most:

- **The alarm:** whether it is off or armed, and since when.
- **The doors:** **All closed**, or how many are open, of the doors, windows and garage doors among the sensors you chose.
- **The cameras:** **All playing**, or how many are not. A camera counts as not playing until its video is back. If one reconnected today, the tile says so. Ruru forgets that when it restarts.
- **The security agent:** **Watching**, **On**, **Off** or **Not working**. While it is off and nothing is left to check, the heading says **Nobody is watching**. Without the agent, this tile is about Home Assistant.
- **Ruru:** its version, and whether there is an update. **Home** checks for one when you open it and every 10 minutes while you look at it.

When something is wrong, such as a camera that doesn't play or Frigate that can't be reached, a line above the incident says so and opens the page where you can fix it. A door that is open while the alarm is on gets a line too.

**While something is happening**, Home shows only that: **Happening now** or **The alarm went off**, what set it off, the newest picture, and what the AI makes of it so far. **Open** shows the whole incident. It stays until the incident is over, also after you answered. On the other pages, a bar at the top says it and opens it.

Wherever incidents are listed, a dot pulses beside **Happening now**. A light moves along the edge of an incident while Ruru works on it, such as when the AI looks at pictures or writes the report, also after the incident is over. If your device is set to reduce motion, they stay still.

### Arrange the wall

**Wall** shows your cameras as boxes, where they are on the wall, each with a picture from its last saved incident. Drag a box onto another and the two change places and sizes, while the rest stay put. An empty place, or **Move to the bottom**, takes the box there. An outline shows where it will go, and `Esc` puts it back. Drag a box's corner to resize it. The wall only follows when you choose **Save to wall**.

On a touch screen, hold a box until it lifts, then drag it. Tap a box to show the corner that resizes it.

- **All equal** and **One large**, at the top, start afresh: every camera the same size, or one of them big.
- **Smaller** and **Larger** resize the chosen camera, and **Hide** takes it off the wall.
- **Cameras** lists them all. Beside each are a button to make it the large one, and an eye to hide it or show it again.
- **Undo** takes back one step at a time, until you save. If you open another page before that, Ruru asks first.
- **On a keyboard**, press `Tab` to choose a box, the arrow keys to move it, `Shift` with the arrow keys to resize it, and `Delete` to hide it.

If someone changed the layout on the wall after you opened the page, Ruru asks before it saves. **Replace it** saves yours, and **Use the wall’s layout** drops your changes.

Under **Display**, **Dynamic wall**, **Keep tiles 16:9**, **Fit to window** and **Full screen** change the wall straight away. **Keep tiles 16:9** is **Lock to 16:9** on the wall.

### Look at incidents

With the [security agent](/ruru/guides/security-agent/) on, **Incidents** opens the newest one, beside a timeline of what the agent saved. Drag the timeline or scroll to move through time, or choose an incident in it. **All**, **Alarm** and **To check** choose which ones it shows. **Alarm** includes an incident Home Assistant asked for when its reason mentions an alarm. An orange dot marks an incident to check, and a hollow one an incident without an answer that can wait.

On a phone, folded or open, the incident gets the whole screen. The timeline slides in over it from the left, and **Details** from the right. Use the buttons at the bottom, or swipe below the picture: right for the timeline, left for **Details**. Swipe back, or tap beside them, to close them. On a small screen, **Details** fills it, so swipe back or use its close button. **Older** and **Newer** go to the next incident without opening the timeline. On an open folding phone, drag the handle on the edge of either one to make it wider or narrower, and double-tap it to go back to the usual width. Your browser remembers the width.

The title says what happened, what set it off, and how serious the AI thinks it is. Under it is what Frigate saw first and on which camera, the sensor that set off the alarm, or what Home Assistant asked.

#### Watch the footage

An incident opens with its [one video](/ruru/guides/security-agent/#one-video-of-each-incident), without sound, from a few seconds before the trigger. It plays in the order things happened. Cameras that saw something at the same moment play side by side, on one clock. The parts Frigate has no recording of are cut out.

A camera is there only while Frigate tracks something on it, such as a person or a car, and a few seconds before and after. While nothing is tracked, you see one camera: the last one that saw something. When Frigate tracked nothing on any of them, or could not say, they are all there.

- **Move through all of it** with the bar on the video. White marks show where it jumps to a later time, and a red one where the trigger was. The time beside the bar is the time of day.
- **Go to a moment** by choosing an event in **Details**, or, on a larger screen, with the line under the video. Choose a camera to see what it saw, also while nothing was tracked on it.
- **Make a camera larger** by choosing it while several play. The others play on beside or below it. Choose it again for the same size. With three or more, the camera where something began last is large until you choose.
- **Skip quiet parts** jumps over the parts where Frigate tracked nothing. See [below](#skip-the-quiet-parts).
- **AI cut** plays only what an AI chose. See [below](#let-an-ai-cut-the-video).
- **On a phone held upright,** the buttons on the video fade while it plays. Tap it once to bring them back.
- **Larger** fills the screen, and the button before it changes the speed.
- **Original** opens Frigate's own recording of the part you see, for as long as Frigate keeps it. While several cameras play, make one larger first.
- **Pictures** shows the pictures instead, from the same moment, and **Footage** goes back.

While an incident goes on, a longer version comes in when you pause, move, or reach the end. If the video is first ready while you look at the pictures, you stay with them until you choose **Footage**. **Cut short** means that the incident was longer than [Ruru keeps](/ruru/guides/security-agent/#one-video-of-each-incident), and **Parts missing** that Frigate could not send all of it. An incident without a video opens with its pictures.

#### Skip the quiet parts

Turn on **Skip quiet parts**, at the top of the video, to watch only the parts where Frigate was tracking something, such as a person or a car, on any camera you see. It keeps 3 seconds before and after each of them, and always the moment of the alarm.

- **The bar shows what is skipped** as dotted stretches. Choose a place in one to watch it anyway: it plays to its end, and the next one is skipped again.
- **Nothing is deleted.** The video stays whole, and all of it plays when you turn the switch off.
- **It is off to begin with**, and your browser remembers your choice.

The switch is not there when Frigate tracked nothing in the whole video, could not say what it tracked, or was tracking something all the time. Everything plays then.

#### Let an AI cut the video

An AI can choose which parts to watch, from which cameras, and when to show some side by side. Once the whole video is there, an admin chooses **More**, the three dots, then **Make AI cut**. It takes up to 2 minutes, and needs an AI in **Settings → Security agent**: the one for reports.

- **AI cut**, at the top of the video, changes between the cut and the whole video. Your browser remembers your choice.
- **A line on the video** says what each part shows.
- **Nothing is deleted.** The AI only picks from the video you already have. When you go to a moment it left out, the whole video plays from there.
- **It can miss something.** The AI sees the incident's saved pictures and what Frigate tracked when, not the video itself.
- **Make AI cut again** replaces it with a new one.

It counts towards the [30 questions an hour](/ruru/guides/security-agent/#when-it-assesses) and the incident's [AI cost](/ruru/guides/security-agent/#what-it-costs). Ruru never makes one by itself. It waits for your alarm: a new incident stops it, and you can ask again when that is over.

#### Make a video of an older incident

An incident from before Ruru kept videos, or from while remote access was off, has only pictures. Admins can choose **More**, the three dots, then **Make video**. Ruru gets the recordings from Frigate and joins them, as it does for a new incident. The picture says **Making the video…** meanwhile, and the video opens when its first part is ready. It says **Still being made** until all of it is there.

It works only while Frigate still has the recordings:

- **No video: Frigate no longer has the recordings** means there is nothing left to make it from.
- **Parts missing** means Frigate had only some of them, could not read one, or a camera's recording could not be joined.
- **The video could not be made** means Frigate did not answer for a minute, or its recordings could not be used, such as ones in H.265.

An incident that has a video has **Make video again** there. The old video plays on meanwhile, and stays when Frigate can no longer send everything that is in it.

#### Look at the pictures

With the picture you can:

- **Move through the pictures** with a swipe, the scroll wheel or the buttons below. After the last one, you go on into the next incident. The play button shows an incident's pictures one after another.
- **Change camera** with the camera's name on the picture, or with the small pictures below it.
- **Zoom** with a pinch, a double-tap, or `Ctrl` and the scroll wheel. **Full screen** fills the screen with the picture.
- **Watch the clips** in the row under the picture, one for each event a camera saw. **Play all** says how many there are and [plays them together](#play-all-the-clips-together). The button on the picture that names what was seen, such as **Person**, plays the clip of that moment.
- **See all the pictures** at once on a computer, with **Details** open. They are folded away under the clips. Choose the line that counts them, such as **13 pictures**.

You can open an incident while it is still going on. New pictures, events and assessments appear as they come. **Go to now** takes you to the newest picture.

#### Play all the clips together

**Play all** shows the clips as they happened. Cameras that recorded at the same time play side by side, on one clock, and time that no clip covers is skipped. When one camera has clips that overlap, you see that recording only once. So three cameras that saw the same 40 seconds take 40 seconds to watch.

- **Choose a camera** to make it larger while the others play on beside or below it. Choose it again for the same size. With three or more, the one whose clip began last is large until you choose.
- **Larger**, beside the speed, fills the screen with all of them. So does `F`.
- **Choose a clip** in the row to go to its start. The clips that play now have an orange edge.

Ruru gets all the clips from Frigate when you start, three at a time. The clock waits up to 15 seconds for a camera that is not ready, then goes on without it. When the only clips of a moment cannot be played, it goes on to the next ones.

#### Answer incidents

Was it all fine, or a real concern? **All fine** and **Real concern** are with an incident wherever you see it: on **Home**, beside its title, in its details, in the list and in **Activity**. In the list, you can also swipe a row to the right for **All fine**.

- **Undo** is there for 10 seconds, and `Ctrl+Z` does the same. Ruru saves the answer after that, or at once when you leave Ruru. If it can't be saved, a line at the top says so and offers **Try again**.
- **To change an answer**, choose the other one.
- **For a high threat**, Ruru asks **Mark a high threat as fine?** first. Choose **Yes, all fine** or **Cancel**.
- **Several at once:** **Home**, and **To check** in the list, say how many **can wait**. These are over, and the AI judged them no threat or low. In the list, your search and filters also apply to **Clear**. Choose **Clear**, leave out any you want to look at, then mark the rest all fine. It never includes one that is medium, high, not assessed or still going on.

An answer is saved with the incident, like a [response](/ruru/guides/security-agent/#responses) from Home Assistant: **All fine** dismisses it, **Real concern** confirms it. The incident then shows who answered. An answer from Home Assistant has no name.

#### Open an incident

**Details** opens beside the picture, or over it on a small screen:

- **What started it:** the [sensor that set off the alarm](/ruru/guides/security-agent/#which-sensor-set-off-the-alarm), the camera and what it saw, or what Home Assistant asked, and how the alarm was set.
- **What the AI thinks:** the threat, how sure it is, what happened step by step, and what is **Not known**. **Read the report** opens the [report](#read-the-report).
- **Recorded by the cameras:** every event. Choose one to go to it, or **Clip** to play Frigate's recording of it. On a phone held sideways, **Play all** is here.
- **AI cost:** [what the AI cost](/ruru/guides/security-agent/#what-it-costs), for admins only.

On a computer, drag the left edge of **Details** to make it wider or narrower, or choose the edge and press `←` or `→`. Double-click it to go back to the usual width. Your browser remembers the width, and whether **Details** was open, for the next time you visit.

**A clip** is Frigate's recording of an event, from 5 seconds before it to 5 seconds after, and at most 5 minutes. A long one takes a moment to start. The button beside the time changes the speed, and the one after it goes on to the next clip when this one ends. Ruru then gets the next two from Frigate while you watch, so they start sooner. A clip that cannot be played is skipped. Frigate needs up to a minute to save what it records, so the end of a new one can be missing. Open it again after a minute to get all of it. Frigate deletes recordings after the days you set there, and the button then says **No longer kept**.

**More**, the three dots, has:

- **Make video**, for admins, when an incident that is over [has no video](#make-a-video-of-an-older-incident).
- **Export**, which downloads one HTML file with the report and its pictures.
- **Delete**, for admins and once the incident is over. It asks first, then removes the incident with its pictures and report from Ruru's computer. It does not take back messages already sent, and Frigate keeps its own recordings.

#### Read the report

The report opens over the picture. You can already read it while it is being written or checked.

- **What happened** has, when a second AI checked the report, a map of the places seen from above, with a numbered line for the way each person, animal or vehicle went. A dashed line was worked out and not on camera. Choose a step to see its picture, or **Walk through it** to go through them in order. You can pause it, or go back and forward a step at a time.
- **Seen in the pictures**, **What it may mean** and **Not known** keep what was seen apart from what is likely.
- At the end is which AI wrote the report, which one checked it and what it corrected, and the pictures they used.

The small numbered marks after a statement are the pictures and events it is based on. Choose one to see it.

#### See all incidents

The grid button at the top of the timeline opens every incident as pictures, and **List** shows them as rows. Search them, or narrow them by threat, camera and day. On a small screen, those are under **Filters**. **Timeline** goes back.

While you look, a new incident does not move the others. A button at the top names it, and shows it when you choose it.

### Play back what happened

**Activity** draws an incident from left to right: what set it off, the cameras that saw it, each look the AI took, the report and your answer. It plays by itself, and each part lights up as it happened. Drag the time at the bottom to go to any moment, choose a part to go to it, or choose the picture on the monitor to open the incident there.

- **Incident** and **Whole day** switch between one incident and all of a day. The arrows beside them go to the one before or after.
- The button at the end of the time bar changes the speed.
- If your device is set to reduce motion, nothing plays by itself, and you go through the steps with the buttons.

Open it from any page with **Activity**. On a phone you can also pull up the bar at the bottom, and on **Home** on a computer the strip at the bottom, which shows today. Close it with the arrow at the top or by pulling it down. The incident is then at the moment you had reached.

### Short alerts on your phone

The security agent's Gotify messages [become short](/ruru/guides/security-agent/#short-messages-that-open-the-incident) and open the incident here, [without a password](#open-an-alert-without-a-password).

### Add people and their devices

**Settings → People** lists who may open Ruru. You are there as the owner, who is always an admin and can't be removed. Choose **Add a person** for anyone else, up to 16 people in all, and pick their access:

- **Incidents only:** they see all incidents, answer them, play them back in **Activity**, and export reports. They can't delete an incident, make its video or see what the AI cost, and have no other page.
- **Admin:** they can do everything you can in a browser.

To sign in their phone or computer:

1. Choose their name, then **Add a device**.
2. Scan the QR code with the device's camera, or open the link on it.
3. Choose **Sign in** on the device.

The code works once, within 10 minutes. Whoever uses it is signed in as that person, so show it only to them. The device then opens Ruru without a password.

A changed access counts from the next thing they do. **Remove** signs a person's devices out, stops their alert links and drops messages still waiting for them.

With the security agent, each person can also have [their own Gotify](/ruru/guides/security-agent/#send-alerts-to-several-people).

### Open an alert without a password

Tapping a Gotify message from the security agent opens its incident, even on a phone that isn't signed in. There you can look at that incident, answer it, and export its report, but not delete it, make its video or open anything else. On a device that is signed in, the link opens Ruru with that device's own access.

A link works until 24 hours after its incident ends, or until the remote access password changes, or the person or incident is removed. After that, the page says **This link has expired** and asks for the password. Whoever has the link can open the incident, so don't forward the message.

### Stay signed in

A device you added stays signed in, and so does a browser where **Keep me signed in** was ticked, as it is to begin with. Each visit renews it, so it ends only after 400 days without one. Untick **Keep me signed in** on a computer that isn't yours: the browser is then signed out after 12 hours, or when Ruru restarts.

**Settings → People** lists each person's devices and when they were last used. Choose a name to see them, and **Sign out** beside any of them. If you lose a phone, sign it out there. At most 32 browsers stay signed in; one more signs out the one used longest ago. Alert links do not count.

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
- **Reports:** **Export** saves a report on the phone or computer you are using. Its pictures come from your cameras, so take care where you keep it.
- **Installing an update:** the page waits while Ruru installs it and restarts, then opens the new version, or asks you to sign in if you unticked **Keep me signed in**. Where the system asks for an administrator password, such as for the Linux `.deb`, it asks on Ruru's computer.

## If it doesn't work

- **The proxy shows an error such as 502:** Ruru isn't running, remote access is off, **Allowed proxy** isn't the address the proxy connects from, or the proxy doesn't trust the certificate. **Settings → Remote access** says whether Ruru is waiting for the proxy.
- **This is not the address saved in Settings → Remote access:** open the address you saved, and check that the proxy passes on the `Host` header.
- **A new certificate:** quit Ruru, delete the `remote-access` folder beside [`settings.json`](/ruru/reference/settings/#where-settings-are-kept) and start Ruru again. Then give the proxy the new certificate. Everyone must sign in again, and alert links already sent stop working.
