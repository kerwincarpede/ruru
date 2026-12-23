import { useState } from "react";
import type { Cite, IncidentAssessment, IncidentReport, Statement } from "../app/api";
import Cites, { type CitesProps } from "./Cites";
import Diagram from "./Diagram";
import { unfinished } from "./following";
import { CONFIDENCE, eventText } from "./incidentData";
import { eventOf } from "./lanes";
import { Meter } from "./Threat";
import { exactClock } from "../app/times";
import { plainModels } from "../settings/models";
import type { Walk } from "./walk";

type ReportProps = Omit<CitesProps, "cites"> & { walk: Walk };

const pictures = (tokens: string[]): Cite[] => tokens.map((picture) => ({ picture }));

function Doubts({ report }: { report: IncidentReport }) {
  if (report.uncertainties.length === 0) return null;
  return (
    <section className="doubts">
      <h2>Not certain</h2>
      <ul>
        {report.uncertainties.map((doubt) => (
          <li key={doubt}>{doubt}</li>
        ))}
      </ul>
    </section>
  );
}

function NotAssessed({ why, seen }: { why: string; seen: boolean }) {
  return (
    <div className="unsure">
      <Meter threat={null} />
      <div>
        <p>
          <b>Not assessed: {why}</b>
        </p>
        <p>This does not mean it is safe.{seen && " Look at the pictures yourself."}</p>
      </div>
    </div>
  );
}

function Trust({ report }: { report: IncidentReport }) {
  const { confidence, model, reviewer, corrected } = report;
  return (
    <section className="trust" aria-label="Who wrote this">
      <p>
        {confidence && (
          <>
            <b>The AI is {CONFIDENCE[confidence]}.</b>{" "}
          </>
        )}
        It can be wrong.
      </p>
      <dl>
        <div>
          <dt>Written by</dt>
          <dd>{plainModels(model)}</dd>
        </div>
        {reviewer && (
          <>
            <div>
              <dt>Checked by</dt>
              <dd>{plainModels(reviewer)}</dd>
            </div>
            <div>
              <dt>The check</dt>
              <dd>{corrected || "Found nothing to correct."}</dd>
            </div>
          </>
        )}
      </dl>
    </section>
  );
}

export default function Report({ walk, ...props }: ReportProps) {
  const { incident } = props;
  const { report, events } = incident;
  const [grew] = useState(() => unfinished(incident));
  const last = incident.assessments[incident.assessments.length - 1];
  const claims = (statements: Statement[]) =>
    statements.map(({ text, cites }, index) => (
      <p key={index} className="claim">
        <span>{text}</span> <Cites {...props} cites={cites} />
      </p>
    ));
  const live = (assessment: IncidentAssessment) => (
    <p className="claim">
      <span>
        {assessment.seen} {assessment.why}
      </span>{" "}
      <Cites {...props} cites={pictures(assessment.pictures)} />
    </p>
  );
  const written = report !== null && !(report.finished && report.threat === null);

  const lead = () => {
    if (written && report.summary.length > 0) return claims(report.summary);
    const seen = last?.threat && (
      <>
        {live(last)}
        <p className="soft">As the AI saw it at {exactClock(last.at)}</p>
      </>
    );
    if (report?.finished) {
      return (
        <>
          {seen}
          <NotAssessed why={report.why} seen={incident.pictures.length > 0} />
        </>
      );
    }
    if (seen) return seen;
    return (
      <>
        {events.map((event, index) => (
          <p key={index} className="claim">
            <span>{eventText(event)}</span> <Cites {...props} cites={[{ event: index }, ...pictures(incident.pictures.filter((picture) => eventOf(events, picture) === index).map(({ token }) => token))]} />
          </p>
        ))}
        <p className="muted pending">{last ? `The AI could not answer: ${last.why}` : incident.ended === null || incident.report ? "The AI has not answered yet. The pictures and events are here as they come." : "The AI did not look at this."}</p>
      </>
    );
  };
  return (
    <>
      <section className="lead">
        <h2 className="visually-hidden">What happened</h2>
        {lead()}
      </section>
      {written && report.diagram && report.diagram.steps.length > 0 && <Diagram {...props} walk={walk} diagram={report.diagram} />}
      {written && report.observations.length > 0 && (
        <details className="recorded" open={grew || !report.diagram}>
          <summary>
            <h2>What the cameras recorded</h2>
            <span className="soft">{report.observations.length === 1 ? "1 statement" : `${report.observations.length} statements`}</span>
          </summary>
          {claims(report.observations)}
        </details>
      )}
      {written && report.conclusions.length > 0 && (
        <section>
          <h2>What it probably means</h2>
          {claims(report.conclusions)}
        </section>
      )}
      {written && <Doubts report={report} />}
      {written && report.finished && <Trust report={report} />}
      {!written && last?.threat && (
        <p className="report-by">
          {last.confidence && `The AI is ${CONFIDENCE[last.confidence]}. `}Written by {plainModels(last.model)}. It can be wrong.
          {incident.ended === null && " The report comes when the incident is over."}
        </p>
      )}
    </>
  );
}
