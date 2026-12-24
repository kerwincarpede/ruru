import { useEffect, useRef, useState } from "react";
import type { IncidentDetail } from "../../app/api";
import { fileReady, Gone, SignedOut } from "../../app/bridge";
import { cameraLabel } from "../../app/frigate";
import { exactClock, lasting } from "../../app/times";
import { message } from "../../settings/securityText";
import Icon from "../../ui/Icon";
import { announce } from "../announce";
import { clipAddress, clipsOf, playOf } from "../incidentData";
import { usePlaceActions, usePlacePart } from "../incidents/usePlace";
import Fold from "./Fold";
import { eventNow } from "./now";

const MOST = 5;

interface RowProps {
  detail: IncidentDetail;
  index: number;
  on: boolean;
  onShown: () => void;
}

function Clip({ detail, index, onShown }: Omit<RowProps, "on">) {
  const event = detail.events[index];
  const shown = usePlacePart(({ item, clip }) => item?.id === detail.id && clip === index);
  const { jump, showClip } = usePlaceActions();
  const [state, setState] = useState<"ready" | "asking" | "waiting" | "gone">("ready");
  const [why, setWhy] = useState("");
  const asked = useRef<AbortController>(null);
  useEffect(() => () => asked.current?.abort(), []);
  const camera = cameraLabel(event.camera);
  const play = () => {
    if (shown) return showClip(null);
    if (state === "asking") return;
    asked.current = new AbortController();
    const { signal } = asked.current;
    setState("asking");
    fileReady(clipAddress(detail.id, event, playOf(event, detail.ended)), signal).then(
      () => {
        setState("ready");
        jump(event.at, event.camera);
        showClip(index);
        onShown();
      },
      (failure: unknown) => {
        if (signal.aborted || failure instanceof SignedOut) return;
        const text = message(failure);
        setWhy(text);
        setState(failure instanceof Gone ? "gone" : "waiting");
        announce(text);
      },
    );
  };
  if (state === "gone") {
    return (
      <span className="details-no-clip" title={why}>
        No longer kept
      </span>
    );
  }
  return (
    <>
      <button type="button" className="details-clip" aria-label={`${shown ? "Close" : "Play"} the clip from ${camera}, ${exactClock(event.at)}`} aria-pressed={shown} aria-busy={state === "asking"} title={state === "waiting" ? why : undefined} onClick={play}>
        <Icon name={shown ? "close" : "play"} />
        {shown ? "Close" : state === "asking" ? "Getting" : state === "waiting" ? "Try again" : "Clip"}
      </button>
      {state === "waiting" && <p className="details-why">{why}</p>}
    </>
  );
}

function PlayAll({ detail, clips, onShown }: { detail: IncidentDetail; clips: number[]; onShown: () => void }) {
  const playing = usePlacePart(({ item, clip, through }) => item?.id === detail.id && clip !== null && through);
  const { jump, showClip } = usePlaceActions();
  const toggle = () => {
    if (playing) return showClip(null);
    const { at, camera } = detail.events[clips[0]];
    jump(at, camera);
    showClip(clips[0], true);
    onShown();
  };
  return (
    <button type="button" className="details-clip" aria-pressed={playing} onClick={toggle}>
      <Icon name={playing ? "close" : "play"} />
      {playing ? "Stop" : "Play all clips"}
    </button>
  );
}

function Row({ detail, index, on, onShown }: RowProps) {
  const { at, until, camera, what } = detail.events[index];
  const { jump } = usePlaceActions();
  const end = until ?? detail.ended;
  const long = end === null ? "still there" : end - at >= 1 ? lasting(end - at) : "";
  return (
    <li className="details-event">
      <button
        type="button"
        className="details-row"
        aria-current={on || undefined}
        onClick={() => {
          jump(at, camera || undefined);
          onShown();
        }}
      >
        <span className="details-time number">{exactClock(at)}</span>
        <span className="details-words">
          <b>{what}</b> <span>{[camera && cameraLabel(camera), camera && long].filter(Boolean).join(", ")}</span>
        </span>
      </button>
      {camera && <Clip detail={detail} index={index} onShown={onShown} />}
    </li>
  );
}

export default function Recorded({ detail, onShown }: { detail: IncidentDetail; onShown: () => void }) {
  const now = usePlacePart((place) => eventNow(detail, place));
  if (detail.events.length === 0) return null;
  const order = detail.events.map((_, index) => index).sort((a, b) => detail.events[a].at - detail.events[b].at);
  const clips = clipsOf(detail);
  return (
    <section className="details-part is-recorded">
      <div className="details-recorded">
        <h3>
          <Icon name="camera" />
          Recorded by the cameras
        </h3>
        {clips.length > 1 && <PlayAll detail={detail} clips={clips} onShown={onShown} />}
      </div>
      <Fold as="ul" most={MOST} more={`Show all ${order.length}`} rows={order.map((index) => <Row key={`${detail.events[index].at} ${detail.events[index].camera} ${index}`} detail={detail} index={index} on={index === now} onShown={onShown} />)} />
    </section>
  );
}
