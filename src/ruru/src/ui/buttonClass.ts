export type ButtonKind = "plain" | "main" | "flat" | "danger" | "fine" | "concern";

export function buttonClass(kind: ButtonKind = "plain", more = ""): string {
  return ["button", kind !== "plain" && `is-${kind}`, more].filter(Boolean).join(" ");
}
