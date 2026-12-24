const GAP = 12;
const ROOMY = 1.35;
const TALLER = 1.12;

export function rowsIn(height: number, items: number, row: number): { rows: number; tall: number | null } {
  const fit = Math.max(1, Math.floor((height + GAP) / (row + GAP)));
  const rows = Math.min(fit, items);
  const each = (height + GAP) / rows - GAP;
  return { rows, tall: items <= rows && each > row * ROOMY ? Math.round(row * TALLER) : null };
}
