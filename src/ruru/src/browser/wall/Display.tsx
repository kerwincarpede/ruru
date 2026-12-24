import { useId, useState } from "react";
import { getSettings, saveWallOptions, setFullScreen, type Settings, type WallOptions } from "../../app/api";
import { message } from "../../settings/securityText";
import Switch from "../../ui/Switch";
import { settingsAddress } from "../address";
import PageLink from "../PageLink";

interface DisplayProps {
  settings: Settings;
  onSettings: (settings: Settings) => void;
}

export default function Display({ settings, onSettings }: DisplayProps) {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const change = async (apply: (now: Settings) => Promise<Settings>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      onSettings(await apply(await getSettings()));
    } catch (failure) {
      setError(message(failure));
    }
    setBusy(false);
  };
  const option = (name: string, label: string, hint: string, checked: boolean, apply: (now: Settings, on: boolean) => Promise<Settings>) => (
    <div className="wall-display-row" title={hint}>
      <label htmlFor={`${id}-${name}`}>
        <b>{label}</b>
        <span id={`${id}-${name}-hint`}>{hint}</span>
      </label>
      <Switch id={`${id}-${name}`} label={label} describedBy={`${id}-${name}-hint`} checked={checked} onChange={(on) => void change((now) => apply(now, on))} />
    </div>
  );
  const wall = (key: "dynamicWall" | "lockRatio" | "fitToWindow", label: string, hint: string) =>
    option(key, label, hint, settings.wall[key], async (now, on) => {
      const next: WallOptions = { ...now.wall, [key]: on };
      await saveWallOptions(next);
      return { ...now, wall: next };
    });

  return (
    <section className="wall-display" aria-labelledby={id} aria-busy={busy}>
      <h2 id={id}>
        Display <span>Changes at once</span>
      </h2>
      <div className="wall-display-rows">
        {wall("dynamicWall", "Dynamic wall", settings.mqtt.enabled ? "Cameras that see something grow." : "Cameras that see something grow. Needs Home Assistant, in Settings.")}
        {wall("lockRatio", "Keep tiles 16:9", "Every camera keeps the shape of its picture.")}
        {wall("fitToWindow", "Fit to window", "Shrinks the wall until every camera is in view.")}
        {option("full-screen", "Full screen", "Hides everything else on Ruru’s screen.", settings.fullScreen, async (now, fullScreen) => {
          await setFullScreen(fullScreen);
          return { ...now, fullScreen };
        })}
      </div>
      {error && (
        <p className="wall-page-wrong" role="alert">
          {error}
        </p>
      )}
      <PageLink className="wall-display-more" to={settingsAddress("appearance")}>
        More in Appearance
      </PageLink>
    </section>
  );
}
