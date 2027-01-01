import "./larger.css";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { IncidentDetail } from "../../app/api";
import { cameraLabel } from "../../app/frigate";
import { exactClock } from "../../app/times";
import Button, { IconButton } from "../../ui/Button";
import { useCoverMessage } from "../../ui/message";
import { useModal } from "../../ui/useModal";
import { pictureAddress } from "../incidentData";
import { useHands } from "./useHands";

interface LargerProps {
  detail: IncidentDetail;
  token: string;
  onTurn: (token: string) => void;
  onClose: () => void;
  onGo?: () => void;
}

function textFor({ report }: IncidentDetail, token: string): string {
  const steps = report?.diagram?.steps ?? [];
  return steps.find((step) => step.seen && step.cites.some((cite) => "picture" in cite && cite.picture === token))?.text ?? "";
}

export default function Larger({ detail, token, onTurn, onClose, onGo }: LargerProps) {
  const { pictures } = detail;
  const place = Math.max(0, pictures.findIndex((picture) => picture.token === token));
  const picture = pictures[place];
  const box = useModal<HTMLDivElement>(onClose);
  useCoverMessage();
  const area = useRef<HTMLDivElement>(null);
  const turn = (by: -1 | 1) => {
    const next = pictures[place + by];
    if (next) onTurn(next.token);
  };
  const { view, swiped, held, close, toggle, handlers } = useHands({ area, token, first: place === 0, last: place === pictures.length - 1, onTurn: turn });
  const shut = useRef(onClose);
  useEffect(() => {
    shut.current = onClose;
  });
  useEffect(() => {
    const whole = box.current;
    let filled = false;
    const onChange = () => {
      if (document.fullscreenElement) filled = true;
      else if (filled) shut.current();
    };
    document.addEventListener("fullscreenchange", onChange);
    if (document.fullscreenEnabled) whole?.requestFullscreen().catch(() => {});
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    };
  }, [box]);
  if (!picture) return null;
  const text = textFor(detail, picture.token);
  return createPortal(
    <div ref={box} className="larger" role="dialog" aria-modal="true" aria-label="Picture" tabIndex={-1}>
      <div ref={area} className={`larger-area${held ? " is-held" : ""}${close ? " is-close" : ""}`} {...handlers}>
        {pictures.map((item, index) => {
          if (Math.abs(index - place) > 1) return null;
          const own = index === place;
          const at = own ? `translate(${swiped + view.x}px, ${view.y}px) scale(${view.scale})` : `translateX(calc(${(index - place) * 100}% + ${swiped}px))`;
          return <img key={item.token} data-current={own || undefined} src={pictureAddress(detail.id, item.token)} alt={own ? `Picture ${index + 1}, ${cameraLabel(item.camera)}, ${exactClock(item.at)}` : ""} aria-hidden={!own} draggable={false} style={{ transform: at }} />;
        })}
      </div>
      <div className="larger-bar">
        <p aria-live="polite">
          <b className="number">{exactClock(picture.at)}</b> <span>{cameraLabel(picture.camera)}</span> <small className="number">{`Picture ${place + 1} of ${pictures.length}`}</small>
          {text && <span className="larger-text">{text}</span>}
        </p>
        <div className="larger-keys">
          {onGo && (
            <Button icon="timeline" onClick={onGo}>
              See it in the incident
            </Button>
          )}
          <IconButton icon="chevron-left" label="Previous picture" aria-keyshortcuts="ArrowLeft" aria-disabled={place === 0} onClick={() => turn(-1)} />
          <IconButton icon="chevron-right" label="Next picture" aria-keyshortcuts="ArrowRight" aria-disabled={place === pictures.length - 1} onClick={() => turn(1)} />
          <IconButton icon={close ? "minus" : "plus"} label={close ? "Show the whole picture" : "Zoom in on the picture"} hint={close ? "The arrow keys move the picture" : undefined} onClick={toggle} />
          <IconButton icon="close" label="Close" hint="Esc" autoFocusHere onClick={onClose} />
        </div>
      </div>
    </div>,
    document.body,
  );
}
