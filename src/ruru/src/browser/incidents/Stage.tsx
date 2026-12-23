import { cameraLabel } from "../../app/frigate";
import Picture from "../../ui/Picture";
import { pictureAddress } from "../incidentData";
import { usePlacePart } from "./usePlace";

export default function Stage() {
  const id = usePlacePart((place) => place.item?.id ?? null);
  const poster = usePlacePart((place) => place.poster);
  const camera = usePlacePart((place) => place.shot?.camera ?? null);
  return <Picture src={id && poster && pictureAddress(id, poster)} alt={camera ? cameraLabel(camera) : ""} className="scene-picture" />;
}
