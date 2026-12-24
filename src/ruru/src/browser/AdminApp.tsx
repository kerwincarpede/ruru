import { useState } from "react";
import { message } from "../settings/securityText";
import { showMessage } from "../ui/message";
import { leave } from "./answers";
import Grid from "./grid/Grid";
import type { Release } from "./health";
import { closeOver, useVisit } from "./history";
import Home from "./home/Home";
import Incidents from "./incidents/Incidents";
import Lone, { Problem } from "./Lone";
import Settings from "./settings/Settings";
import Shell from "./Shell";
import { useAdmin } from "./useAdmin";
import Wall from "./wall/Wall";

export default function AdminApp({ reload, onSignedOut }: { reload: () => void; onSignedOut: () => void }) {
  const visit = useVisit();
  const admin = useAdmin(visit);
  const [release, setRelease] = useState<Release | null>(null);
  const { loaded, failure } = admin;
  const { page, over } = visit;
  const problem = failure !== null && <Problem failure={failure} onRetry={admin.retry} quietly={admin.again} />;
  if (!loaded) return <Lone mood={failure === null ? "searching" : "puzzled"}>{problem}</Lone>;

  const signOut = async () => {
    try {
      await leave();
      onSignedOut();
    } catch (error) {
      showMessage(message(error));
    }
  };
  const supported = loaded.info.securityAgent;
  const open = loaded.read >= admin.opened;
  const shown = () => {
    if (page === "incidents") return <Incidents supported={supported} />;
    if (page === "grid") return <Grid supported={supported} />;
    if (problem && !over) return <Lone mood="puzzled">{problem}</Lone>;
    if (!open) return null;
    if (page === "home") return <Home settings={loaded.settings} info={loaded.info} reachable={admin.cameras !== null} release={release} onRelease={setRelease} />;
    return <Wall key={admin.opened} settings={loaded.settings} cameras={admin.cameras && admin.cameras.map((camera) => camera.name)} onSettings={(settings) => admin.change(() => settings)} onRetry={admin.lookAgain} />;
  };
  return (
    <Shell
      agent={supported}
      onSignOut={() => void signOut()}
      settings={over?.kind === "settings" && <Settings page={over.page} admin={admin} onClose={() => closeOver()} onSignOut={() => void signOut()} onSignedOut={onSignedOut} onUpdated={() => setRelease(null)} onInstalled={reload} />}
    >
      {shown()}
    </Shell>
  );
}
