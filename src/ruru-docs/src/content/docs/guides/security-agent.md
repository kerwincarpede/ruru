---
title: Security agent
description: Get a picture on your phone within seconds of a Frigate alert, then updates until it is over.
sidebar:
  order: 3
---

The security agent sends you a picture when Frigate raises an alert or Home Assistant asks, then updates until the incident is over. It is a service of its own: it runs while the wall is closed, and is limited to half a processor core and 1 GB of memory so the wall keeps playing smoothly.

It is off until you turn it on, and only Ubuntu's `.deb` has it. Elsewhere the page is not shown in Settings. It does not trigger or disarm an alarm, recognise people or number plates, or contact emergency services.

## Set it up

1. Save your Frigate URL, and connect Ruru in **Settings → Home Assistant**. Frigate must publish to the same MQTT broker. The agent signs in with the same account, so check its [broker permissions](#broker-permissions).
2. In Gotify, create an application and copy its token.
3. Open **Settings → Security agent** and tick **Turn on the security agent**.
4. Enter the **Gotify URL** and **Application token**, and choose **Test**. A message should reach your phone.
5. To see pictures in Gotify, set a **Link address**: this computer's address as your phone reaches it, with a free port from 1024, such as `http://192.168.1.10:8790`.
6. Choose **Save**. Open the page again and look for **Security agent is connected**.

The service starts when you sign in. To start it with the computer, before anyone signs in, run `sudo loginctl enable-linger $USER` once.

### Link address

Gotify cannot store pictures, so its messages link to them on this computer. The agent serves only its saved pictures on that port. Each link holds a random code that cannot be guessed, and stops working after 7 days. Links use plain HTTP, so anyone who can read your network's traffic, or gets hold of a link, can see that picture. Use an address on your home network or VPN, and do not forward the port from the internet. If a firewall is on, allow the port on your home network, such as `sudo ufw allow from 192.168.1.0/24 to any port 8790 proto tcp`.

## What happens in an incident

- **It starts** when Frigate reports an alert on a camera you chose, or when a [request](#requests) arrives. Tick **Detections** to start on those too. There is one incident at a time.
- **The first alert** goes to Gotify at priority 8, which sounds, with a picture from each camera, up to four. It waits up to 3 seconds for them, then goes with the ones it has. **Incident picture** in Home Assistant shows the same picture.
- **Other cameras join** the open incident. Gotify gets a silent update, at most once a minute, naming the cameras that joined, with their pictures. Pictures that missed an earlier message come in the next update. While Frigate still sees something, the agent takes a new picture of those cameras each minute.
- **It ends** after 2 minutes with nothing new, with a silent message.

A message that cannot be sent is tried again for a day. After a restart or an update the agent carries on with the open incident, and does not send a message again. If the computer loses power just as a message is going out, that message counts as sent.

Incidents, their pictures and the messages sent are kept for 30 days in the `security-agent/incidents` folder of [Ruru's config folder](/ruru/reference/settings/#where-settings-are-kept), in files only your desktop account can read.

## In Home Assistant

The Ruru device gains:

| Entity | What it does |
| --- | --- |
| **Incident analysis** | Switch. Off, Frigate's reviews start nothing and only requests run. The same setting as in Ruru. |
| **Minutes to analyse** | How far **Analyse recent events** looks back, from 1 to 60. 10 to begin with. |
| **Cameras to analyse** | **All cameras**, one of Frigate's camera groups, or one camera. |
| **Analyse recent events** | Button. Sends a request for those cameras and minutes. |
| **Incident** | `none`, `open` or `ended`. Its `id` attribute names the incident. While one is open it also has `cameras`, `objects`, `reasons` and `started`. |
| **Incident picture** | The newest picture from the incident. |
| **Agent fault** | On while something is wrong, such as Frigate or Gotify not answering. Its `message` attribute says what. |

### Requests

Alarms such as a gate beam often go off without Frigate noticing. Publish a request and the agent takes a picture of each camera now, and up to three more from Frigate's recordings of the last minutes. Publish to `ruru/<device id>/security/request`:

```json
{"cameras": ["front_door"], "minutes": 10, "reason": "Gate beam"}
```

Name `cameras`, or one of Frigate's camera groups with `"group": "Front"`, but not both. `minutes` is from 1 to 60. `reason` is up to 200 characters and becomes the message's title. Requests work with **Incident analysis** off. During an open incident, a request's cameras join it.

Publish without retain. The agent ignores retained and redelivered messages. A malformed request, or one for a camera or group Frigate does not have, is refused and turns **Agent fault** on until the next good request.

### Responses

Publish to `ruru/<device id>/security/response` to save your answer with the incident:

```json
{"incident": "<id>", "response": "confirmed"}
```

`response` is `confirmed` or `dismissed`. It is only saved. It does not change the incident or any message.

## Example automations

Find the device id in `settings.json` (`deviceId`) or in the topics of the Ruru device. Check the entity ids in your Home Assistant; these are examples.

Ask for pictures when a beam is broken:

```yaml
alias: Gate beam pictures
triggers:
  - trigger: state
    entity_id: binary_sensor.gate_beam
    to: "on"
actions:
  - action: mqtt.publish
    data:
      topic: ruru/<device id>/security/request
      payload: '{"cameras": ["front_door"], "minutes": 10, "reason": "Gate beam"}'
      qos: 1
      retain: false
```

Turn **Incident analysis** on when everyone has left, and off when someone is home:

```yaml
alias: Incident analysis while away
triggers:
  - trigger: state
    entity_id: zone.home
actions:
  - action: "switch.turn_{{ 'on' if states('zone.home') | int(0) == 0 else 'off' }}"
    target:
      entity_id: switch.ruru_incident_analysis
```

Send the picture to the Home Assistant app:

```yaml
alias: Incident picture to phone
triggers:
  - trigger: state
    entity_id: image.ruru_incident_picture
conditions:
  - condition: state
    entity_id: sensor.ruru_incident
    state: open
actions:
  - action: notify.mobile_app_phone
    data:
      title: "{{ state_attr('sensor.ruru_incident', 'reasons') | default([], true) | first | default('Camera alert', true) }}"
      message: "{{ state_attr('sensor.ruru_incident', 'cameras') | default([], true) | join(', ') }}"
      data:
        image: /api/image_proxy/image.ruru_incident_picture
        tag: ruru-incident
```

In Node-RED, use an **mqtt out** node with the same topics and payloads, QoS 1 and retain off.

## Broker permissions

With the Mosquitto broker add-on, a Home Assistant user can read and write every topic unless you set up an access control list, so there is nothing to add. On a broker that limits each account, Ruru's account also needs:

```text
topic read frigate/reviews
topic read homeassistant/status
topic read ruru/<device id>/security/request
topic read ruru/<device id>/security/response
topic read ruru/<device id>/security/command/+
topic write ruru/<device id>/security/#
topic write homeassistant/+/<device id>/+/config
```

Home Assistant needs to read `ruru/<device id>/security/#` and write the request, response and command topics. Anyone who can write them can start incidents and message your phone. If your broker limits message sizes, allow 2 MB for pictures.

The agent connects as `ruru-<device id>-security`, beside the wall. Changing the connection in **Settings → Home Assistant** changes it for the agent too.

## Turn it off

Untick **Turn on the security agent** and save. The agent removes its entities from Home Assistant, then stops. If the broker cannot be reached, it waits for it and then finishes. Saved incidents stay until they are 30 days old and the agent next runs. Delete the `security-agent` folder to remove them sooner.

## If something is wrong

Look at **Agent fault** in Home Assistant or at the top of **Settings → Security agent**. For more, run `journalctl --user -u ruru-security-agent.service -b`.
