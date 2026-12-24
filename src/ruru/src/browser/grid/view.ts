export type View = "timeline" | "grid" | "list";

const KEPT = "ruru.view";

export function keptView(): View {
  try {
    return window.localStorage.getItem(KEPT) === "list" ? "list" : "grid";
  } catch {
    return "grid";
  }
}

export function keepView(view: View): void {
  try {
    window.localStorage.setItem(KEPT, view);
  } catch {}
}
