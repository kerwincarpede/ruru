import { useEffect } from "react";
import type { Session } from "../app/bridge";
import { message } from "../settings/securityText";
import { showMessage } from "../ui/message";
import { incidentAddress, INCIDENTS } from "./address";
import { leave } from "./answers";
import Grid from "./grid/Grid";
import { replacePath, useVisit, type Visit } from "./history";
import Incidents from "./incidents/Incidents";
import Shell from "./Shell";

function elsewhere({ page, incident, over }: Visit, linked: boolean): string | null {
  if (linked) return (over || page !== "incidents") && incident ? incidentAddress(incident) : null;
  if (over?.kind === "settings") return INCIDENTS;
  return !over && (page === "home" || page === "wall") ? INCIDENTS : null;
}

export default function IncidentsApp({ session, onSignedOut }: { session: Session; onSignedOut: () => void }) {
  const visit = useVisit();
  const linked = session.access === "incident";
  const to = elsewhere(visit, linked);
  useEffect(() => {
    if (to !== null) replacePath(to);
  }, [to]);

  const signOut = async () => {
    try {
      await leave();
      onSignedOut();
    } catch (error) {
      showMessage(message(error));
    }
  };
  return (
    <Shell agent name={session.name ?? undefined} onSignOut={() => void signOut()}>
      {to === null && (visit.page === "grid" ? <Grid supported /> : <Incidents supported />)}
    </Shell>
  );
}
