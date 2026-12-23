import type { ReactNode } from "react";

const DRAWINGS = {
  home: <path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z" />,
  incidents: <path d="M12 3l8 3v6c0 5-3.500 7.500-8 9-4.500-1.500-8-4-8-9V6z" />,
  wall: (
    <>
      <rect x="3" y="4" width="11" height="9" rx="1" />
      <path d="M17 4h4v4h-4zM17 11h4v9h-4zM3 16h11v4H3z" />
    </>
  ),
  settings: (
    <>
      <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
      <circle cx="16" cy="7" r="2" />
      <circle cx="8" cy="17" r="2" />
    </>
  ),
  camera: <path d="M4 7l12-3 2 6-12 3.500zM18 6.500l3 2.500-2.500 1.500M9 12.500V17H4M4 14v6" />,
  play: <path d="M7 4.500v15l12.500-7.500z" className="is-solid" />,
  pause: <path d="M7 5h3.500v14H7zM13.500 5H17v14h-3.500z" className="is-solid" />,
  stop: <rect x="6" y="6" width="12" height="12" rx="1.5" className="is-solid" />,
  through: <path d="M4 5v14l7-7zM12.500 5v14l7-7z" className="is-solid" />,
  previous: <path d="M15 5l-7 7 7 7" />,
  next: <path d="M9 5l7 7-7 7" />,
  full: <path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" />,
  more: <path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth="3" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  minus: <path d="M6 12h12" />,
  plus: <path d="M6 12h12M12 6v12" />,
  concern: <path d="M12 4l9 16H3zM12 10v4.500M12 17.200h.01" />,
  tick: <path d="M5 12.500l4.500 4.500L19 7.500" />,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof DRAWINGS;

export default function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
      {DRAWINGS[name]}
    </svg>
  );
}
