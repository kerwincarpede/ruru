import Button from "../ui/Button";
import WallNotice from "./WallNotice";

export function NoCameras({ onCheck }: { onCheck: () => void }) {
  return (
    <WallNotice mood="puzzled" title="Frigate has no cameras yet">
      <p>Add a camera to Frigate's config. Ruru looks again each time you come back to this window.</p>
      <div className="wall-notice-buttons">
        <Button onClick={onCheck}>
          Check again
        </Button>
      </div>
    </WallNotice>
  );
}

interface EveryCameraHiddenProps {
  count: number;
  onShowAll: () => void;
  onEdit: () => void;
}

export function EveryCameraHidden({ count, onShowAll, onEdit }: EveryCameraHiddenProps) {
  return (
    <WallNotice mood="closed" title="Every camera is hidden">
      <p>{count === 1 ? "You hid the only camera in Edit layout." : `You hid all ${count} cameras in Edit layout.`}</p>
      <div className="wall-notice-buttons">
        <Button kind="main" onClick={onShowAll}>
          Show all cameras
        </Button>
        <Button onClick={onEdit}>
          Edit layout
        </Button>
      </div>
    </WallNotice>
  );
}
