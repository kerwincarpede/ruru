# Smooth wall playback: what we measured

This records why tiles on the Linux camera wall still jerked and sometimes showed an older frame after a newer one, made on 30 November 2026 against Ruru 0.16.3. It follows [Steady wall playback, round 2](steady-wall-round-2.md). The numbers come from one machine and one set of cameras, so treat them as a guide to scale, not as limits.

## The setup

- **Wall machine:** the one in [Late frames on the wall](late-frames-on-the-wall.md#the-setup): Ubuntu 26.04, i5-6600T with HD 530 graphics, WebKitGTK 2.52.6, GStreamer 1.28.2, H.264 decoded on the GPU by `vah264dec`. Frigate 0.18.3 runs on the same machine, and its four cores were fully busy during every run.
- **Cameras:** ten on the wall, each with a main and a sub stream, all H.264 over MSE.

## What the wall's own counters showed

Ruru writes one line of numbers per stream to its journal each minute. Over the last hour before this work:

| Tiles | Frames a second | Behind the newest frame | Frames shown |
| --- | --- | --- | --- |
| Two sub streams | 15 | 7–12 frames | 61% and 88% |
| Three sub streams | 15 | 10–18 frames | 100% |
| Two main streams | 25 | 12–38 frames | 100% |
| The others | 5–10 | 5–10 frames | 100% |

Over the 19 hours before that, the same 15 frames a second tiles showed 72–86% of their frames. The player paused or skipped only about 100 times in all, so it was not moving the tiles about. They were jerky while it left them alone.

## Causes

### The player could not fall back

The player capped how far behind it would play at 12 frame intervals, and measured the interval as the smallest gap it had seen between frames. go2rtc's first two fragments on every connection are 1 ms apart. On 8 of the 10 tiles the measured interval was 0.010–0.039 s, so the cap came to 0.5 s. A one-time alignment at start then pulled any tile that started further back to 0.5 s. The 15 frames a second tiles that needed more stayed inside their decoder's hold-back for good.

### The hold-back is set by the stream

In a pipeline that is not live, such as MSE, GStreamer's H.264 decoder shows a frame only once its decoded picture buffer is full. That buffer is the stream's `max_dec_frame_buffering` when its SPS gives one, and otherwise as many frames as the stream's level allows at its picture size. None of the twenty streams on the wall gives one:

| Streams | Profile and level | Picture | Frames held back |
| --- | --- | --- | --- |
| Main streams | Main or High, 4.1 or 4.2 | 1920×1088 | 4 |
| 720p sub streams | High, 3.1 | 1280×720 | 5 |
| 360p sub streams | Main, 2.2 or 3.0 | 640×368 | 8 |

That matches the hold-back measured in [Late frames on the wall](late-frames-on-the-wall.md#playback-starts-with-no-room-to-spare): 1 s at 5 frames a second and 0.5–0.7 s at 12.5 and 15. It can be read from the stream, so it does not need measuring.

### Frames from the future were WebKit's DMABuf sink

[Round 2](steady-wall-round-2.md) found that a tile some way behind on `vah264dec` briefly showed a frame 16–20 frames ahead and then went back. WebKitGTK's DMABuf video sink gives the compositor the decoder's frame without keeping it, so the decoder can write a later frame into memory that is still on screen ([WebKit bug 253807](https://bugs.webkit.org/show_bug.cgi?id=253807)). In the runs below, the tiles that flashed were the 25 and 28 frames a second ones, about 25–35 frames behind. None of the slower tiles, 17 frames behind or fewer, did. On the wall, the 25 frames a second tiles drifted up to 38 frames behind. `WEBKIT_GST_DMABUF_SINK_DISABLED=1` makes WebKit use its GL video sink, which keeps each frame until it has been drawn.

## The fix

- **On Linux, Ruru sets `WEBKIT_GST_DMABUF_SINK_DISABLED=1`** before WebKitGTK starts, unless it is already set.
- **The MSE player keeps a steady distance behind the newest frame:** the decoder's hold-back, read from the SPS in the init segment, times the median gap between fragments, plus 0.6 s, and at least 1 s. It starts there and plays at normal speed. It skips forward to that distance only after staying 0.8 s further behind for a second, and pauses until it is back only after staying 0.4 s closer for a second. It no longer measures late frames, learns an extra distance, remembers it, rests or decays.
- **A stream swapped in starts as far behind as the one it replaces**, within that range, so the picture does not step back in time.
- **Dropped frames are counted on screen.** Each fragment's start time is compared with the frames `requestVideoFrameCallback` reports shown, and a frame whose turn passed without being shown counts as dropped. **Show stream info** shows these, over the last 10 seconds and since the stream connected.

## Measurements

The runs used a stand-in go2rtc on the wall machine serving synthetic test patterns, shaped like the wall's streams: the same profiles, levels, picture sizes and frame rates, with no bitstream restriction in the SPS. Two more 640×368 streams at 25 frames a second and level 4.1 hold back 16 frames, the worst case. Twelve tiles of 480×270 played on a headless display. A screen recording read each tile's frame number from blocks drawn into the pattern, so a frame shown after a later one is counted as a step back.

| | Released player | New player | New player, GL sink |
| --- | --- | --- | --- |
| Minutes measured | 9.7 | 9.7 | 9.7 |
| Steps back in time, whole wall | 249 | 332 | 0 |
| Lowest share of a tile's frames shown | 97.5% | 100% | 100% |
| Pauses and skips, whole wall | 0 and 0 | 0 and 0 | 0 and 3 |
| Web process CPU, median | 37% of a core | 37% of a core | 41% of a core |

- With the DMABuf sink, only the 25 and 28 frames a second tiles stepped back. Under the released player the two 640×368 tiles at 25 frames a second sat 17 and 28 frames behind and did not. The new player keeps them 31 frames behind, and there they stepped back too.
- The tile that showed 97.5% under the released player sat 17 frames behind with a 16-frame hold-back, where frames reach the decoder's output just in time. Its 15 frames a second tiles happened to start far enough back. On the wall, two did not, and showed 61% and 88%.
- The new player with the GL sink dropped 1 frame in about 100,000. Its 3 skips were tiles catching up after the fully busy machine fell behind.
- Every step back with the DMABuf sink went back 9–27 frames, mostly straight after a jump ahead of 16–31 frames.
- The GL sink kept decoding on the GPU: `libgstva` and the Intel media driver were loaded in the web process in every run.
- With `WEBKIT_GST_DMABUF_SINK_DISABLED=0`, WebKit used its DMABuf sink again: 45 steps back in 70 s, all on the 25 and 28 frames a second tiles. So `0` undoes Ruru's choice.
- A further 20 minutes of the new player with the GL sink, 19.7 of them measured, had no steps back, no dropped frames and no pauses on any tile. Four tiles skipped forward once each.

## Not measured

- **The wall's own screen.** The runs used a second, headless display on the wall machine while Ruru kept playing the real cameras on the monitor.
- **Every frame on screen.** The machine was fully busy, so the recording reached about 33 frames a second. That catches a frame shown out of order, which stays up for at least one screen refresh, but cannot count frames skipped on screen at 25 frames a second.
- **Hours of playback, stream swaps on the wall, and other graphics.** The GL sink was not tried on AMD or Nvidia graphics, on a Raspberry Pi 5, or in the MSE fallback on Windows and macOS.

## How it was measured

- **Stream headers.** A Python script opened go2rtc's MSE WebSocket for each stream and read the SPS from the init segment and each fragment's `tfdt`. No picture was decoded or kept.
- **Stand-in streams.** `ffmpeg` encoded `testsrc2` with libx264, drawing the frame number as 16 blocks and their inverse along the top. A script then removed the VUI `bitstream_restriction` from every SPS, as the cameras send none. A go2rtc 1.9.14 container from the Frigate image served them on the loopback address.
- **Player.** A GTK 3 window (`python3-gi`, WebKit2 4.1) loaded Ruru's `player.ts`, bundled with `rolldown`, on a private `gnome-shell --headless` display. `OverviewActive` was turned off over D-Bus, and the screen was recorded through `org.gnome.Mutter.ScreenCast` into `pipewiresrc`.
- **Counters.** The page read `frames()`, the distance behind and the journal counters, and the runner sampled `/proc` for CPU.
