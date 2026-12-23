import type { ComponentProps } from "react";
import TodayHome from "../Home";
import { useTitle } from "../title";
import Today from "../Today";

export type HomeProps = ComponentProps<typeof TodayHome>;

export default function Home(props: HomeProps) {
  useTitle("Home");
  return (
    <Today>
      <TodayHome {...props} />
    </Today>
  );
}
