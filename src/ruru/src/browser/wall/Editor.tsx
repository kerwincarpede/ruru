import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { replaceLayout, ruruStatus, type SavedLayout, type Settings } from "../../app/api";
import { cameraLabel } from "../../app/frigate";
import LeaveGuard from "../../settings/LeaveGuard";
import { message } from "../../settings/securityText";
import Button, { IconButton } from "../../ui/Button";
import { showMessage } from "../../ui/message";
import Question from "../../ui/Question";
import Segments from "../../ui/Segments";
import { COLUMNS, fromGridItems, gridRows, hideCamera, showCamera, toGridItems, type GridItem } from "../../wall/layout";
import { announce } from "../announce";
import { lookAt } from "../gaze";
import { useMedia } from "../hooks";
import { useLayout } from "../layout";
import { useLive } from "../useLive";
import { arranged, equal, inOrder, move, oneLarge, placeOf, resize, sameLayout, scale, shapeOf, spanOf, type Direction, type Plan } from "./arrange";
import Board from "./Board";
import Cameras from "./Cameras";
import { usePictures } from "./usePictures";

const ARROWS: Record<string, Direction> = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };

const STEP = 2;
const STATUS_MS = 15_000;

const SHAPES: { value: "equal" | "large" | "own"; label: string }[] = [
  { value: "equal", label: "All equal" },
  { value: "large", label: "One large" },
];

interface EditorProps {
  server: string;
  cameras: string[];
  settings: Settings;
  onSettings: (settings: Settings) => void;
  problem: ReactNode;
  display: ReactNode;
}

function useDown(): string[] {
  const wall = useLive(ruruStatus, STATUS_MS).value?.wall;
  return wall?.reported && wall.shown && wall.streams ? wall.problems : [];
}

