import { useMemo } from "react";
import { useDetailsOf } from "../details";
import { pictureAddress } from "../incidentData";
import { useSaved } from "../saved";

export function usePictures(cameras: string[]): ReadonlyMap<string, string> {
  const { items } = useSaved();
  const seen = cameras.flatMap((camera) => {
    const id = items?.find(({ moments }) => moments.some((moment) => moment.camera === camera))?.id;
    return id ? [{ camera, id }] : [];
  });
  const read = useDetailsOf([...new Set(seen.map(({ id }) => id))]);
  const key = JSON.stringify(
    seen.flatMap(({ camera, id }) => {
      const picture = read.get(id)?.detail?.pictures.findLast((one) => one.camera === camera);
      return picture ? [[camera, pictureAddress(id, picture.token)]] : [];
    }),
  );
  return useMemo(() => new Map(JSON.parse(key) as [string, string][]), [key]);
}
