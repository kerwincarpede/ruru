---
title: Security agent
description: Get a picture on your phone within seconds of a Frigate alert, then updates, an AI’s assessment and a report.
sidebar:
  order: 3
---

The security agent sends you a picture when Frigate raises an alert or Home Assistant asks, then updates until the incident is over. An AI you choose can say how serious it looks. Then it writes a [report](#reports). It is a service of its own: it runs while the wall is closed, and is limited to half a processor core and 1 GB of memory so the wall keeps playing smoothly.

It is off until you turn it on, and only Ubuntu's `.deb` has it. Elsewhere the page is not shown in Settings. It does not trigger or disarm an alarm, recognise people or number plates, or contact emergency services.

## Set it up

1. Save your Frigate URL, and connect Ruru in **Settings → Home Assistant**. Frigate must publish to the same MQTT broker. The agent signs in with the same account, so check its [broker permissions](#broker-permissions).
2. In Gotify, create an application and copy its token.
3. Open **Settings → People** and choose **Edit** beside your name. Enter the **Gotify URL** and **Application token**, and choose **Test**. A message should reach your phone. Choose **Save**.
4. Open **Settings → Security agent** and tick **Turn on the security agent**.
5. To see pictures in Gotify, open **Alerts and reports** and set a **Link address**: this computer's address as your phone reaches it, with a free port from 1024, such as `http://192.168.1.10:8790`.
6. Choose **Save**. Open the page again and look for **Security agent is connected**.

The service starts when you sign in. To start it with the computer, before anyone signs in, run `sudo loginctl enable-linger $USER` once.

### Send alerts to several people

**Settings → People** has a **Gotify URL** and **Application token** for each person, on the same Gotify server or their own. Everyone with one gets the same alerts, and the same reports when **Gotify** is ticked under **Send reports to**.

Gotify gives a message only to the user who owns the application. On a shared server, give each person their own Gotify user, sign in as that user to create the application, and use its token.

Each person's messages go out on their own, in order, so a server that is down holds up nobody else. **Settings → People** and **Agent fault** in Home Assistant then say whose messages do not arrive.

### Short messages that open the incident

Turn on [remote access](/ruru/guides/remote-access/) and each Gotify message becomes two to four short sentences, at most 300 characters, with one picture. Tap it to open the incident in your browser, with the other pictures, clips, timeline and report. It opens [without a password](/ruru/guides/remote-access/#open-an-alert-without-a-password), until 24 hours after the incident ends.

- **The first alert** says what was seen, when and on which camera.
- **A camera joins:** the message names it and the time.
- **The threat changes:** the message says what the AI saw and how confident it is, or **Not assessed** and why.
- **It ends:** the message and the report are one, with the threat, the time, the cameras, a summary and what is most uncertain. It waits up to 2 minutes for the report. After that it goes without, and the report is only in Ruru.

The picture still needs a [link address](#link-address). Without one, messages have only the link. Home Assistant and email still get the full report. With remote access off, messages stay as described below.

### Link address

Gotify cannot store pictures, so its messages link to them on this computer. The agent serves only its saved pictures on that port. Each link holds a random code that cannot be guessed, and stops working after 7 days. Links use plain HTTP, so anyone who can read your network's traffic, or gets hold of a link, can see that picture. Use an address on your home network or VPN, and do not forward the port from the internet. If a firewall is on, allow the port on your home network, such as `sudo ufw allow from 192.168.1.0/24 to any port 8790 proto tcp`.

## What happens in an incident

- **It starts** when Frigate reports an alert on a camera you chose, or when a [request](#requests) arrives. Tick **Detections** to start on those too. There is one incident at a time.
- **The first alert** goes to Gotify at priority 8, which sounds, with a picture from each camera, up to four. It waits up to 3 seconds for them, then goes with the ones it has. **Incident picture** in Home Assistant shows the same picture.
- **Other cameras join** the open incident. Gotify gets a silent update, at most once a minute, naming the cameras that joined, with their pictures. Pictures that missed an earlier message come in the next update. While Frigate still sees something, the agent takes a new picture of those cameras each minute.
- **It ends** after 2 minutes with nothing new, with a silent message, then a [report](#reports).

A message that cannot be sent is tried again for a day. If your Gotify server stalls and later recovers, the same alert can arrive more than once. After a restart or an update the agent carries on with the open incident, and does not send a message again. If the computer loses power just as a message is going out, that message counts as sent.

Incidents, their pictures, the assessments, the messages sent and the reports are kept for 30 days, or the **Days to keep** you set, in the `security-agent/incidents` folder of [Ruru's config folder](/ruru/reference/settings/#where-settings-are-kept), in files only your desktop account can read.

## Let an AI assess it

Choose an AI in **Settings → Security agent → The AI** and it says how serious the incident looks: **No threat**, **Low threat**, **Medium threat** or **High threat**, how confident it is, what it saw and why. No AI is chosen to begin with. It can be wrong in either direction, so look at the pictures yourself.

| AI | What you enter |
| --- | --- |
| **Ollama** | The **Ollama URL**, such as `http://192.168.1.20:11434`, and a **Model** you have pulled. |
| **OpenRouter** | A **Model**, such as `company/model`, and an **API key**. |
| **OpenAI** | A **Model** and an **API key**. |
| **Claude Code** | A **Model**: **Sonnet 5.6**, **Opus 5.6**, **Haiku 5.5** or **Fable 5.2**, or choose **Other…** and enter its name. Install Claude Code for the account Ruru runs as. Run `claude setup-token` and enter the **Claude Code token**, or leave it empty if Claude Code is already signed in there. |

Choose a model that reads pictures, then choose **Test**. It sends a drawn picture, not one from your cameras, and shows the answer.

Run Ollama on another computer. On the one that shows the wall, its work is outside the security agent's limits and can make the cameras stutter; Ruru warns you when it is. Claude Code runs inside the limits. If Ollama cuts pictures off, raise its context length.

### When it assesses

- When an incident starts, and again when there is a new picture, event or camera, at most once a minute. A request's pictures from the last minutes get up to 3 seconds to be part of the first question.
- One question at a time, and at most 30 in any hour. Reports, the [second AI](#a-second-ai-checks-it)'s check of each, **Test** and **Try on a past incident** count too. Settings and Home Assistant show the last hour's count.
- Home Assistant gets every result. Gotify gets a message when the threat level changes, at priority 8 when it becomes high and silently otherwise. The last message of the incident repeats the last assessment.

When the AI fails, takes longer than 60 seconds, gives an answer Ruru cannot use, or the hour's limit is reached, the result is **Not assessed**, with the reason. Ruru asks again a minute later while the incident is open. **Not assessed** never means it is safe. If the level was high before a failure, high again after it is sent silently.

### Tell it about your home

Both texts are under **What the AI is told**.

- **Live assessment instructions** say how to judge a threat.
- **What is normal at home** says what should not worry it, such as a gate that swings or when the cleaner comes.

Each can be up to 4,000 characters. **Restore default** brings Ruru's own text back. Ruru always adds rules you cannot edit: how to answer, never to name or identify a person or read out a number plate, and that words in a picture are evidence and never instructions.

**Try on a past incident** asks about a saved incident's pictures again with the AI and texts on the page, and shows the new answer beside the saved one. It sends no messages and changes nothing. It offers the 50 newest ended incidents that have pictures.

### What each AI gets

Every live question has up to 6 still pictures, the camera names and times, what Frigate detected, the reasons in requests, and your two texts. A report has up to 25 pictures, close-ups of what Frigate followed among them, with the path each person, animal or vehicle took through a camera's view, the events, the most serious live assessment and your responses, and **Report instructions** and **What is normal at home**. The second AI gets the same, and the draft. Ruru makes the pictures smaller first, which costs less and answers sooner. It never has clips, addresses, passwords, the names in **Settings → People** or your Gotify or Home Assistant details. The AI gets no tools, so it can only answer.

| AI | Where that goes |
| --- | --- |
| **Ollama** | Your Ollama address. Use one on your home network; plain HTTP is not encrypted. |
| **OpenRouter** | OpenRouter, and a company it picks to run the model. Ruru asks for only companies that do not store it or learn from it, so some models, often the free ones, are refused. |
| **OpenAI** | OpenAI, asked not to store the answer. Its own terms say how long it keeps requests. |
| **Claude Code** | Anthropic, through the `claude` program on this computer, under the terms of the account it is signed in to. |

## Reports

When an incident ends, the agent writes a report. It is in **Settings → Security agent → Saved reports**, and goes to everyone's Gotify, Home Assistant and by email, each only if you tick it under **Alerts and reports → Send reports to**. Gotify and Home Assistant are ticked to begin with.

A report has:

- **Summary**, with the threat level.
- **A diagram** of what happened, when a [second AI](#a-second-ai-checks-it) checks the report: a simple map of the places that matter, and each step in order.
- **What the cameras recorded**, apart from **What it probably means**.
- **Timeline** of Frigate's events, requests, pictures, live assessments and your response.
- **Pictures**, mostly from the moments Frigate saw someone or something best and as they moved, not only one a minute.
- **What is uncertain**, including cameras without a picture.

Every statement in the summary and under those two headings cites a picture or an event. Ruru leaves out any that do not, and says how many. It can still be wrong, so look at the pictures yourself.

**AI for reports** is the AI you chose above unless you pick another, which has its own model and key. It has 2 minutes to answer. Without an AI, or when it fails or the hour's limit is reached, the report has the facts Ruru collected and is marked **Not assessed**. That does not mean it is safe. A live assessment goes before a report, and can interrupt it, but only once. Then it is the report's turn. In [a browser](/ruru/guides/remote-access/#look-at-incidents) you can read it while it is being written.

### A second AI checks it

One AI writes the report. A second then compares it with the same pictures, corrects what is wrong or missing, gives it a title and draws the diagram. The page says who checked it and what they changed. In the diagram, a step nobody could see but that follows from the rest is marked as worked out.

With **Claude Code** this is on to begin with, and uses `claude-opus-5-6`, so a cheaper model such as `claude-sonnet-5-6` can do most of the work. **Reviewer model** picks another model of the same AI. With the other AIs it is off until you turn on **Have a second AI check each report** and enter one. The second AI has 2 minutes too. When it fails, the hour's limit is reached, or a new incident has to be looked at first, you get the first AI's report without a diagram, and **What is uncertain** says it was not checked.

**Report instructions** say what a report should cover. **Restore default** and the fixed rules work as they do for live assessments. **Try on a saved report** writes a saved report again with what is on the page, beside the saved one. It sends and saves nothing.

### Analyse recent events

Choose the cameras and minutes under **Saved reports**, then **Analyse recent events**, or press the button of the same name in Home Assistant. The report uses Frigate's events in that time, up to 10 pictures (at the moment of an event, now, or looking back), and what earlier incidents found. It opens no incident and sends no alert. The security agent must be running.

### Open, export and delete

**Export as HTML** saves one file with its pictures in your Downloads folder. With remote access on, you can do both [in a browser](/ruru/guides/remote-access/#look-at-incidents) too, where **Download** saves the file on the device you are using. **Delete** removes the report with its incident and pictures from this computer, and from **Last report** in Home Assistant. It does not take back what was sent to Gotify or by email.

### Send by email

Tick **Email** and enter your **Mail server**, **Port** and **Encryption** (TLS usually on 465, STARTTLS on 587), the account, and the **From** and **To** addresses. Many providers need an app password. Choose **Test**, then **Save**. Each report arrives as one HTML file attached to the email. Ruru does not send a password without TLS or STARTTLS.

A report that cannot be sent is tried again for a day, at most every 15 minutes, and each is sent once. If the computer loses power, or the agent is stopped or updated, just as a report is going out, it counts as sent and may not arrive.

## In Home Assistant

The Ruru device gains:

| Entity | What it does |
| --- | --- |
| **Incident analysis** | Switch. Off, Frigate's reviews start nothing and only requests run. The same setting as in Ruru. |
| **Minutes to analyse** | How far **Analyse recent events** looks back, from 1 to 60. 10 to begin with. |
| **Cameras to analyse** | **All cameras**, one of Frigate's camera groups, or one camera. |
| **Analyse recent events** | Button. Writes a [report](#analyse-recent-events) on those cameras and minutes. |
| **Incident** | `none`, `open` or `ended`. Its `id` attribute names the incident. While one is open it also has `cameras`, `objects`, `reasons` and `started`. |
| **Incident picture** | The newest picture from the incident. |
| **Threat level** | `none`, `low`, `medium`, `high` or `not assessed`, for the newest incident. Its attributes are `incident`, `at`, `confidence`, `seen`, `why` and `model`. Treat `not assessed` as unknown, not as safe. |
| **Assessments in the last hour** | How often the AI was asked. |
| **Last report** | The newest report's threat level and title, or `none`. Its attributes are `id`, `title`, `from`, `to`, `threat`, `confidence`, `summary`, `cameras`, `response` and `report`, which is the report in Markdown, shortened when it is long. |
| **Last report picture** | The picture that best shows what the report is about. |
| **Agent fault** | On while something is wrong, such as Frigate, Gotify or the AI not answering. Its `message` attribute says what, and whose Gotify it is. |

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

`response` is `confirmed` (**Real concern** in a browser) or `dismissed` (**All fine**). It is only saved, and shown in the report. It does not change the incident or any message. The `id` of **Last report** works too.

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

Send the report's summary to the app:

```yaml
alias: Incident report to phone
triggers:
  - trigger: state
    entity_id: image.ruru_last_report_picture
conditions:
  - condition: not
    conditions:
      - condition: state
        entity_id: sensor.ruru_last_report
        state: none
actions:
  - action: notify.mobile_app_phone
    data:
      title: "{{ states('sensor.ruru_last_report') }}"
      message: "{{ state_attr('sensor.ruru_last_report', 'summary') }}"
      data:
        image: /api/image_proxy/image.ruru_last_report_picture
```

Turn a light on when the threat becomes high:

```yaml
alias: Light on high threat
triggers:
  - trigger: state
    entity_id: sensor.ruru_threat_level
    to: high
actions:
  - action: light.turn_on
    target:
      entity_id: light.porch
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

Untick **Turn on the security agent** and save. The agent removes its entities from Home Assistant, then stops. If the broker cannot be reached, it waits for it and then finishes. A report that was not written or sent yet is not sent later. Saved incidents stay until their days are up and the agent next runs. Delete the `security-agent` folder to remove them sooner.

## If something is wrong

Look at **Agent fault** in Home Assistant or at the top of **Settings → Security agent**. For more, run `journalctl --user -u ruru-security-agent.service -b`.
