---
title: Troubleshooting
description: Fixes for the most common Ruru problems.
sidebar:
  order: 3
---

## Test connection fails

- Check that the address opens Frigate in a browser on the same computer.
- Use Frigate's unauthenticated port, usually 5000, not the login port 8971. Ruru can't log in to Frigate yet.
- If Frigate runs in Docker, its container must publish port 5000.
- Include `http://` and the port, such as `http://frigate.local:5000`.

## Ruru says Waiting for Frigate…

Frigate isn't answering yet, or answered with a server error such as HTTP 500. This is normal for a short while after a reboot, when Ruru starts before Frigate. Ruru keeps asking on its own, after 2, 5 and 10 seconds and then every 30 seconds, and fills the wall with your cameras as soon as Frigate answers. You don't need to click the wall or restart Ruru.

If the message stays for more than a few minutes, check that Frigate is running, then choose **Settings** and use **Test connection** to check the address. Test connection shows the full error.

## Ruru says it can't reach Frigate

Ruru can't read the cameras from the Frigate address in Settings. It keeps trying on its own, waiting longer after each failure up to every 30 seconds. The owl's heading says why:

- **Waiting for Frigate…**: see [Ruru says Waiting for Frigate…](#ruru-says-waiting-for-frigate).
- **Ruru can't reach Frigate**: the address isn't one Ruru can use. Check it in Settings.
- **Frigate turned Ruru away**: Frigate answered with an HTTP error, such as 401. Check the address, and that Frigate allows access without signing in on this port.
- **That doesn't look like Frigate**: something else answered. Check the address and port.

Choose **Settings** to fix the address and follow [Test connection fails](#test-connection-fails), or **Try again** once Frigate is back.

## Ruru says it can't read its settings

`settings.json` is damaged, is empty or can't be opened. Ruru shows where the file is and what is wrong with it, and changes nothing in it. The security agent goes on with its own settings, and browsers stay signed in, though remote access is off until the file is right.

- **To keep your settings**, quit Ruru, correct the file or put back a good copy, then start Ruru again. If a newer Ruru saved the file, install that version.
- **To set Ruru up again**, choose **Start with new settings**. The old file stays in the same folder as `settings-old.json`, or `settings-old-2.json` and so on if there is one already. It can hold your broker password, so delete it when you no longer need it.

When `people.json` can't be read, **Settings → People** says why. Alerts wait until you put it right in the same way.

## A camera is missing

Ruru shows the cameras Frigate has. Check that the camera is in Frigate's config, then switch to another window and back to Ruru: it reads the camera list again when its window comes back into focus.

If the camera is there but hidden, choose **Edit layout** and then **Show** with the camera's name.

## A tile says **Reconnecting** or **Frozen**

The camera's stream dropped or stopped moving, and Ruru is getting it back. Check the camera in Frigate's own live view. If the whole window says **Reconnecting to Frigate**, most cameras dropped at once: check that Frigate is running and reachable, since a Frigate restart or a network drop does this. Right-click the tile and choose **Reconnect** to start it again by hand. See [When a picture stops](/ruru/wall/watch/#when-a-picture-stops).

## The wall says **This computer can't play the video**

Ruru found no H.264 decoder, so no camera can play. The installers bring one, but updating from inside Ruru does not add it to an older install. Run the command on the wall, then restart Ruru:

- **Debian and Ubuntu:** `sudo apt install gstreamer1.0-libav`
- **Fedora:** `sudo dnf install gstreamer1-plugin-openh264`
- **openSUSE:** `sudo zypper install gstreamer-plugins-bad`

## A tile says **Can't play this stream**

The stream's video doesn't play on this computer, often because of its codec. If the camera has a second stream, Ruru plays that instead and says so. It tries the stream again after 10 minutes. Otherwise, set the camera to send H.264.

## The wall lags or drops frames

- Turn on **Show stream info** to see each tile's frame rate and dropped frames.
- Big walls of main streams are hard work. Leave tiles on **Automatic**, or choose **Sub stream** on small ones.
- Hide cameras you don't need.

## Linux: video is a second or so behind

Most Linux distributions build their webview without WebRTC, so Ruru plays over MSE, and keeps each tile at least a second behind so the picture plays smoothly. That delay is expected. **Show stream info** shows **MSE** on each tile, and how far behind it plays.

## Linux: video stays black

On Linux, Ruru starts WebKitGTK with `WEBKIT_GST_DMABUF_SINK_DISABLED=1`, which plays video through its GL video path. If tiles stay black or show the snapshot on your graphics card, start Ruru with `WEBKIT_GST_DMABUF_SINK_DISABLED=0` to use WebKitGTK's DMABuf path instead. Ruru leaves the variable alone when it is already set.

## Linux: high CPU use

Ruru plays video through GStreamer, which decodes on the graphics card only with a VA-API driver. Without one, every stream is decoded in software. On Intel graphics, install `intel-media-va-driver`; on Debian and Ubuntu, `va-driver-all` covers the common drivers.

## Home Assistant's entities keep flipping

If the **Streams** switch, **Version** or **Update** in Home Assistant keep changing back and forth, two copies of Ruru are sharing one device id. Both connect to the broker under the same name, so each keeps pushing the other off. Opening Ruru again on the same computer only brings the running copy to the front, so look for a copy on another computer whose `settings.json` was copied, such as from a cloned SD card. On that computer, quit Ruru, delete the `deviceId` line under `mqtt` in [`settings.json`](/ruru/reference/settings/#where-settings-are-kept), then start Ruru and choose **Save** in **Settings → Home Assistant**. Ruru makes a new device id, and that computer shows up in Home Assistant as a device of its own.

## Someone gets no alerts

Open **Settings → People**. Below their name, Ruru says when their last message did not arrive, and why. Choose their name, **Edit** and **Test** to try again. If the test is sent but nothing reaches their phone, the application token belongs to another Gotify user: only the user who created the application gets its messages.

## An alert says **This link has expired**

A link in an alert works until 24 hours after its incident ends, and stops when the remote access password changes or the person is removed. Sign in, or [add the phone as a device](/ruru/guides/remote-access/#add-people-and-their-devices) so that it opens every incident without a password.

## Still stuck?

[Open an issue](https://github.com/kerwincarpede/ruru/issues) with your Linux distribution, Ruru version (in **Settings → Updates**) and what you see. Please don't attach pictures from your cameras.
