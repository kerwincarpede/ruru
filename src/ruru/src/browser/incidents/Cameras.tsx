import { cameraLabel } from "../../app/frigate";
import { showMessage } from "../../ui/message";
import Segments from "../../ui/Segments";
import { usePlace, usePlaceActions } from "./usePlace";

export default function Cameras() {
  const { cameras, camera, shot } = usePlace();
  const { pick } = usePlaceActions();
  if (cameras.length < 2) return null;
  return (
    <Segments
      label="Camera"
      options={cameras.map((value) => ({ value, label: cameraLabel(value) }))}
      value={camera ?? shot?.camera ?? cameras[0]}
      onChange={(value) => {
        if (!pick(value)) showMessage(`No picture from ${cameraLabel(value)}`);
      }}
    />
  );
}
