import { useEffect, useRef, type CSSProperties } from "react";
import { cameraLabel } from "../../app/frigate";
import Icon from "../../ui/Icon";
import { showMessage } from "../../ui/message";
import Name from "../../ui/Name";
import { clipsOf } from "../incidentData";
import { cameraShot, eventAt, iconFor } from "./moments";
import { pictureKey } from "./pictures";
import Still from "./Still";
import { usePlace, usePlaceActions } from "./usePlace";

const FADE = 40;
const ONE_ROW = 5;
const ONE_ROW_WITH_CLIPS = 8;

function centre(box: HTMLElement): void {
  const now = box.querySelector<HTMLElement>('[aria-pressed="true"]');
  if (now && box.scrollWidth > box.clientWidth) box.scrollLeft = now.offsetLeft - box.offsetLeft - (box.clientWidth - now.offsetWidth) / 2;
}

export default function Cameras() {
  const { item, detail, cameras, shot, moments, moment, footage } = usePlace();
  const { pick } = usePlaceActions();
  const strip = useRef<HTMLDivElement>(null);
  const chosen = footage?.now?.camera ?? shot?.camera ?? null;
  useEffect(() => {
    if (strip.current) centre(strip.current);
  }, [chosen, item?.id]);
  useEffect(() => {
    const box = strip.current;
    if (!box) return;
    const fade = () => {
      const before = Math.min(FADE, box.scrollLeft);
      const after = Math.min(FADE, Math.max(0, box.scrollWidth - box.clientWidth - box.scrollLeft));
      box.style.setProperty("--fade-left", `${before}px`);
      box.style.setProperty("--fade-right", `${after}px`);
      const { left, right } = box.getBoundingClientRect();
      for (const camera of box.children) {
        const name = camera.querySelector(".name")?.getBoundingClientRect();
        camera.classList.toggle("is-cut", name !== undefined && (name.left < left + before / 2 - 1 || name.right > right - after / 2 + 1));
      }
    };
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
      centre(box);
      fade();
    });
    sizes?.observe(box);
    for (const camera of box.children) sizes?.observe(camera);
    box.addEventListener("scroll", fade, { passive: true });
    fade();
    return () => {
      sizes?.disconnect();
      box.removeEventListener("scroll", fade);
    };
  }, [item?.id, cameras.length]);
  if (!item) return null;
  const at = footage?.now?.at ?? moment?.at ?? item.started;
  const most = detail && clipsOf(detail).length > 0 ? ONE_ROW_WITH_CLIPS : ONE_ROW;
  const row = cameras.length <= most ? Math.max(cameras.length, 2) : Math.ceil(cameras.length / 2);
  return (
    <div ref={strip} className={cameras.length < 2 ? "cameras is-alone" : "cameras"} role="group" aria-label="Camera" style={{ "--camera-row": row } as CSSProperties}>
      {cameras.map((camera) => {
        const found = cameraShot(moments, camera, at);
        const event = detail && eventAt(detail.events, { camera, at });
        const token = found?.token ?? (chosen === camera && !detail ? item.picture : null);
        return (
          <button
            key={`${item.id} ${camera}`}
            type="button"
            aria-pressed={camera === chosen}
            onClick={() => {
              if (!pick(camera)) showMessage(`No picture from ${cameraLabel(camera)}`);
            }}
          >
            <span className="cameras-picture">
              <Still picture={token ? pictureKey(item.id, token) : null} />
              {detail && typeof event === "number" && (
                <span className="cameras-badge">
                  <Icon name={iconFor(detail.events[event].what)} />
                </span>
              )}
            </span>
            <Name>{cameraLabel(camera)}</Name>
          </button>
        );
      })}
    </div>
  );
}
