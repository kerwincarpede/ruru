import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { securityIncidents, type IncidentItem } from "../app/api";
import Owl from "../app/Owl";
import { HOME, INCIDENTS, usePath, type Section } from "./address";
import { announce, useAnnounced } from "./announce";
import { AnswersContext, useAnswering } from "./answers";
import Icon from "./Icon";
import { waits } from "./incidentData";
import PageLink from "./PageLink";
import { Saved } from "./saved";
import { SECTIONS } from "./sections";
import { LIVE_MS, useLive } from "./useLive";

const COUNT_MS = 30_000;

const noIncidents = () => Promise.resolve<IncidentItem[]>([]);

function Announced() {
  return (
    <p className="visually-hidden" aria-live="polite">
      {useAnnounced()}
    </p>
  );
}

interface FrameProps {
  section: Section;
  sections: Section[];
  agent: boolean;
  one?: boolean;
  children: ReactNode;
}

export default function Frame({ section, sections, agent, one = false, children }: FrameProps) {
  const listed = !one && (section === HOME || section === INCIDENTS);
  const { value, error } = useLive(agent ? securityIncidents : noIncidents, listed ? LIVE_MS : COUNT_MS, agent);
  const { answers, shown: items } = useAnswering(value, agent, usePath());
  const waiting = items?.filter(waits).length ?? 0;
  const newest = items?.[0];
  const seen = useRef<string | null>(null);
  useEffect(() => {
    if (!newest) return;
    if (seen.current !== null && newest.id !== seen.current && newest.ended === null) announce(`New incident: ${newest.title}`);
    seen.current = newest.id;
  }, [newest]);
  const saved = useMemo(() => ({ items, error }), [items, error]);
  const brand = (
    <>
      <Owl mood="awake" />
      <b>Ruru</b>
    </>
  );
  return (
    <div className={`browser browser-frame${one ? " is-incident" : ""}`}>
      <a
        className="browser-skip"
        href="#page"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById("page")?.focus();
        }}
      >
        Skip to the page
      </a>
      <nav className="browser-nav" aria-label="Ruru">
        {sections.length > 0 ? (
          <PageLink extra to={sections[0]} className="browser-brand">
            {brand}
          </PageLink>
        ) : (
          <span className="browser-brand">{brand}</span>
        )}
        <div className="browser-sections">
          {SECTIONS.filter((item) => sections.includes(item.section)).map((item) => (
            <PageLink key={item.section} to={item.section} className="browser-section" current={section === item.section ? "true" : undefined}>
              <Icon name={item.icon} />
              <span className="browser-label">{item.title}</span>
              {item.section === INCIDENTS && waiting > 0 && (
                <>
                  {" "}
                  <span className="browser-count">
                    {waiting}{" "}
                    <span className="visually-hidden">without an answer</span>
                  </span>
                </>
              )}
            </PageLink>
          ))}
        </div>
      </nav>
      <main className="browser-main" id="page" tabIndex={-1}>
        <Saved value={saved}>
          <AnswersContext value={answers}>{children}</AnswersContext>
        </Saved>
      </main>
      <Announced />
    </div>
  );
}
