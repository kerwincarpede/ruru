import "./App.css";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { appInfo, frigateCameras, getSettings, type AppInfo, type Settings } from "./app/api";
import { connectBrowser, signIn, signOut, SignedOut } from "./app/bridge";
import type { Camera } from "./app/frigate";
import Owl from "./app/Owl";
import { versionLabel } from "./app/updates";
import SettingsDialog from "./settings/SettingsDialog";
import { wallPlacements } from "./wall/layout";

/** The wall's size for the Dynamic wall preview; the browser can't know the real one. */
const PREVIEW_SIZE = { width: 1920, height: 1080 };

type View = { kind: "loading" } | { kind: "signIn" } | { kind: "home"; note: string | null } | { kind: "settings" } | { kind: "failed"; message: string };

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function SignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await signIn(password);
      onSignedIn();
    } catch (failure) {
      setError(message(failure));
      setBusy(false);
    }
  };
  return (
    <form className="remote-sign-in" onSubmit={submit}>
      <div className="field">
        <label className="field-label" htmlFor="sign-in-password">
          Remote access password
        </label>
        <input id="sign-in-password" type="password" autoComplete="current-password" autoFocus value={password} onChange={(event) => setPassword(event.target.value)} />
      </div>
      {error && (
        <p className="test-failed" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="connect" disabled={!password || busy}>
        {busy ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}

/** Ruru in a browser: its Settings, without the wall, after signing in. */
export default function RemoteApp() {
  const [view, setView] = useState<View>({ kind: "loading" });
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [cameras, setCameras] = useState<Camera[]>([]);
  const url = settings?.frigateUrl ?? null;

  // The settings are read again each time, since Ruru's own window and Home
  // Assistant change them too.
  const open = useCallback(
    () =>
      Promise.all([getSettings(), appInfo()]).then(
        ([now, about]) => {
          setSettings(now);
          setInfo(about);
          setView({ kind: "settings" });
        },
        (error: unknown) => {
          if (!(error instanceof SignedOut)) setView({ kind: "failed", message: message(error) });
        },
      ),
    [],
  );
  // The first answer says whether this browser is signed in.
  useEffect(() => {
    connectBrowser(() => setView({ kind: "signIn" }));
    void open();
  }, [open]);

  useEffect(() => {
    if (!url) return;
    let current = true;
    frigateCameras(url).then(
      (found) => {
        if (current) setCameras(found);
      },
      // Without them the Dynamic wall's choices stay hidden.
      () => {
        if (current) setCameras([]);
      },
    );
    return () => {
      current = false;
    };
  }, [url]);

  const leave = async () => {
    try {
      await signOut();
      setView({ kind: "signIn" });
    } catch (error) {
      setView({ kind: "failed", message: message(error) });
    }
  };

  const layout = url ? settings?.layouts[url] : undefined;
  const onWall = url ? wallPlacements(cameras.map((camera) => camera.name), layout).map((tile) => tile.camera) : [];
  const objects = [...new Set(cameras.filter((camera) => onWall.includes(camera.name)).flatMap((camera) => camera.trackedObjects ?? []))].sort();

  return (
    <main className="window placeholder">
      <section className="hero">
        <Owl mood="awake" className="hero-owl" />
        <h1>Ruru</h1>
        {view.kind === "signIn" && <SignIn onSignedIn={() => void open()} />}
        {view.kind === "failed" && (
          <>
            <p className="remote-problem test-failed" role="alert">
              {view.message}
            </p>
            <button type="button" className="connect" onClick={() => void open()}>
              Try again
            </button>
          </>
        )}
        {view.kind === "home" && (
          <>
            {view.note && (
              <p className="note" role="status">
                {view.note}
              </p>
            )}
            <button type="button" className="connect" onClick={() => void open()}>
              Change settings
            </button>
            <button type="button" className="remote-out" onClick={() => void leave()}>
              Sign out
            </button>
          </>
        )}
      </section>
      {view.kind === "settings" && settings && (
        <SettingsDialog
          remote
          settings={settings}
          info={info}
          wallCameras={onWall}
          wallObjects={objects}
          wallLayout={layout}
          wallSize={PREVIEW_SIZE}
          onSaved={saved}
          onMqttSaved={saved}
          onDynamicWallSaved={saved}
          onWallSaved={(wall) => saved({ ...settings, wall })}
          onChannelSaved={setSettings}
          onAutoUpdateSaved={setSettings}
          onUpdate={() => {}}
          // Only Settings can still be open: saving moves on before closing.
          onClose={() => setView((now) => (now.kind === "settings" ? { kind: "home", note: null } : now))}
        />
      )}
      {info && view.kind !== "signIn" && (
        <footer className="footer" aria-label="About Ruru">
          <span>{versionLabel(info, settings?.updateChannel ?? "stable")}</span>
        </footer>
      )}
    </main>
  );

  function saved(next: Settings) {
    setSettings(next);
    setView({ kind: "home", note: "Saved. Ruru is using the new settings." });
  }
}
