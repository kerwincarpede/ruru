import TodayIncidents from "../Incidents";
import Today from "../Today";

export interface GridProps {
  supported: boolean;
}

export default function Grid({ supported }: GridProps) {
  return (
    <Today>
      <TodayIncidents id="" supported={supported} />
    </Today>
  );
}
