import type { Cite, IncidentAssessment, IncidentReport, Statement } from "../app/api";
import Cites, { type CitesProps } from "./Cites";
import { CONFIDENCE, eventText } from "./incidentData";
import { eventOf } from "./lanes";
import { Meter } from "./Threat";
import { exactClock } from "./times";

type ReportProps = Omit<CitesProps, "cites">;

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

/** What the AI says happened. It fills in while the report is written, and before that has what is known so far. */
export default function Report(props: ReportProps) {
  const { incident } = props;
  const { report, events } = incident;
  const last = incident.assessments[incident.assessments.length - 1];
  const claims = (statements: Statement[]) =>
    statements.map(({ text, cites }, index) => (
      <div key={index} className="claim">
        <p>{text}</p>
        <Cites {...props} cites={cites} />
      </div>
    ));
  const live = (assessment: IncidentAssessment) => (
    <div className="claim">
      <p>
        {assessment.seen} {assessment.why}
      </p>
      <Cites {...props} cites={pictures(assessment.pictures)} />
    </div>
  );
  const written = report !== null && !(report.finished && report.threat === null);

  /** The first part: the summary, or the best there is until it comes. */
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
          <div key={index} className="claim">
            <p>{eventText(event)}</p>
            <Cites {...props} cites={[{ event: index }, ...pictures(incident.pictures.filter((picture) => eventOf(events, picture) === index).map(({ token }) => token))]} />
          </div>
        ))}
        <p className="muted pending">{last ? `The AI could not answer: ${last.why}` : "The AI has not answered yet. The pictures and events are here as they come."}</p>
      </>
    );
  };
  return (
    <>
      <section className="lead">
        <h2>What happened</h2>
        {lead()}
      </section>
      {written && report.observations.length > 0 && (
        <section>
          <h2>What the cameras recorded</h2>
          {claims(report.observations)}
        </section>
      )}
      {written && report.conclusions.length > 0 && (
        <section>
          <h2>What it probably means</h2>
          {claims(report.conclusions)}
        </section>
      )}
      {written && <Doubts report={report} />}
      {written && report.finished && (
        <p className="report-by">
          {report.confidence && `The AI is ${CONFIDENCE[report.confidence]}. `}Written by {report.model}. It can be wrong.
        </p>
      )}
      {!written && last?.threat && (
        <p className="report-by">
          {last.confidence && `The AI is ${CONFIDENCE[last.confidence]}. `}Written by {last.model}. It can be wrong.
          {incident.ended === null && " The report comes when the incident is over."}
        </p>
      )}
    </>
  );
}
