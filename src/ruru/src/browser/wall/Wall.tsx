import "./wall-page.css";
import { useContext, useMemo, useState, type ReactNode } from "react";
import type { Settings } from "../../app/api";
import { cameraLabel } from "../../app/frigate";
import Button from "../../ui/Button";
import { Names } from "../../ui/names";
import State, { Loading } from "../../ui/State";
import { settingsAddress } from "../address";
import { useVisit } from "../history";
import PageLink from "../PageLink";
import { useTitle } from "../title";
import { useKeptScroll } from "../useKeptScroll";
import Display from "./Display";
import Editor from "./Editor";

export interface WallProps {
  settings: Settings;
  cameras: string[] | null | undefined;
  onSettings: (settings: Settings) => void;
  onRetry: () => void;
}

export default function Wall({ settings, cameras, onSettings, onRetry }: WallProps) {
  useTitle("Wall");
  const page = useKeptScroll<HTMLDivElement>(useVisit().beneath);
  const server = settings.frigateUrl;
  const [last, setLast] = useState<{ server: string; cameras: string[] } | null>(null);
  if (server && cameras?.length && (last?.server !== server || last.cameras.join("\n") !== cameras.join("\n"))) setLast({ server, cameras });
  const kept = last?.server === server ? last.cameras : null;
  const others = useContext(Names);
  const names = useMemo(() => new Set([...others, ...(kept ?? []).map(cameraLabel)]), [others, kept]);
  const display = <Display settings={settings} onSettings={onSettings} />;
  const again = (
    <Button onClick={onRetry}>
      Try again
    </Button>
  );

  const body = () => {
    if (server && kept) {
      const problem = cameras === null ? "Ruru can’t reach Frigate, so these may not be all the cameras it has now." : cameras?.length === 0 && "Frigate has no cameras now.";
      return (
        <Editor
          key={server}
          server={server}
          cameras={kept}
          settings={settings}
          onSettings={onSettings}
          display={display}
          problem={
            problem && (
              <div className="wall-page-problem">
                <p role="alert">{problem} Your changes are kept.</p>
                {cameras === null && again}
              </div>
            )
          }
        />
      );
    }
    let state: ReactNode = <Loading>Looking for your cameras</Loading>;
    if (!server) {
      state = (
        <State title="No cameras yet">
          <p>
            Enter your Frigate address in <PageLink to={settingsAddress("frigate")}>Settings</PageLink>.
          </p>
        </State>
      );
    } else if (cameras === null) {
      state = (
        <State alert title="Ruru can’t reach Frigate">
          <p>The cameras can’t be arranged now.</p>
          {again}
        </State>
      );
    } else if (cameras) state = <State title="Frigate has no cameras" />;
    return (
      <div className="wall-page-body is-bare">
        <header className="wall-page-head">
          <h1>Wall</h1>
          <p>On the house’s screen</p>
        </header>
        <div className="wall-page-view">{state}</div>
        <div className="wall-page-panel">{display}</div>
      </div>
    );
  };

  return (
    <Names value={names}>
      <div ref={page} className="wall-page">
        {body()}
      </div>
    </Names>
  );
}
