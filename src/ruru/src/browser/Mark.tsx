import type { CSSProperties } from "react";
import type { IncidentItem } from "../app/api";
import { incidentAddress } from "./address";
import { waits } from "./incidentData";
import PageLink from "./PageLink";
import { clock } from "../app/times";

interface MarkProps {
  item: IncidentItem;
  at: string;
  length: string;
  lit: boolean;
  out?: boolean;
  still?: boolean;
}

export default function Mark({ item, at, length, lit, out = false, still = false }: MarkProps) {
  const className = ["mark", `is-${item.threat ?? "unknown"}`, waits(item) && "is-open", lit && "is-lit", out && "is-out"].filter(Boolean).join(" ");
  const style = { "--at": at, "--length": length } as CSSProperties;
  if (still) return <i className={className} style={style} data-incident={item.id} aria-hidden="true" />;
  return <PageLink extra to={incidentAddress(item.id)} className={className} style={style} incident={item.id} title={`${clock(item.started)} ${item.title}`} />;
}
