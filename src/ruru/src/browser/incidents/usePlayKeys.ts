import { useKeys } from "../keys";

const SKIP = 5;

interface Played {
  now: number;
  length: number;
  onToggle: () => void;
  onSeek: (to: number) => void;
  on?: boolean;
}

export function usePlayKeys({ now, length, onToggle, onSeek, on = true }: Played): void {
  const keys = {
    " ": onToggle,
    ArrowLeft: () => onSeek(now - SKIP),
    ArrowRight: () => onSeek(now + SKIP),
    Home: () => onSeek(0),
    End: () => onSeek(length),
  };
  useKeys(keys, { on });
}
