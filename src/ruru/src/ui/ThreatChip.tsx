import "./ui.css";
import type { Assessment } from "../app/api";
import Icon, { type IconName } from "./Icon";

const THREATS: Record<NonNullable<Assessment["threat"]> | "unknown", { label: string; icon: IconName }> = {
  none: { label: "No threat", icon: "shield-check" },
  low: { label: "Low threat", icon: "shield" },
  medium: { label: "Medium threat", icon: "warning" },
  high: { label: "High threat", icon: "danger" },
  unknown: { label: "Not assessed", icon: "help" },
};

export default function ThreatChip({ threat }: { threat: Assessment["threat"] }) {
  const kind = threat ?? "unknown";
  const { label, icon } = THREATS[kind];
  return (
    <span className={`chip is-${kind}`}>
      <Icon name={icon} />
      {label}
    </span>
  );
}

export function LiveTag({ alarm, short = false }: { alarm: boolean; short?: boolean }) {
  return (
    <span className={alarm ? "live-tag is-alarm" : "live-tag"}>
      <i className="live-tag-dot" aria-hidden="true" />
      {short ? "Now" : "Happening now"}
    </span>
  );
}
