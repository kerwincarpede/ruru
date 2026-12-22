import type { CSSProperties } from "react";
import type { IncidentItem } from "../app/api";
import { incidentAddress } from "./address";
import { waits } from "./incidentData";
import PageLink from "./PageLink";
import { clock } from "./times";

interface MarkProps {
  item: IncidentItem;
  /** Where it starts and how long it is, as CSS lengths. */
  at: string;
  length: string;
  lit: boolean;
  /** The filters leave it out. */
  out?: boolean;
  /** Too small to press, so it only shows. */
  still?: boolean;
}

/** An incident on a band of time: as long as it lasted, and as tall as its threat. The same incidents are links in a list. */
export default function Mark({ item, at, length, lit, out = false, still = false }: MarkProps) {
  const className = ["mark", `is-${item.threat ?? "unknown"}`, waits(item) && "is-open", lit && "is-lit", out && "is-out"].filter(Boolean).join(" ");
  const style = { "--at": at, "--length": length } as CSSProperties;
  if (still) return <i className={className} style={style} data-incident={item.id} aria-hidden="true" />;
  return <PageLink extra to={incidentAddress(item.id)} className={className} style={style} incident={item.id} title={`${clock(item.started)} ${item.title}`} />;
}
