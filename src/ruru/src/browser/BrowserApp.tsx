import "../App.css";
import "../settings/settings.css";
import "./theme.css";
import "./browser.css";
import { useCallback, useEffect, useRef, useState } from "react";
import { connectBrowser, Gone, openSession, SignedOut, type Session } from "../app/bridge";
import Owl from "../app/Owl";
import { message } from "../settings/securityText";
import { Access } from "./access";
import { DEVICE, incidentAt, takeCode, usePath } from "./address";
import AdminApp from "./AdminApp";
import IncidentsApp from "./IncidentsApp";
import NewDevice from "./NewDevice";
import SignIn from "./SignIn";

type Gate = { at: "opening" } | { at: "failed"; why: string } | { at: "sign-in"; expired: boolean } | { at: "open"; session: Session };

export default function BrowserApp({ reload = () => window.location.reload() }: { reload?: () => void }) {
  const path = usePath();
  const [gate, setGate] = useState<Gate>({ at: "opening" });
  const [attempt, setAttempt] = useState(0);
  const linked = useRef(false);

  const leave = useCallback(() => {
    setGate({ at: "sign-in", expired: linked.current });
    linked.current = false;
  }, []);
  useEffect(() => connectBrowser(leave), [leave]);

  const retry = useCallback(() => {
    setGate({ at: "opening" });
    setAttempt((now) => now + 1);
  }, []);
  useEffect(() => {
    const onHash = () => window.location.hash.length > 1 && window.location.pathname !== DEVICE && retry();
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [retry]);

  useEffect(() => {
    if (path === DEVICE) return;
    let current = true;
    const incident = incidentAt(path) || null;
    const { code, forget } = takeCode();
    openSession(incident, incident && code).then(
      (session) => {
        forget();
        if (!current) return;
        linked.current = session.access === "incident";
        setGate({ at: "open", session });
      },
      (error: unknown) => {
        const refused = error instanceof Gone;
        if (refused || error instanceof SignedOut) forget();
        if (!current || error instanceof SignedOut) return;
        if (refused) setGate({ at: "sign-in", expired: true });
        else setGate((now) => (now.at === "open" ? now : { at: "failed", why: message(error) }));
      },
    );
    return () => {
      current = false;
    };
  }, [path, attempt]);

  useEffect(() => {
    if (gate.at === "sign-in") document.title = "Sign in · Ruru";
  }, [gate]);

  if (path === DEVICE) return <NewDevice onSignedIn={retry} />;
  if (gate.at === "sign-in") return <SignIn expired={gate.expired} onSignedIn={retry} />;
  if (gate.at !== "open") {
    const failed = gate.at === "failed";
    return (
      <main className="browser browser-alone">
        <Owl mood={failed ? "puzzled" : "searching"} className="browser-owl" />
        <h1>Ruru</h1>
        {failed && (
          <div className="browser-problem">
            <p className="test-failed" role="alert">
              {gate.why}
            </p>
            <button type="button" className="browser-button is-primary" onClick={retry}>
              Try again
            </button>
          </div>
        )}
      </main>
    );
  }
  const { session } = gate;
  return (
    <Access value={session.access}>
      {session.access === "admin" ? <AdminApp reload={reload} onSignedOut={leave} /> : <IncidentsApp session={session} onSignedOut={leave} />}
    </Access>
  );
}
