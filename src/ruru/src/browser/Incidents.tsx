import "./incidents.css";
import { useEffect, useState } from "react";
import { securityIncidents, type Assessment, type IncidentItem } from "../app/api";
import { cameraLabel } from "../app/frigate";
import { incidentAddress } from "./address";
import Incident from "./Incident";
import { cameraNames, camerasIn, levelLabel, matching, NO_FILTER, pictureAddress, THREATS, VERDICTS, type Filter } from "./incidentData";
import PageLink from "./PageLink";
import { moment } from "./times";
import { LIVE_MS, useLive } from "./useLive";

export function ThreatTag({ threat }: { threat: Assessment["threat"] }) {
  return <span className={`threat-tag is-${threat ?? "unknown"}`}>{levelLabel(threat)}</span>;
}

export function Item({ item }: { item: IncidentItem }) {
  return (
    <li>
      <PageLink to={incidentAddress(item.id)} className="incident-item">
        {item.picture ? <img className="incident-picture" src={pictureAddress(item.id, item.picture)} alt="" loading="lazy" /> : <span className="incident-picture is-missing">No picture</span>}
        <span className="incident-about">
          <b>{item.title}</b>
          <span className="incident-when">
            {cameraNames(item.cameras)}. {moment(item.started)}
          </span>
          <span className="incident-tags">
            <ThreatTag threat={item.threat} />
            {item.ended === null && <span className="browser-tag">Happening now</span>}
            {item.recent && <span className="browser-tag">Recent events</span>}
            {item.response && <span className="incident-when">{VERDICTS[item.response]}</span>}
          </span>
        </span>
      </PageLink>
    </li>
  );
}

function Filters({ items, filter, onChange }: { items: IncidentItem[]; filter: Filter; onChange: (filter: Filter) => void }) {
  const cameras = camerasIn(items);
  // One chosen earlier can have lost its last incident.
  if (filter.camera && !cameras.includes(filter.camera)) cameras.push(filter.camera);
  return (
    <>
      <input className="incident-search" type="search" aria-label="Search incidents" placeholder="Search" value={filter.text} onChange={(event) => onChange({ ...filter, text: event.target.value })} />
      <div className="incident-filters" role="group" aria-label="Filters">
        <button type="button" className="browser-button" aria-pressed={filter.threat === null} onClick={() => onChange({ ...filter, threat: null })}>
          All
        </button>
        {THREATS.map(({ threat, label }) => (
          <button key={threat} type="button" className="browser-button" aria-pressed={filter.threat === threat} onClick={() => onChange({ ...filter, threat })}>
            {label}
          </button>
        ))}
        <select className={`browser-button${filter.camera ? " is-chosen" : ""}`} aria-label="Camera" value={filter.camera} onChange={(event) => onChange({ ...filter, camera: event.target.value })}>
          <option value="">Every camera</option>
          {cameras.map((camera) => (
            <option key={camera} value={camera}>
              {cameraLabel(camera)}
            </option>
          ))}
        </select>
        <label className={`browser-button incident-date${filter.date ? " is-chosen" : ""}`}>
          Date
          <input type="date" value={filter.date} onChange={(event) => onChange({ ...filter, date: event.target.value })} />
        </label>
      </div>
    </>
  );
}

function List({ supported, filter, onFilter }: { supported: boolean; filter: Filter; onFilter: (filter: Filter) => void }) {
  const { value: items, error } = useLive(securityIncidents, LIVE_MS);
  useEffect(() => {
    document.title = "Incidents · Ruru";
  }, []);
  const shown = items ? matching(items, filter) : [];
  return (
    <div className="incidents">
      <h1>Incidents</h1>
      {items && items.length > 0 && <Filters items={items} filter={filter} onChange={onFilter} />}
      {error && (
        <p className="test-failed" role="alert">
          {error}
        </p>
      )}
      {!items && !error && <p className="incident-note">Loading…</p>}
      {items?.length === 0 && (
        <p className="incident-note">{supported ? "Nothing has happened yet. Incidents appear here when the security agent finds one." : "Incidents come from the security agent, which needs Ruru’s Ubuntu .deb."}</p>
      )}
      {items && items.length > 0 && shown.length === 0 && (
        <div className="browser-problem incident-note">
          <p>No incidents match.</p>
          <button type="button" className="browser-button" onClick={() => onFilter(NO_FILTER)}>
            Show all
          </button>
        </div>
      )}
      {shown.length > 0 && (
        <ul className="incident-list" aria-label="Incidents">
          {shown.map((item) => (
            <Item key={item.id} item={item} />
          ))}
        </ul>
      )}
    </div>
  );
}

/** The incidents, or the one called `id`. The filters stay while one is open. */
export default function Incidents({ id, supported }: { id: string; supported: boolean }) {
  const [filter, setFilter] = useState(NO_FILTER);
  return id ? <Incident key={id} id={id} /> : <List supported={supported} filter={filter} onFilter={setFilter} />;
}
