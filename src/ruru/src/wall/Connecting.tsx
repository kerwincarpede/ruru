import { cameraLabel } from "../app/frigate";
import { frigateProblem } from "./frigateProblem";
import WallNotice from "./WallNotice";

export const MAX_DOTS = 12;

type ConnectingProps =
  | { stage: "frigate"; server: string; error?: string | null; attempt?: number; onRetry: () => void; onSettings: () => void }
  | { stage: "cameras"; cameras: string[]; connected: string[] }
  | { stage: "reconnecting"; cameras: string[]; reconnecting: string[] };

function problemText(error: string, server: string) {
  const problem = frigateProblem(error);
  switch (problem.kind) {
    case "waiting":
      return {
        title: "Waiting for Frigate…",
        detail: `Frigate at ${server} isn't answering yet. It may still be starting. If this lasts, check the address with Test connection in Settings.`,
      };
    case "status":
      return {
        title: "Frigate turned Ruru away",
        detail: `Frigate at ${server} answered with HTTP ${problem.status}. Check the address, and that Frigate allows access without signing in on this port.`,
      };
    case "unexpected":
      return {
        title: "That doesn't look like Frigate",
        detail: `Something answered at ${server}, but not with Frigate's camera list. Check the address and port.`,
      };
    case "unreachable":
      return {
        title: "Ruru can't reach Frigate",
        detail: `Nothing answered at ${server}. Check that Frigate is running and that this computer is on the same network.`,
      };
  }
}

function CameraDots({ cameras, isOn, offLabel }: { cameras: string[]; isOn: (camera: string) => boolean; offLabel: string }) {
  const total = cameras.length;
  const done = cameras.filter(isOn).length;
  return total <= MAX_DOTS ? (
    <ul className="wall-notice-dots" aria-label="Cameras">
      {cameras.map((camera) => {
        const on = isOn(camera);
        return <li key={camera} className={on ? "is-on" : undefined} aria-label={`${cameraLabel(camera)}: ${on ? "connected" : offLabel}`} />;
      })}
    </ul>
  ) : (
    <div className="wall-notice-progress" role="progressbar" aria-label="Cameras connected" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
      <span style={{ width: `${(done / total) * 100}%` }} />
    </div>
  );
}

export default function Connecting(props: ConnectingProps) {
  if (props.stage === "reconnecting") {
    const { cameras, reconnecting } = props;
    const down = cameras.filter((camera) => reconnecting.includes(camera)).length;
    return (
      <WallNotice mood="searching" title="Reconnecting to Frigate" overlay>
        <p>
          {down} of {cameras.length} cameras lost their video. Ruru keeps trying on its own.
        </p>
        <CameraDots cameras={cameras} isOn={(camera) => !reconnecting.includes(camera)} offLabel="reconnecting" />
      </WallNotice>
    );
  }
  if (props.stage === "cameras") {
    const { cameras, connected } = props;
    const done = cameras.filter((camera) => connected.includes(camera)).length;
    const total = cameras.length;
    const latest = connected.length ? cameras.indexOf(connected[connected.length - 1]) : -1;
    const look = latest < 0 || total < 2 ? 0 : (latest / (total - 1)) * 2 - 1;
    return (
      <WallNotice mood="counting" look={look} title="Connecting to your cameras" overlay>
        <p className="wall-notice-count">
          {done} of {total} {total === 1 ? "camera" : "cameras"} connected
        </p>
        <CameraDots cameras={cameras} isOn={(camera) => connected.includes(camera)} offLabel="connecting" />
      </WallNotice>
    );
  }
  const { server, error, attempt = 0, onRetry, onSettings } = props;
  if (!error) {
    return (
      <WallNotice mood="scanning" title="Looking for cameras">
        <p>Asking Frigate at {server}</p>
      </WallNotice>
    );
  }
  const { title, detail } = problemText(error, server);
  return (
    <WallNotice mood="drowsy" owlKey={attempt} title={title}>
      <p>{detail}</p>
      <p className="wall-notice-small">Ruru keeps trying on its own.</p>
      {error !== title && <code className="wall-notice-error">{error}</code>}
      <div className="wall-notice-buttons">
        <button type="button" className="primary" onClick={onRetry}>
          Try again
        </button>
        <button type="button" onClick={onSettings}>
          Settings
        </button>
      </div>
    </WallNotice>
  );
}
