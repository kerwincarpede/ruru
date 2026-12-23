import "../App.css";
import "../settings/settings.css";
import "./theme.css";
import "./browser.css";
import { useCallback, useEffect, useRef, useState } from "react";
import { connectBrowser, Gone, openSession, SignedOut, type Session } from "../app/bridge";
import { message } from "../settings/securityText";
import { Access } from "./access";
import { DEVICE, incidentIn } from "./address";
import AdminApp from "./AdminApp";
import { takeCode, usePath } from "./history";
import IncidentsApp from "./IncidentsApp";
import Lone, { Problem } from "./Lone";
import NewDevice from "./NewDevice";
import SignIn from "./SignIn";
import { useTitle } from "./title";

export const RENEW_MS = 60 * 60 * 1000;

type Gate = { at: "opening" } | { at: "failed"; why: string } | { at: "sign-in"; expired: boolean } | { at: "open"; session: Session };

interface Asked {
  incident: string | null;
  attempt: number;
  at: number;
  access: Session["access"] | null;
}

function SignInPage(props: { expired: boolean; onSignedIn: () => void }) {
  useTitle("Sign in");
  return <SignIn {...props} />;
}

export default function BrowserApp({ reload = () => window.location.reload() }: { reload?: () => void }) {
  const path = usePath();
  const [gate, setGate] = useState<Gate>({ at: "opening" });
  const [attempt, setAttempt] = useState(0);
  const asked = useRef<Asked | null>(null);

  const leave = useCallback(() => {
    setGate({ at: "sign-in", expired: asked.current?.access === "incident" });
    asked.current = asked.current && { ...asked.current, access: null };
  }, []);
  useEffect(() => connectBrowser(leave), [leave]);

  const again = useCallback(() => setAttempt((now) => now + 1), []);
  const retry = useCallback(() => {
    setGate({ at: "opening" });
    again();
  }, [again]);
  useEffect(() => {
    const onHash = () => window.location.hash.length > 1 && window.location.pathname !== DEVICE && retry();
    const onLook = () => !document.hidden && asked.current?.access && Date.now() - asked.current.at > RENEW_MS && again();
    window.addEventListener("hashchange", onHash);
    document.addEventListener("visibilitychange", onLook);
    return () => {
      window.removeEventListener("hashchange", onHash);
      document.removeEventListener("visibilitychange", onLook);
    };
  }, [retry, again]);

  useEffect(() => {
    if (path === DEVICE) return;
    const incident = incidentIn(path);
    const before = asked.current;
    const bound = before?.access !== "admin" && before?.access !== "incidents";
    if (before?.attempt === attempt && Date.now() - before.at < RENEW_MS && !(bound && before.incident !== incident)) return;
    const mine: Asked = { incident, attempt, at: Date.now(), access: before?.access ?? null };
    asked.current = mine;
    const { code, forget } = takeCode();
    openSession(incident, incident && code).then(
      (session) => {
        forget();
        if (asked.current !== mine) return;
        mine.access = session.access;
        setGate({ at: "open", session });
      },
      (error: unknown) => {
        const refused = error instanceof Gone;
        if (refused || error instanceof SignedOut) forget();
        if (asked.current !== mine || error instanceof SignedOut) return;
        if (refused) setGate({ at: "sign-in", expired: true });
        else setGate((now) => (now.at === "open" ? now : { at: "failed", why: message(error) }));
      },
    );
  }, [path, attempt]);

  if (path === DEVICE) return <NewDevice onSignedIn={retry} />;
  if (gate.at === "sign-in") return <SignInPage expired={gate.expired} onSignedIn={retry} />;
  if (gate.at === "opening") return <Lone mood="searching" />;
  if (gate.at === "failed") {
    return (
      <Lone mood="puzzled">
        <Problem text={gate.why} onRetry={retry} />
      </Lone>
    );
  }
  const { session } = gate;
  return (
    <Access value={session.access}>
      {session.access === "admin" ? <AdminApp reload={reload} onSignedOut={leave} /> : <IncidentsApp session={session} onSignedOut={leave} />}
    </Access>
  );
}
