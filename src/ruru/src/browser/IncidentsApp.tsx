import { useEffect, useState } from "react";
import type { Session } from "../app/bridge";
import { message } from "../settings/securityText";
import { INCIDENTS, incidentAt, replacePath, usePath } from "./address";
import { leave } from "./answers";
import Frame from "./Frame";
import Incidents from "./Incidents";

export default function IncidentsApp({ session, onSignedOut }: { session: Session; onSignedOut: () => void }) {
  const incident = incidentAt(usePath());
  const linked = session.access === "incident";
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    if (incident === null) replacePath(INCIDENTS);
  }, [incident]);
  if (incident === null) return null;

  const signOutHere = async () => {
    try {
      await leave();
      onSignedOut();
    } catch (error) {
      setFailure(message(error));
    }
  };
  return (
    <Frame section={INCIDENTS} sections={linked ? [] : [INCIDENTS]} agent={!linked} one={incident !== ""}>
      <Incidents id={incident} supported />
      {!incident && (
        <footer className="browser-who">
          <p className="muted">Signed in as {session.name}</p>
          <button type="button" className="browser-button" onClick={() => void signOutHere()}>
            Sign out
          </button>
          {failure && (
            <p className="test-failed" role="alert">
              {failure}
            </p>
          )}
        </footer>
      )}
    </Frame>
  );
}