export default function Editor({ server, cameras, settings, onSettings, problem, display }: EditorProps) {
  const lock = settings.wall.lockRatio;
  const hint = useId();
  const bar = useRef<HTMLDivElement>(null);
  const [before, setBefore] = useState(settings.layouts[server] ?? null);
  const [layout, setLayout] = useState(() => arranged(cameras, settings.layouts[server]));
  const [past, setPast] = useState<SavedLayout[]>([]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [clash, setClash] = useState<Settings | null>(null);

  const touch = useMedia("(pointer: coarse)");
  const phone = useLayout().layout === "phone";
  const pictures = usePictures(cameras);
  const down = useDown();
  const unsaved = past.length > 0;

  const items = toGridItems(layout.tiles);
  const hidden = layout.hidden.filter((camera) => cameras.includes(camera));
  const picked = items.some((item) => item.i === chosen) ? chosen : null;
  const shape = shapeOf(items);

  useEffect(() => {
    lookAt(picked === null ? null : document.querySelector(".wall-board-tile.is-chosen"));
  }, [picked, layout]);

  const change = (next: SavedLayout) => {
    if (saving || sameLayout(next, layout)) return;
    setPast((now) => [...now, layout]);
    setLayout(next);
  };
  const place = (next: GridItem[]) => change(fromGridItems(next, layout.hidden, layout));

  const undo = () => {
    setLayout(past[past.length - 1]);
    setPast(past.slice(0, -1));
    setError(null);
    if (past.length === 1) bar.current?.focus({ preventScroll: true });
    announce(past.length === 1 ? "Undone. The layout is as saved." : "Undone.");
  };
  const hide = (camera: string) => {
    change(arranged(cameras, hideCamera(layout, camera)));
    announce(`${cameraLabel(camera)} is hidden.`);
  };
  const add = (camera: string) => {
    change(arranged(cameras, showCamera(layout, camera)));
    setChosen(camera);
    announce(`${cameraLabel(camera)} is on the wall.`);
  };
  const tell = (next: GridItem[], camera: string) => {
    const tile = next.find((item) => item.i === camera) as GridItem;
    announce(`${cameraLabel(camera)}: ${placeOf(tile, gridRows(next))}, ${spanOf(tile.w)}. Column ${tile.x + 1}, row ${tile.y + 1}.`);
  };
  const enlarge = (camera: string) => {
    if (shape.kind === "large" && shape.camera === camera) return place(equal(items));
    const next = oneLarge(items, camera);
    place(next);
    tell(next, camera);
  };
  const reshape = (kind: "equal" | "large" | "own") => {
    if (kind === "equal") place(equal(items));
    else if (shape.kind !== "large" && items.length > 0) enlarge(picked ?? inOrder(items)[0].i);
  };
  const drop = (camera: string, { next, onto }: Plan) => {
    place(next);
    if (onto) announce(`${cameraLabel(camera)} and ${cameraLabel(onto)} changed places.`);
    else tell(next, camera);
  };
  const grow = (camera: string, by: number) => {
    const next = scale(items, camera, by, lock);
    place(next);
    tell(next, camera);
  };

  const onKey = (event: KeyboardEvent, camera: string) => {
    if (saving || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      const cell = event.currentTarget.parentElement;
      (cell?.nextElementSibling ?? cell?.previousElementSibling)?.querySelector("button")?.focus();
      return hide(camera);
    }
    const direction = ARROWS[event.key];
    if (!direction) return;
    event.preventDefault();
    const next = event.shiftKey ? resize(items, camera, direction, lock) : move(items, camera, direction);
    place(next);
    tell(next, camera);
  };

  const save = async (over: SavedLayout | null) => {
    setSaving(true);
    setError(null);
    setClash(null);
    try {
      const answer = await replaceLayout(server, over, layout);
      if (answer.saved) {
        setBefore(answer.settings.layouts[server] ?? null);
        setPast([]);
        onSettings(answer.settings);
        bar.current?.focus({ preventScroll: true });
        showMessage("Saved. The wall has the new layout.");
      } else setClash(answer.settings);
    } catch (failure) {
      setError(message(failure));
    }
    setSaving(false);
  };
  const takeWall = (now: Settings) => {
    setBefore(now.layouts[server] ?? null);
    setLayout(arranged(cameras, now.layouts[server]));
    setPast([]);
    setClash(null);
    onSettings(now);
  };

  const wide = items.find((item) => item.i === picked)?.w ?? 0;

  return (
    <div className="wall-page-body">
      <header className="wall-page-head">
        <h1>Wall</h1>
        <p>On the house’s screen</p>
        <Segments label="Layout" value={shape.kind} options={SHAPES} onChange={reshape} />
        {problem}
      </header>
      <div className="wall-page-view" style={{ "--rows": Math.max(COLUMNS, gridRows(items)) } as CSSProperties}>
        {items.length === 0 ? (
          <p className="wall-page-empty">Every camera is hidden</p>
        ) : (
          <Board items={items} picked={picked} lock={lock} busy={saving} hint={hint} touch={touch} fill={phone} pictures={pictures} down={down} onPick={setChosen} onPlace={drop} onKey={onKey} />
        )}
        <div ref={bar} tabIndex={-1} className="wall-page-bar">
          <p id={hint} className="visually-hidden">
            {touch ? "Hold a camera, then drag it onto another to swap them. Tap one to resize it by its corner." : "Drag a camera onto another to swap them, or its corner to resize it."} On a keyboard, the arrow keys move the chosen camera, Shift and the arrow keys resize it, and Delete hides it.
          </p>
          {picked ? (
            <div className="wall-page-chosen" role="group" aria-label="Chosen camera">
              <p>
                <b>{cameraLabel(picked)}</b> <span>{spanOf(wide)}</span>
              </p>
              <IconButton icon="minus" label="Smaller" disabled={saving || wide <= STEP} onClick={() => grow(picked, -STEP)} />
              <IconButton icon="plus" label="Larger" disabled={saving || wide >= COLUMNS} onClick={() => grow(picked, STEP)} />
              <IconButton icon="eye-off" label="Hide" disabled={saving} onClick={() => hide(picked)} />
            </div>
          ) : (
            items.length > 0 && (
              <p className="wall-page-hint" aria-hidden="true">
                {touch ? "Hold a camera and drag it onto another" : "Drag a camera onto another to swap them"}
              </p>
            )
          )}
          <p className="wall-page-keys" aria-hidden="true">
            Arrows move it, with Shift they resize it
          </p>
          <div className="wall-page-save">
            {error ? (
              <p className="wall-page-wrong" role="alert">
                {error}
              </p>
            ) : (
              <p role="status">{unsaved && "Not on the wall yet"}</p>
            )}
            {unsaved && (
              <>
                <Button kind="flat" disabled={saving} onClick={undo}>
                  Undo
                </Button>
                <Button kind="main" disabled={saving} onClick={() => void save(before)}>
                  {saving ? "Saving…" : "Save to wall"}
                </Button>
              </>
            )}
          </div>
        </div>
      </div>
      <div className="wall-page-panel">
        <Cameras shown={inOrder(items).map(({ i }) => i)} hidden={hidden} picked={picked} large={shape.kind === "large" ? shape.camera : null} busy={saving} onPick={setChosen} onLarge={enlarge} onHide={hide} onShow={add} />
        {display}
      </div>
      <LeaveGuard unsaved={unsaved}>Your changes to the layout have not been saved to the wall, and will be lost.</LeaveGuard>
      {clash && (
        <Question
          title="The wall has changed"
          about="Its layout was changed after you opened this page. Saving yours replaces it."
          no="Use the wall’s layout"
          yes="Replace it"
          onNo={() => takeWall(clash)}
          onLeave={() => setClash(null)}
          onYes={() => void save(clash.layouts[server] ?? null)}
        />
      )}
    </div>
  );
}
