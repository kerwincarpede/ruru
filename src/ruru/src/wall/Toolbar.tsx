import "./toolbar.css";
import { useId } from "react";
import type { WallOptions } from "../app/api";
import { cameraLabel } from "../app/frigate";
import Button, { IconButton } from "../ui/Button";
import Switch from "../ui/Switch";

interface ToolbarProps {
  shown: boolean;
  editing: boolean;
  editable: boolean;
  version: string | null;
  options: WallOptions;
  hidden: string[];
  settingsKey: string;
  onEdit: (editing: boolean) => void;
  onOptions: (change: Partial<WallOptions>) => void;
  onShow: (camera: string) => void;
  onReset: () => void;
  onSettings: () => void;
}

export default function Toolbar({ shown, editing, editable, version, options, hidden, settingsKey, onEdit, onOptions, onShow, onReset, onSettings }: ToolbarProps) {
  const id = useId();
  const option = (key: "lockRatio" | "fitToWindow", label: string) => (
    <span className="toolbar-option">
      <label htmlFor={`${id}-${key}`}>{label}</label>
      <Switch id={`${id}-${key}`} label={label} checked={options[key]} onChange={(on) => onOptions({ [key]: on })} />
    </span>
  );
  return (
    <div className={["toolbar", shown && "is-shown", editing && "is-editing"].filter(Boolean).join(" ")} role="toolbar" aria-label="Wall">
      {editing && (
        <>
          <p className="toolbar-hint">Drag to move, pull a corner to resize</p>
          {version && <p className="toolbar-version number">{version}</p>}
          {hidden.length > 0 && (
            <div className="toolbar-hidden" role="group" aria-label="Hidden cameras">
              {hidden.map((camera) => (
                <Button key={camera} icon="eye" onClick={() => onShow(camera)}>
                  Show {cameraLabel(camera)}
                </Button>
              ))}
            </div>
          )}
          {option("lockRatio", "Lock to 16:9")}
          {option("fitToWindow", "Fit to window")}
          <Button kind="flat" onClick={onReset}>
            Reset to Frigate order
          </Button>
          <Button kind="main" onClick={() => onEdit(false)}>
            Done
          </Button>
        </>
      )}
      {!editing && editable && (
        <Button kind="flat" onClick={() => onEdit(true)}>
          Edit layout
        </Button>
      )}
      <IconButton kind="flat" icon="settings" label="Settings" hint={`Settings (${settingsKey})`} onClick={onSettings} />
    </div>
  );
}
