import type { ComponentProps } from "react";
import { useTitle } from "../title";
import Today from "../Today";
import WallPage from "../WallPage";

export type WallProps = ComponentProps<typeof WallPage>;

export default function Wall(props: WallProps) {
  useTitle("Wall");
  return (
    <Today>
      <WallPage {...props} />
    </Today>
  );
}
