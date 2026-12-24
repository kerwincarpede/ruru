export const LEAST_PICTURE = 128;

export interface Span {
  top: number;
  bottom: number;
}

export function pictureHeight(natural: number, answer: Span, edge: number): number {
  const over = answer.bottom - edge;
  if (over <= 0) return natural;
  if (natural - over >= LEAST_PICTURE) return natural - over;
  const beneath = natural - (answer.top - edge);
  return Math.max(LEAST_PICTURE, Math.min(natural, beneath));
}

export function cutRow(rows: Span[], edge: number, bar: number): { index: number; by: number } | null {
  const index = rows.findIndex(({ top, bottom }) => top < bar && bottom > edge + 0.5);
  return index < 0 ? null : { index, by: Math.ceil(bar - rows[index].top) };
}
