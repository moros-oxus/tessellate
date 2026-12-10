import type { FigmaStyle } from '@vertekum/ext-export-figma';

/**
 * An effect style as it lands in a host: one shadow layer per model layer, in index order. ONE
 * rule shared by plan and the adapters, so what the plan writes is exactly what a host is asked
 * to hold.
 *
 * The model gives an effect style flat, per layer, ready to apply: `0/color` (sRGB
 * `{r,g,b,a}`, as a COLOR variable holds it), `0/offsetX`, `0/offsetY`, `0/blur`, `0/spread`
 * (px strings), and `0/inset` on an inner shadow; then `1/…`. Values are written as given —
 * the exporter translates, tessellate applies. A style this cannot read is not half-applied: it
 * gets notes and no layers.
 */

export interface ShadowLayer {
  /** `inner` when the model's layer is inset. */
  kind: 'drop' | 'inner';
  color: { r: number; g: number; b: number; a: number };
  offsetX: number;
  offsetY: number;
  blur: number;
  spread: number;
}

export interface EffectForm {
  layers: ShadowLayer[];
  /** Why the style can't be written, when it can't. Empty means every layer was read. */
  notes: string[];
}

/** A model from before effect members were host-ready gives authored values instead. */
const REEXPORT = 're-export with @vertekum/ext-export-figma 0.18.1 or later';

const LENGTHS = ['offsetX', 'offsetY', 'blur', 'spread'] as const;

export function effectForm(style: FigmaStyle): EffectForm {
  const notes: string[] = [];
  const byLayer = new Map<number, Map<string, unknown>>();
  for (const { property, value } of style.properties) {
    const match = /^(\d+)\/(.+)$/.exec(property);
    if (!match) {
      notes.push(
        `style '${style.name}': '${property}' is not a shadow layer member — ${REEXPORT}`,
      );
      continue;
    }
    const index = Number(match[1]);
    let layer = byLayer.get(index);
    if (!layer) {
      layer = new Map();
      byLayer.set(index, layer);
    }
    layer.set(match[2] as string, value);
  }

  const layers: ShadowLayer[] = [];
  for (const index of [...byLayer.keys()].sort((a, b) => a - b)) {
    const members = byLayer.get(index) as Map<string, unknown>;
    const where = `style '${style.name}' layer ${index}`;
    const color = rgba(members.get('color'));
    if (!color) {
      notes.push(`${where}: the colour is not sRGB {r,g,b,a} — ${REEXPORT}`);
      continue;
    }
    const lengths = { offsetX: 0, offsetY: 0, blur: 0, spread: 0 };
    let readable = true;
    for (const member of LENGTHS) {
      const raw = members.get(member);
      if (raw === undefined) continue;
      const px = pixels(raw);
      if (px === undefined) {
        notes.push(
          `${where}: ${member} is not a px length (${String(raw)}) — ${REEXPORT}`,
        );
        readable = false;
        continue;
      }
      lengths[member] = px;
    }
    if (!readable) continue;
    layers.push({
      kind: members.get('inset') === true ? 'inner' : 'drop',
      color,
      ...lengths,
    });
  }
  return notes.length > 0 ? { layers: [], notes } : { layers, notes };
}

/** `"8px"` → 8; anything else (rem, a reference, a bare number) → undefined. */
function pixels(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const match = /^(-?\d*\.?\d+)px$/.exec(value.trim());
  return match ? Number(match[1]) : undefined;
}

/** The model's colour, as given: `{r,g,b,a}` numbers (alpha 1 when absent), else undefined. */
function rgba(
  value: unknown,
): { r: number; g: number; b: number; a: number } | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { r, g, b, a } = value as Record<string, unknown>;
  const finite = (n: unknown): n is number =>
    typeof n === 'number' && Number.isFinite(n);
  if (!finite(r) || !finite(g) || !finite(b)) return undefined;
  return { r, g, b, a: finite(a) ? a : 1 };
}
