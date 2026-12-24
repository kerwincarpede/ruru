import { useState } from "react";
import { cameraLabel } from "../../app/frigate";
import { exactClock } from "../../app/times";
import Icon from "../../ui/Icon";
import { clipsOf } from "../incidentData";
import { pictureKey } from "./pictures";
import Still from "./Still";
import { usePlace, usePlaceActions } from "./usePlace";

export default function Frames() {
  const { item, detail, moments, shot } = usePlace();
  const { jump } = usePlaceActions();
  const [wanted, setWanted] = useState(false);
  const shots = moments.flatMap((moment) => moment.shots);
  if (!item || !detail || shots.length < 2) return null;
  const folds = clipsOf(detail).length > 0;
  const open = wanted || !folds;
  return (
    <div className="frames" role="group" aria-label="All pictures">
      <h3>
        {folds ? (
          <button type="button" className="frames-fold" aria-expanded={open} onClick={() => setWanted(!open)}>
            {shots.length} pictures
            <Icon name={open ? "chevron-up" : "chevron-down"} />
          </button>
        ) : (
          `${shots.length} pictures`
        )}
      </h3>
      {(open ? shots : []).map((one) => (
        <button
          key={`${one.camera} ${one.at} ${one.token}`}
          type="button"
          className="frames-one"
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
