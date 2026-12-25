import { useKeys } from "../keys";

const SKIP = 5;

interface Played {
  now: number;
  length: number;
  onToggle: () => void;
  onSeek: (to: number) => void;
  onStep?: (by: number) => void;
  on?: boolean;
}

export function usePlayKeys({ now, length, onToggle, onSeek, onStep = (by) => onSeek(now + by), on = true }: Played): void {
  const keys = {
    " ": onToggle,
    ArrowLeft: () => onStep(-SKIP),
    ArrowRight: () => onStep(SKIP),
    Home: () => onSeek(0),
    End: () => onSeek(length),
  };
  useKeys(keys, { on });
}
