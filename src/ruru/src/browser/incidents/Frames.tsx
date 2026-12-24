import { cameraLabel } from "../../app/frigate";
import { exactClock } from "../../app/times";
import { pictureKey } from "./pictures";
import Still from "./Still";
import { usePlace, usePlaceActions } from "./usePlace";

export default function Frames() {
  const { item, detail, moments, shot } = usePlace();
  const { jump } = usePlaceActions();
  const shots = moments.flatMap((moment) => moment.shots);
  if (!item || !detail || shots.length < 2) return null;
  return (
    <div className="frames" role="group" aria-label="All pictures">
      <h3>{shots.length} pictures</h3>
      {shots.map((one) => (
        <button
          key={`${one.camera} ${one.at} ${one.token}`}
          type="button"
          aria-label={`${cameraLabel(one.camera)} ${exactClock(one.at)}`}
          aria-current={one.token === shot?.token ? "true" : undefined}
          onClick={() => jump(one.at, one.camera)}
        >
          <span className="frames-picture">
            <Still picture={one.token && pictureKey(item.id, one.token)} />
          </span>
          <span className="number">{exactClock(one.at)}</span>
        </button>
      ))}
    </div>
  );
}
