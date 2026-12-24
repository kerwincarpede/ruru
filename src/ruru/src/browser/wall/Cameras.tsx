import { useId, useLayoutEffect, useRef } from "react";
import { cameraLabel } from "../../app/frigate";
import { IconButton } from "../../ui/Button";
import Icon from "../../ui/Icon";
import Name from "../../ui/Name";

interface CamerasProps {
  shown: string[];
  hidden: string[];
  picked: string | null;
  large: string | null;
  busy: boolean;
  onPick: (camera: string | null) => void;
  onLarge: (camera: string) => void;
  onHide: (camera: string) => void;
  onShow: (camera: string) => void;
}

export default function Cameras({ shown, hidden, picked, large, busy, onPick, onLarge, onHide, onShow }: CamerasProps) {
  const id = useId();
  const list = useRef<HTMLUListElement>(null);
  const pressed = useRef<HTMLElement | null>(null);
  const order = [...shown, ...hidden].join("\n");

  useLayoutEffect(() => {
    const button = pressed.current;
    pressed.current = null;
    if (button && document.activeElement === document.body && list.current?.contains(button)) button.focus({ preventScroll: true });
  }, [order]);

  return (
    <section
      className="wall-cameras"
      aria-labelledby={id}
      onClickCapture={(event) => {
        pressed.current = (event.target as Element).closest("button");
      }}
    >
      <h2 id={id}>
        Cameras{" "}
        <span className="number">
          {shown.length} of {shown.length + hidden.length} shown
        </span>
      </h2>
      <ul ref={list}>
        {[...shown, ...hidden].map((camera) => {
          const label = cameraLabel(camera);
          const off = hidden.includes(camera);
          return (
            <li key={camera} className={["wall-cameras-row", off && "is-off", camera === picked && "is-chosen"].filter(Boolean).join(" ")}>
              <button type="button" className="wall-cameras-name" aria-pressed={off ? undefined : camera === picked} disabled={off} onClick={() => onPick(camera === picked ? null : camera)}>
                <Icon name="camera" />
                <Name>{label}</Name>
              </button>
              {!off && <IconButton kind="flat" icon="expand" label={`Make ${label} large`} hint="Make large" pressed={camera === large} disabled={busy} onClick={() => onLarge(camera)} />}
              <IconButton kind="flat" icon={off ? "eye-off" : "eye"} label={`${off ? "Show" : "Hide"} ${label}`} hint={off ? "Show" : "Hide"} disabled={busy} onClick={() => (off ? onShow : onHide)(camera)} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}
