---
title: Security agent
description: Get a picture on your phone within seconds of a Frigate alert, then updates, an AI’s assessment and a report.
sidebar:
  order: 3
---

The security agent sends you a picture when Frigate raises an alert or Home Assistant asks, then updates until the incident is over. An AI you choose can check that a person or vehicle is really there first, and say how serious it looks. It can also give your alarm [one sensor to trust](#check-the-cameras-for-your-alarm). Then it writes a [report](#reports). It is a service of its own: it runs while the wall is closed, and is limited to half a processor core and 1 GB of memory so the wall keeps playing smoothly.

:::note
The security agent needs Ruru 0.17.3 or newer, and **Settings → People** 0.24.0 or newer. Find your version in **Settings → Updates**. A newer one can be on the [Edge channel](/ruru/get-started/updates/#stable-and-edge) before it is Stable.
:::

It is off until you turn it on, and only Ubuntu's `.deb` has it. Elsewhere the page is not shown in Settings. It does not control Home Assistant or disarm an alarm, recognise people or number plates, or contact emergency services.

## Set it up

1. Save your Frigate URL, and connect Ruru in **Settings → Home Assistant**. Frigate must publish to the same MQTT broker. The agent signs in with the same account, so check its [broker permissions](#broker-permissions).
2. In Gotify, create an application and copy its token.
3. Open **Settings → People**, choose your name, then **Edit**. Enter the **Gotify URL** and **Application token**, and choose **Test**. A message should reach your phone. Choose **Save**.
4. Open **Settings → Security agent** and switch on **Turn on the security agent**.
5. To see pictures in Gotify, open **Alerts and reports** under **More** and set a **Link address**: this computer's address as your phone reaches it, with a free port from 1024, such as `http://192.168.1.10:8790`.
6. Choose **Save**. Open the page again and look for **Security agent is connected**.

The service starts when you sign in. To start it with the computer, before anyone signs in, run `sudo loginctl enable-linger $USER` once.

### Send alerts to several people

**Settings → People** has a **Gotify URL** and **Application token** for each person, on the same Gotify server or their own. Everyone with one gets the same alerts, and the same reports when **Gotify** is ticked under **Send reports to**.

Gotify gives a message only to the user who owns the application. On a shared server, give each person their own Gotify user, sign in as that user to create the application, and use its token.

Each person's messages go out on their own, in order, so a server that is down holds up nobody else. **Settings → People** and **Agent fault** in Home Assistant then say whose messages do not arrive.

### Short messages that open the incident

Turn on [remote access](/ruru/guides/remote-access/) and each Gotify message becomes two to four short sentences, at most 300 characters, with one picture. Tap it to open the incident in your browser, with the other pictures, clips, timeline and report. It opens [without a password](/ruru/guides/remote-access/#open-an-alert-without-a-password), until 24 hours after the incident ends.

- **The first alert** says what was seen, when and on which camera. With an AI, an alert from Frigate waits until the AI [confirms](#what-is-confirmed) it.
- **A camera joins:** the message names it and the time.
- **The threat changes:** the message says what the AI saw and how confident it is.
- **It ends:** the message and the report are one, with the threat, the time, the cameras, a summary and what is most uncertain. It waits up to 2 minutes for the report. After that it goes without, and the report is only in Ruru.

The picture still needs a [link address](#link-address). Without one, messages have only the link. Home Assistant and email still get the full report. With remote access off, messages stay as described below.

### Link address

Gotify cannot store pictures, so its messages link to them on this computer. The agent serves only its saved pictures on that port. Each link holds a random code that cannot be guessed, and stops working after 7 days. Links use plain HTTP, so anyone who can read your network's traffic, or gets hold of a link, can see that picture. Use an address on your home network or VPN, and do not forward the port from the internet. If a firewall is on, allow the port on your home network, such as `sudo ufw allow from 192.168.1.0/24 to any port 8790 proto tcp`.

## What happens in an incident

- **It starts** when Frigate reports an alert on a camera you chose, or when a [request](#requests) arrives. Tick **Detections** to start on those too. There is one incident at a time.
- **An alert that is already going on** counts too. When **Incident analysis** or your alarm turns on, and when the agent, the broker or Frigate is back after being away, Ruru asks Frigate which alerts are still open and starts on those, with new pictures. It keeps asking until Frigate answers, and **Agent fault** turns on when that takes more than a few seconds. An alert that began more than 12 hours ago is left alone. Without an AI, an alert from before **Incident analysis** turned on counts only once someone is there, so your own alert as you leave does not sound. That is a person Frigate still tracks in it, anything still there that has moved since, or anyone or anything that came after that, even if it has left again. With **Detections** ticked, what Frigate calls a detection counts too. Ruru looks again every 5 seconds until someone is there or the alert ends. If Frigate saves neither recordings nor snapshots for that camera, Ruru cannot tell and the alert counts.
- **The first alert** goes to Gotify at priority 8, which sounds, with a picture from each camera, up to four. It waits up to 3 seconds for them, then goes with the ones it has. With an AI, that is only so for a [request](#requests): an alert from Frigate sends nothing until the AI [confirms](#what-is-confirmed) it. **Incident picture** in Home Assistant shows the same picture.
- **The seconds before** count too. When a camera joins, the agent takes a picture from Frigate's recording 5 seconds before the trigger, or the **Seconds before the trigger** you set. Frigate saves its recordings a little late, so the agent keeps trying for half a minute.
- **Other cameras join** the open incident. Gotify gets a silent update, at most once a minute, naming the cameras that joined, with their pictures. Pictures that missed an earlier message come in the next update. While Frigate still sees something, the agent takes a new picture of those cameras each minute.
- **It ends** after 2 minutes with nothing new, with a silent message, then a [report](#reports).

A message that cannot be sent is tried again for a day. If your Gotify server stalls and later recovers, the same alert can arrive more than once. After a restart or an update the agent carries on with the open incident, and does not send a message again. If the computer loses power just as a message is going out, that message counts as sent.

### One video of each incident

While [remote access](/ruru/guides/remote-access/) is on, the agent also keeps the footage of each incident as one video on this computer, so you can [watch it in a browser](/ruru/guides/remote-access/#watch-the-footage) without waiting for Frigate, and after Frigate has deleted its recordings.

- **It starts early**, 5 seconds before the trigger, or the **Seconds before the trigger** you set.
- **It grows** as Frigate saves its recordings, so the first part is there while the incident goes on, and usually all of it by the end.
- **It has each camera** that Frigate saw something on, and those a request names as [near](#requests). Cameras that saw something at the same moment [play side by side](/ruru/guides/remote-access/#watch-the-footage). An alarm or a request without any events has 30 seconds of the cameras it asked about.
- **Parts that Frigate no longer has are left out.** The video then says **Parts missing**, and the rest keeps its right time.
- **It has limits:** 5 minutes at a time from one camera, 20 minutes in all, and 1 GB. An alert, an alarm or a request after those 5 minutes starts another 5. When all of it does not fit, those moments go first. All the videos together take at most 20 GB, and the oldest go first. Their pictures and reports stay.

An older incident, such as one from before remote access was on, has no video. An admin can [make it](/ruru/guides/remote-access/#make-a-video-of-an-older-incident) for as long as Frigate still has the recordings.

The video is Frigate's own recording, not made smaller, so your cameras must record in H.264. A camera that records in H.265 is left out, and you can still play its clips from Frigate.

Incidents, their pictures and videos, the assessments, the messages sent and the reports are kept for 30 days, or the **Days to keep** you set, in the `security-agent/incidents` folder of [Ruru's config folder](/ruru/reference/settings/#where-settings-are-kept), in files only your desktop account can read.

## Let an AI assess it

Choose an **AI** in **Settings → Security agent → Looks while it happens** and it says whether a person or vehicle is really there, where it is, and how serious the incident looks: **No threat**, **Low threat**, **Medium threat** or **High threat**, how confident it is, what it saw and why. No AI is chosen to begin with. It can be wrong in either direction, so look at the pictures yourself.

| AI | What you enter |
| --- | --- |
| **Ollama** | The **Ollama URL**, such as `http://192.168.1.20:11434`, and a **Model** you have pulled. |
| **OpenRouter** | A **Model**, such as `company/model`, and an **API key**. |
| **OpenAI** | A **Model** and an **API key**. |
| **Claude Code** | A **Model**: **Sonnet 5.6**, **Opus 5.6**, **Haiku 5.5** or **Fable 5.2**, or choose **Other…** and enter its name. Install Claude Code for the account Ruru runs as. Run `claude setup-token` and enter the **Claude Code token**, or leave it empty if Claude Code is already signed in there. |

Choose a model that reads pictures, then choose **Test**. It sends a drawn picture, not one from your cameras, and shows the answer.

Run Ollama on another computer. On the one that shows the wall, its work is outside the security agent's limits and can make the cameras stutter; Ruru warns you when it is. Claude Code runs inside the limits. If Ollama cuts pictures off, raise its context length.

### When it assesses

- When Frigate reports something on a camera, and again a minute later while Frigate still sees it. When what was only a detection becomes an alert, it asks again at once, with pictures from that moment. A request is asked about once, with its pictures from the last minutes. When those come later, or are more than 10 minutes old, and nothing is confirmed yet, they get one more question. Requests for the same cameras that come while the AI is still answering get one more question together.
- One question at a time, and at most 30 in any hour. Reports, the [second AI](#a-second-ai-checks-it)'s check of each, an [AI cut](/ruru/guides/remote-access/#let-an-ai-cut-the-video), **Test** and **Try on a past incident** count too. Settings and Home Assistant show the last hour's count. Checks for your alarm are [faster and counted apart](#check-the-cameras-for-your-alarm).
- Home Assistant gets every result.

When the AI fails, takes longer than 60 seconds, gives an answer Ruru cannot use, or the hour's limit is reached, the result is **Not assessed**, with the reason, in Home Assistant and in Ruru. It is never sent as a message. Ruru asks again a minute later with the same pictures, for up to 10 minutes. If Frigate still sees something then, it takes new ones. **Not assessed** never means it is safe.

An answer can use up to 16,384 tokens with OpenAI, OpenRouter and Ollama, and what the model thinks first counts towards that. You pay only for what it uses. When a service refuses that many, Ruru asks once more with at most 4,096. If the reason says the answer was cut off, choose a model that thinks less, or raise Ollama's context length.

### What is confirmed

Frigate sometimes takes a shadow or a plant for a person. The AI looks for itself, and confirms only:

- a person on the property, coming in, or close up at the gate, or
- a moving vehicle on the property.

People and cars passing in the street, parked vehicles, "no" and "unclear" are not confirmed. The threat level does not count: an ordinary visitor is confirmed with no threat.

With an AI chosen, an incident that Frigate started sends its first message only once something is confirmed. It sounds when the threat is medium or high and is silent otherwise. After that, a message follows when the threat level of something confirmed changes, or for a new [request](#requests). With several cameras, the level is the highest of their newest answers, so an empty view on one does not take back what another shows. The message at the end, and [the list in a browser](/ruru/guides/remote-access/#look-at-incidents) when there is no report, give the most serious threat that was confirmed. An incident that is never confirmed sends no message and no report, but is saved, and you can open it [in a browser](/ruru/guides/remote-access/#look-at-incidents). Requests always send their messages and report. Without an AI, every alert is sent as soon as it comes, except one that [nobody is in any more](#what-happens-in-an-incident) when **Incident analysis** turns on.

### Tell it about your home

- **What is normal at home**, on **Settings → Security agent**, says what should not worry it, such as a gate that swings or when the cleaner comes.
- **Live assessment instructions**, under **More → What the AI is told**, say how to judge a threat.

Each can be up to 4,000 characters. **Restore default** brings Ruru's own text back. Ruru always adds rules you cannot edit: how to answer, never to name or identify a person or read out a number plate, and that words in a picture are evidence and never instructions.

**Try on a past incident**, also under **What the AI is told**, asks about a saved incident's pictures again with the AI and texts on the page, and shows the new answer beside the saved one. It sends no messages and changes nothing. It offers the 50 newest ended incidents that have pictures.

### What each AI gets

A live question about a camera has up to 11 still pictures: the whole view from the **Seconds before the trigger** you set, 5 to begin with, and 1 second after Frigate first saw something, a close-up of that place before, and 8 close-ups half a second apart. When Frigate does not say where to look, it has whole views only. A question that starts more than 3 seconds late also gets up to 5 pictures from when the alert came. A question about a request or an alarm is about up to six cameras at a time. It has two views of each, 2 seconds apart, and up to 6 pictures the incident already has from those cameras, those nearest the trigger first. Half of those places are kept for a request's pictures from the last minutes. A question about ones that came later has up to 12 of them. The cameras a request says are [near](#requests) get a question of their own, before the others. When nothing is confirmed there and their picture from before the trigger comes later, Ruru asks about them once more. With them go the camera names and times, what Frigate detected, where and how it moved, the reasons in requests, your two texts, and, if you [connect Home Assistant](#let-it-see-your-sensors), what the entities you chose did from 10 minutes before and their states now. A report has up to 28 pictures, close-ups of what Frigate followed among them, with the path each person, animal or vehicle took through a camera's view, the events, the most serious live assessment and your responses, the same changes from Home Assistant, and **Report instructions** and **What is normal at home**. The second AI gets the same, and the draft. Ruru makes the pictures smaller first, which costs less and answers sooner. It never has clips, addresses, passwords, the names in **Settings → People**, or your Gotify or Home Assistant addresses and tokens. The AI gets no tools, so it can only answer.

| AI | Where that goes |
| --- | --- |
| **Ollama** | Your Ollama address. Use one on your home network; plain HTTP is not encrypted. |
| **OpenRouter** | OpenRouter, and a company it picks to run the model. Ruru asks for only companies that do not store it or learn from it, so some models, often the free ones, are refused. |
| **OpenAI** | OpenAI, asked not to store the answer. Its own terms say how long it keeps requests. |
| **Claude Code** | Anthropic, through the `claude` program on this computer, under the terms of the account it is signed in to. |

### What it costs

Ruru keeps how many tokens the AI used for each incident, and what that cost. It counts every live question, alarm check, report, second AI's check and [AI cut](/ruru/guides/remote-access/#let-an-ai-cut-the-video), from what the AI itself returns with its answer, so it asks nothing extra. **Test**, **Try on a past incident** and **Try on a saved report** are not counted. An admin sees it [in a browser](/ruru/guides/remote-access/#open-an-incident) at the end of an incident's **Details**, under **AI cost**, such as "$0.03 Estimated" and "21K Tokens".

| AI | Cost in US dollars |
| --- | --- |
| **Claude Code** | Claude Code's own estimate, from its list of API prices. With a Claude subscription, that is not what you are billed. |
| **OpenRouter** | What OpenRouter charged. With your own provider key there, that provider's charge is added. |
| **OpenAI** and **Ollama** | Tokens only. Neither reports a cost. |

- **At least** means that Ruru does not know everything: a question was cut off, by a new incident or because the AI took too long, an AI did not report all it used or what it cost, or part of the record could not be saved. The amounts are then rounded down.
- **No price** means that the AI did not say what it cost.
- **Not known** means that the AI was asked, but Ruru has no figures for it.
- **Not recorded** is an incident from before Ruru kept this.

The record is on Ruru's computer with the incident, and is deleted with it.

## Let it see your sensors

A door that opened or a beam that broke helps the AI understand the pictures. Ruru can follow the Home Assistant entities you choose. It only reads them, and never controls anything.

1. In Home Assistant, open your profile, and create a long-lived access token under **Security**.
2. In Ruru, open **Settings → Security agent → More → Home Assistant and the alarm**. Enter the **Home Assistant address**, such as `http://homeassistant.local:8123`, and the **Home Assistant token**, and choose **Test**.
3. Tick the **Sensors** that say something about people coming and going, such as doors, locks, beams and motion, and those that can [set off your alarm](#which-sensor-set-off-the-alarm). Then choose **Save**.

Only the entities you choose, and the alarm, are followed or sent to the AI. The alarm itself can name [one more](#which-sensor-set-off-the-alarm), in messages and on the incident. **Test** reads the full list once, to show it to you. People and their phones are sent as home or away, never by name. Other entities go by their name in Home Assistant, so do not choose one whose name says who someone is.

The token can do whatever its user can, so keep it as safe as a password. Ruru keeps it in a file only your desktop account can read. To limit what it could be used for, create it as a Home Assistant user who is not an administrator.

When Home Assistant does not answer, **Agent fault** turns on and Ruru keeps trying. Questions do not wait for it: the AI is told that changes may be missing.

## Check the cameras for your alarm

Frigate's own sensors can set off an alarm for a shadow. **Threat detected** is one sensor for your alarm to use instead. It turns on when the AI [confirms](#what-is-confirmed) a person or vehicle while **Incident analysis** is on, whatever the threat level. If you choose your alarm in Ruru, it also does so while the alarm is on.

You can set it up in two ways. In both, [choose an AI](#let-an-ai-assess-it), and in your alarm, such as Alarmo, add **Threat detected** as a sensor and take out Frigate's sensors for those cameras. Home Assistant shows it as **Detected** or **Clear**.

Alarmo takes it for a motion sensor, which counts only in **Armed Away** and **Armed Vacation** until you tick the other modes, such as **Armed Night**. Turn **Use entry delay** off there if it should sound at once, and leave **Always on** off, or it sounds with the alarm off too. If you added the sensor before Ruru showed it as **Detected** or **Clear**, remove it from Alarmo and add it again: Alarmo took it for a smoke detector then, with **Always on** on.

### With Incident analysis

Leave **Incident analysis** on, or have an automation turn it on when your alarm is armed and off when it is disarmed. Ruru needs nothing else from Home Assistant, and every camera it [assesses](#when-it-assesses) counts. It looks again a minute after each answer, and at most 30 times an hour, so someone it cannot make out at first is confirmed later than with your alarm chosen.

### With your alarm chosen in Ruru

Ruru then checks more often while the alarm is on, and knows when another sensor set it off.

1. [Connect Home Assistant](#let-it-see-your-sensors).
2. Under **More → Home Assistant and the alarm**, choose your **Alarm** and the **Alarm cameras**, and choose **Save**. The same cameras count in every armed mode, and only they turn **Threat detected** on, also through **Incident analysis**.

While the alarm is on:

- **Every alert about a person or vehicle** on those cameras is checked, even with **Incident analysis** off. An answer usually takes 6 to 9 seconds, and Ruru waits for a slow one.
- **After "no" or "unclear"** it checks again 5 seconds later with new pictures, for as long as Frigate still sees something. After a confirmation it checks again within 45 seconds, sooner when the AI is slow, so that **Threat detected** stays on while someone is there.
- **When the AI fails** it asks again with the same pictures after 5 seconds, then less often, for up to 10 minutes. After that it takes new pictures if Frigate still sees something. An answer about pictures older than that does not turn **Threat detected** on, also when a request asked for them. When an answer finds someone but comes too late for one of its pictures, Ruru checks again at once with only new ones.
- **At most 60 checks an hour**, repeats included. They do not use up the 30 other assessments.
- **When Ruru cannot check the cameras**, one message with sound says so, and why: the AI fails, Frigate gives no pictures, the pictures cannot be saved, or the hour's 60 checks are used up. It rings again only for another of these, or for another camera without pictures while the others work. One silent message says when Ruru can check again. After the 60 checks, that is once half of them are free.

**Threat detected** stays on for 60 seconds after the last confirmation, and turns off at once when the alarm is turned off, or **Incident analysis** is turned off with the alarm off or not chosen. When the alarm or **Incident analysis** turns on, it takes a new confirmation, and pictures from before that do not count, so whoever was seen leaving does not set it off. Someone who is still in view does count. It is off after a restart, and unavailable without an AI chosen.

The alarm is on in any armed mode, during the entry delay and while it is going off, but not in the time you have to leave. While Home Assistant cannot be reached, also after a restart, the last state Ruru saw counts. If it never saw one, the alarm counts as off.

**If you rename or replace your alarm in Home Assistant**, choose it again in Ruru. Until then Ruru does not know when it is on. When Home Assistant answers but has not had the chosen alarm for 3 minutes, **Agent fault** and the page say so, and the alarm counts as off. **Test** says it at once. When the alarm is there but has been unavailable or unknown for 3 minutes, **Agent fault** and the page say that too, and the last state still counts.

**If you rename a camera in Frigate**, or remove it, choose it again under **Alarm cameras** and **What to watch**. Until then Ruru does not check it. **Agent fault** and the page name it, and both lists mark it **not in Frigate**. A camera that is only turned off in Frigate does not count as gone.

**When another sensor sets the alarm off**, Ruru sends a message at once with sound, also without an AI, and has the AI look at all the alarm cameras, or at every camera when Frigate has none of them on. Only an alarm camera turns **Threat detected** on. If **Threat detected** was on when the alarm went off, or when its entry delay began, the alarm is Ruru's own and starts nothing new, unless Ruru knows that [another sensor](#which-sensor-set-off-the-alarm) set it off, also together with **Threat detected**. Ruru knows its own sensor by the end of its entity ID, `_threat_detected`, so keep that when you rename it. When another sensor takes over during the entry delay, or Ruru was not connected and cannot tell that it is still the same delay, it counts as another sensor's. It also warns about an alarm it finds still going off after it was not connected, unless it is the one it already told you about. When Home Assistant restarts during an alarm, you can get that message twice.

An AI can miss someone, and needs your network and often the internet. Keep the door, window and motion sensors in your alarm.

### Which sensor set off the alarm

The message and the incident name the sensor: **Alarm: Main gate beam**. Ruru learns it from Home Assistant in two ways:

- **An automation set off the alarm.** Ruru names the sensor that started the automation, if you ticked it under **Sensors**. So tick every sensor that can set off your alarm. Choose the real sensors, not helpers: Ruru can name a helper that an automation sets at a fixed time by mistake.
- **Alarmo's own sensor set it off.** Ruru names it, also when you did not tick it. It then has no name from Home Assistant, so Ruru makes one from its entity ID. It does the same when the name in Home Assistant is itself an entity ID.

Ruru never guesses from what moved at about the same time. The incident says **Alarm: Sensor not known**, and the message that the alarm went off and the sensor is not known, when:

- the sensor that started the automation is not ticked;
- it was set off by hand, by Node-RED, at a set time, or through a second automation;
- an automation, a script or someone in Home Assistant changed the ticked entity, such as a helper, because the same action can have changed what really started it;
- two of the ticked entities changed together, and either can have started it. A group that lists the other one does not count;
- someone set it off by hand during an entry delay;
- your alarm is Alarmo's panel for several areas, and a sensor set it off without an entry delay. That panel can also list a sensor that was open when an area failed to arm. Alarmo before 1.10.20 does not say whether a panel is for one area, so there it is the same with one;
- Ruru was not connected to Home Assistant at that moment, or Home Assistant restarted, and it can no longer tell;
- the incident is from an older Ruru.

When the alarm goes off again during the same incident, the incident names the sensors of all of them. It keeps the first and the last 31. When one of them is not known, it says so: **Alarm: Main gate beam, then sensor not known**.

An alarm that reaches Ruru only as a [request](#requests) shows the reason in the request, and no sensor.

The name goes to everyone's Gotify, and to every browser that can open the incident, alert links included, with how the alarm was set, such as away. Ruru does not put it in reports or email, or tell the AI which sensor it was. The AI still gets what the sensors you ticked did, so its own words can mention one. A person or phone is only **Person or phone**, never a name. Rename a sensor in Home Assistant if its name, or its entity ID, says who someone is.

## Reports

When an incident ends, the agent writes a report, unless an AI is chosen and [confirmed nothing](#what-is-confirmed) that Frigate reported. It is in **Settings → Security agent → More → Saved reports**, and goes to everyone's Gotify, Home Assistant and by email, each only if it is on under **Alerts and reports → Send reports to**. Gotify and Home Assistant are on to begin with.

A report has:

- **A title** that says what happened. A report on recent events is named after its cameras and minutes instead.
- **Summary**, with the threat level, in a few short sentences.
- **A diagram** of what happened, when a [second AI](#a-second-ai-checks-it) checks the report: a simple map of the places that matter, and each step in order.
- **What the cameras recorded**, apart from **What it probably means**.
- **Timeline** of Frigate's events, requests, pictures, live assessments and your response.
- **Pictures** from when the alarm went off or a request came in, and from just before, then mostly from the moments Frigate saw someone or something best and as they moved, those nearest the alarm first.
- **What is uncertain**, including cameras without a picture.

Every statement in the summary and under those two headings cites a picture or an event. Ruru leaves out any that do not, and says how many. It can still be wrong, so look at the pictures yourself.

**AI for reports**, under **Reports**, is the AI you chose above unless you pick another, which has its own model and key. It has 2 minutes to answer. Without an AI, or when it fails or the hour's limit is reached, the report has the facts Ruru collected and is marked **Not assessed**. That does not mean it is safe. A live assessment goes before a report, and can interrupt it, but only once. Then it is the report's turn. In [a browser](/ruru/guides/remote-access/#read-the-report) you can read it while it is being written. There it has headings of its own, such as **What happened** and **What it may mean**.

### A second AI checks it

One AI writes the report. A second then compares it with the same pictures, corrects what is wrong or missing, gives it its own title and draws the diagram. The page says who checked it and what they changed. In the diagram, a step nobody could see but that follows from the rest is marked as worked out.

With **Claude Code** this is on to begin with, and uses `claude-opus-5-6`, so a cheaper model such as `claude-sonnet-5-6` can do most of the work. **Reviewer model** picks another model of the same AI. With the other AIs it is off until you turn on **Have a second AI check each report** and enter one. The second AI has 2 minutes too. When it fails, the hour's limit is reached, or a new incident has to be looked at first, you get the first AI's report without a diagram, and **What is uncertain** says it was not checked.

**Report instructions**, under **More → What the AI is told**, say what a report should cover. **Restore default** and the fixed rules work as they do for live assessments. **Try on a saved report** writes a saved report again with what is on the page, beside the saved one. It sends and saves nothing.

### Analyse recent events

Choose the cameras and minutes under **Saved reports → Make one now**, then **Analyse recent events**, or press the button of the same name in Home Assistant. The report uses Frigate's events in that time, up to 10 pictures (at the moment of an event, now, or looking back), and what earlier incidents found. It opens no incident and sends no alert. The security agent must be running.

### Open, export and delete

**Export as HTML** saves one file with its pictures in your Downloads folder. With remote access on, you can do both [in a browser](/ruru/guides/remote-access/#open-an-incident) too, where **Export**, or **Download** in Settings, saves the file on the device you are using. **Delete** removes the report with its incident and pictures from this computer, and from **Last report** in Home Assistant. It does not take back what was sent to Gotify or by email.

### Send by email

Under **Alerts and reports → Send reports to**, turn on **Email** and enter your **Mail server**, **Port** and **Encryption** (TLS usually on 465, STARTTLS on 587), the account, and the **From** and **To** addresses. Many providers need an app password. Choose **Test**, then **Save**. Each report arrives as one HTML file attached to the email. Ruru does not send a password without TLS or STARTTLS.

A report that cannot be sent is tried again for a day, at most every 15 minutes, and each is sent once. If the computer loses power, or the agent is stopped or updated, just as a report is going out, it counts as sent and may not arrive.

## In Home Assistant

The Ruru device gains:

| Entity | What it does |
| --- | --- |
| **Incident analysis** | Switch. Off, only requests run, and checks for the alarm while it is on. The same setting as in Ruru. |
| **Minutes to analyse** | How far **Analyse recent events** looks back, from 1 to 60. 10 to begin with. |
| **Cameras to analyse** | **All cameras**, one of Frigate's camera groups, or one camera. Its `request_fields` attribute lists the fields a [request](#requests) may have. |
| **Analyse recent events** | Button. Writes a [report](#analyse-recent-events) on those cameras and minutes. |
| **Incident** | `none`, `open` or `ended`. Its `id` attribute names the incident. While one is open it also has `cameras`, `objects`, `reasons` and `started`. |
| **Incident picture** | The newest picture from the incident. |
| **Threat detected** | On for 60 seconds after the AI last confirmed a person or vehicle [while **Incident analysis** or the alarm is on](#check-the-cameras-for-your-alarm). Its attributes are `where`, `cameras`, `what` (`person` or `vehicle`), `title`, `why`, `when`, `threat`, `confidence` and `incident`, of the last confirmation. |
| **Announcement** | An event with a [message to read out](#announce-an-incident) once the AI has looked at an incident. |
| **Threat level** | `none`, `low`, `medium`, `high` or `not assessed`, for the newest incident: the highest of the newest answers about its cameras. Its attributes are `incident`, `at`, `confidence`, `seen`, `why` and `model`. Treat `not assessed` as unknown, not as safe. |
| **Assessments in the last hour** | How often the AI was asked, without the checks for the alarm. |
| **Last report** | The newest report's threat level and title, or `none`. Its attributes are `id`, `title`, `from`, `to`, `threat`, `confidence`, `summary`, `cameras`, `response` and `report`, which is the report in Markdown, shortened when it is long. |
| **Last report picture** | The picture that best shows what the report is about. |
| **Agent fault** | On while something is wrong, such as Frigate, Gotify, Home Assistant or the AI not answering, Home Assistant refusing the token or no longer having your alarm, or Frigate no longer having a camera you chose. Its `message` attribute says what, and whose Gotify it is. |

### Announce an incident

**Announcement** has a short message for a speaker, a few seconds after an incident starts: what set off the alarm, or the camera, then the threat and what happened in a few words. It says so when the AI is not very sure. Each request and alarm is read out with the first answer about pictures taken after it came in, and two that came in together share one message. For example: "Main gate beam set off the alarm. No threat. Adult walks up to the closed gate." It leaves out times and details, which are in the incident.

- **There is a message** when the AI confirmed a person or a moving vehicle, saw a low, medium or high threat, or when the alarm went off or a [request](#requests) came in.
- **There is none** when a camera noticed something, but the AI found nothing there and no threat, or when the AI did not answer.
- **The same incident is announced again** only when the threat gets higher than before, the AI confirms someone for the first time, or the alarm goes off again.

Ruru only publishes the message. An automation decides which speakers read it out, when and how loud. Its attributes are `message`, `incident`, `at`, `threat`, `confidence`, `confirmed`, `alarm` (whether the alarm went off) and `cameras`. The same JSON is on `ruru/<device id>/security/announcement`, without retain, so an old message is not read out after a restart. One that could not be published within 2 minutes is dropped.

### Requests

Alarms such as a gate beam often go off without Frigate noticing. Publish a request and the agent takes a picture of each camera now, one from [just before](#what-happens-in-an-incident), and up to three more from Frigate's recordings of the last minutes. Publish to `ruru/<device id>/security/request`:

```json
{"cameras": ["front_door", "gate"], "near": ["gate"], "minutes": 10, "reason": "Gate beam"}
```

Name `cameras`, or one of Frigate's camera groups with `"group": "Front"`, but not both. `minutes` is from 1 to 60. `reason` is up to 200 characters and becomes the message's title. `near` is optional: the cameras that see what set the request off. The agent takes their pictures and asks the AI about them first. Each must be one of the request's cameras; one that is not is ignored, and turns **Agent fault** on until the next good request. Requests work with **Incident analysis** off. During an open incident, a request's cameras join it.

Each request with a new reason, or for a camera its last message was not about, sends its own message with sound, also during an open incident, and the AI's answer to it has the same title. When the same reason comes again for the same cameras in the same incident within 10 minutes of its last message, Ruru checks the cameras again but sends no new message for the request, so a beam that trips ten times sounds once. Give each thing that can go wrong a reason of its own.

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

Read every incident out on a speaker. Listening to the topic, not the entity, keeps Home Assistant from repeating the last message when it restarts:

```yaml
alias: Read incidents out
mode: queued
triggers:
  - trigger: mqtt
    topic: ruru/<device id>/security/announcement
actions:
  - action: tts.speak
    target:
      entity_id: tts.home_assistant_cloud
    data:
      media_player_entity_id: media_player.kitchen_speaker
      message: "{{ trigger.payload_json.message }}"
```

In Node-RED, use an **mqtt out** node with the same topics and payloads, QoS 1 and retain off, and an **mqtt in** node for announcements.

## Broker permissions

With the Mosquitto broker add-on, a Home Assistant user can read and write every topic unless you set up an access control list, so there is nothing to add. On a broker that limits each account, Ruru's account also needs:

```text
topic read frigate/reviews
topic read frigate/available
topic read homeassistant/status
topic read ruru/<device id>/security/request
topic read ruru/<device id>/security/response
topic read ruru/<device id>/security/command/+
topic write ruru/<device id>/security/#
topic write homeassistant/+/<device id>/+/config
```

Without `frigate/available` the agent still works, but does not notice that Frigate is back after a restart.

Home Assistant needs to read `ruru/<device id>/security/#` and write the request, response and command topics. Anyone who can write them can start incidents and message your phone. If your broker limits message sizes, allow 2 MB for pictures.

The agent connects as `ruru-<device id>-security`, beside the wall. Changing the connection in **Settings → Home Assistant** changes it for the agent too.

## Turn it off

Switch off **Turn on the security agent** and save. The agent removes its entities from Home Assistant, then stops. If the broker cannot be reached, it waits for it and then finishes. A report that was not written or sent yet is not sent later. Saved incidents stay until their days are up and the agent next runs. Delete the `security-agent` folder to remove them sooner.

## If something is wrong

Look at **Agent fault** in Home Assistant or at the top of **Settings → Security agent**. For more, run `journalctl --user -u ruru-security-agent.service -b`.
