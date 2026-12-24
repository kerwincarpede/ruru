import type { IncidentItem } from "../../app/api";
import Icon from "../../ui/Icon";
import Fold from "./Fold";
import { causesOf } from "./started";

const MOST = 3;

export default function Started({ item }: { item: IncidentItem }) {
  const groups = causesOf(item);
  if (groups.length === 0) return null;
  return (
    <section className="details-part" aria-label="What started it">
      {groups.map(({ causes, mode }, index) => (
        <div key={index} className="details-causes">
          <Fold
            most={MOST}
            more={`Show all ${causes.length} sensors`}
            rows={causes.map(({ name, line, alarm }) => (
              <div key={name} className={alarm ? "details-cause" : "details-cause is-calm"}>
                <span className="details-cause-icon">
                  <Icon name={alarm ? "siren" : "camera"} />
                </span>
                <p>
                  <b>{name}</b> <span className="number">{line}</span>
                </p>
              </div>
            ))}
          />
          {mode && <p className="details-fine">{mode}</p>}
        </div>
      ))}
    </section>
  );
}
