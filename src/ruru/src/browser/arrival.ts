import { openPath } from "./address";

let next = false;

export function goNext(path: string): void {
  next = true;
  openPath(path);
}

export function arrivedByNext(): boolean {
  const arrived = next;
  next = false;
  return arrived;
}
