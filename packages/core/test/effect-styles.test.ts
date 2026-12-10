import type {
  FigmaModel,
  FigmaStyle,
  FigmaVariable,
} from '@vertekum/ext-export-figma';
import { expect, test } from 'vitest';
import { apply } from '../src/apply';
import { diff } from '../src/diff';
import { effectForm } from '../src/effect-form';
import { FakeHost } from '../src/fake-host';
import type { ShadowLayer } from '../src/index';
import { plan } from '../src/plan';

/**
 * Effect styles: the model gives each shadow layer ready to apply (`<n>/color` sRGB `{r,g,b,a}`,
 * px lengths, `<n>/inset` when inner). Tessellate writes them as given, binds what names a
 * variable, and retires what the model no longer holds — as it does text styles.
 */
const ink = { r: 0.1503, g: 0.1503, b: 0.1503, a: 0.25 };

const layer = (
  index: number,
  overrides: Record<string, unknown> = {},
): FigmaStyle['properties'] =>
  Object.entries({
    color: ink,
    offsetX: '0px',
    offsetY: '8px',
    blur: '12px',
    spread: '0px',
    ...overrides,
  }).map(([member, value]) => ({ property: `${index}/${member}`, value }));

const effect = (
  name: string,
  properties: FigmaStyle['properties'],
  extra: Partial<FigmaStyle> = {},
): FigmaStyle => ({
  kind: 'effect',
  name,
  properties,
  source: { $type: 'shadow', $value: [] },
  ...extra,
});

const variable = (
  name: string,
  type: FigmaVariable['type'],
  valuesByMode: Record<string, unknown>,
): FigmaVariable => ({
  name,
  type,
  valuesByMode,
  scopes: [],
  codeSyntax: {},
});

const model = (
  styles: FigmaStyle[],
  compositions: string[] = ['acme'],
): FigmaModel =>
  ({
    version: 'draft.07',
    source: {
      compositions,
      generator: '@vertekum/ext-export-figma',
      notices: [],
    },
    collections: [
      {
        name: 'color-scheme',
        modes: ['light', 'dark'],
        variables: [
          variable('shadow/ink', 'COLOR', {
            light: ink,
            dark: { r: 0, g: 0, b: 0, a: 0.6 },
          }),
          variable('label', 'STRING', { light: 'a', dark: 'b' }),
        ],
      },
      {
        name: 'space',
        modes: ['default'],
        variables: [variable('space/sm', 'FLOAT', { default: 8 })],
      },
    ],
    styles,
  }) as unknown as FigmaModel;

async function drop(m: FigmaModel, host: FakeHost, capacity?: number) {
  const diffed = diff(m, await host.snapshot(), capacity);
  const planned = plan(m, diffed, capacity);
  return { diffed, planned, report: await apply(planned, host) };
}

const layersOf = (host: FakeHost, name: string) =>
  host.effects.get(name)?.properties.map((p) => p.value as ShadowLayer);

test('a shadow becomes its layers, in index order, written as given', () => {
  const form = effectForm(
    effect('elevation/overlay', [
      ...layer(1, { offsetY: '0px', blur: '1px', color: { ...ink, a: 0.31 } }),
      ...layer(0),
    ]),
  );
  expect(form.notes).toEqual([]);
  expect(form.layers).toEqual([
    { kind: 'drop', color: ink, offsetX: 0, offsetY: 8, blur: 12, spread: 0 },
    {
      kind: 'drop',
      color: { ...ink, a: 0.31 },
      offsetX: 0,
      offsetY: 0,
      blur: 1,
      spread: 0,
    },
  ]);
});

test('a colour is never converted or clamped: what the model gives is what lands', () => {
  const wide = { r: 1.04, g: -0.02, b: 0.5, a: 1 };
  expect(
    effectForm(effect('e', layer(0, { color: wide }))).layers[0]?.color,
  ).toEqual(wide);
});

test('a one-layer shadow and an inset layer', () => {
  const form = effectForm(effect('e', layer(0, { inset: true })));
  expect(form.layers).toHaveLength(1);
  expect(form.layers[0]?.kind).toBe('inner');
});

test('an effect style from an older model is left unwritten, with notes saying to re-export', () => {
  const oklch = { colorSpace: 'oklch', components: [0.27, 0, 0], alpha: 0.25 };
  const notes = (properties: FigmaStyle['properties']) =>
    effectForm(effect('e', properties)).notes;
  expect(notes(layer(0, { color: oklch }))).toEqual([
    "style 'e' layer 0: the colour is not sRGB {r,g,b,a} — re-export with @vertekum/ext-export-figma 0.18.1 or later",
  ]);
  expect(notes(layer(0, { blur: '0.5rem' }))).toEqual([
    "style 'e' layer 0: blur is not a px length (0.5rem) — re-export with @vertekum/ext-export-figma 0.18.1 or later",
  ]);
  // A one-layer shadow's members were named bare.
  expect(notes([{ property: 'color', value: ink }])[0]).toMatch(
    /'color' is not a shadow layer member/,
  );
  expect(effectForm(effect('e', layer(0, { color: oklch }))).layers).toEqual(
    [],
  );
});

test('effect styles plan, apply, and re-diff as a no-op', async () => {
  const m = model([effect('elevation/raised', [...layer(0), ...layer(1)])]);
  const host = new FakeHost();
  const { diffed, planned, report } = await drop(m, host);
  expect(diffed.styles).toEqual([
    { name: 'elevation/raised', kind: 'effect', state: 'add' },
  ]);
  expect(
    planned.ops.map((o) => o.op).filter((o) => o.includes('Style')),
  ).toEqual(['upsertEffectStyle']);
  expect(planned.notes.some((n) => n.includes('not applied'))).toBe(false);
  expect(report.failed).toEqual([]);
  expect(layersOf(host, 'elevation/raised')).toHaveLength(2);

  const again = diff(m, await host.snapshot());
  expect(again.counts.add + again.counts.update).toBe(0);
  expect(plan(m, again, undefined).ops).toEqual([]);
});

test('a member naming a variable binds to it, and a change of binding re-applies', async () => {
  const bound = (variableName: string) =>
    model([
      effect('elevation/raised', [
        ...layer(0).map((p) =>
          p.property === '0/color'
            ? {
                ...p,
                variable: variableName,
                collection: 'color-scheme',
              }
            : p.property === '0/offsetY'
              ? { ...p, variable: 'space/sm', collection: 'space' }
              : p,
        ),
      ]),
    ]);
  const host = new FakeHost();
  const { planned } = await drop(bound('shadow/ink'), host);
  const op = planned.ops.find((o) => o.op === 'upsertEffectStyle');
  expect(op && 'bindings' in op ? op.bindings : []).toEqual([
    { property: '0/color', collection: 'color-scheme', variable: 'shadow/ink' },
    { property: '0/offsetY', collection: 'space', variable: 'space/sm' },
  ]);
  expect(host.effects.get('elevation/raised')?.bindings).toHaveLength(2);
  // Re-dropping the same model does nothing.
  expect(
    plan(
      bound('shadow/ink'),
      diff(bound('shadow/ink'), await host.snapshot()),
      undefined,
    ).ops,
  ).toEqual([]);

  // A colour naming a STRING variable is applied plain, and the note says why.
  const wrong = bound('label');
  const { planned: second } = await drop(wrong, host);
  expect(second.notes).toContain(
    "style 'elevation/raised': 0/color not bound to 'label' — it needs a COLOR variable, not STRING",
  );
  expect(host.effects.get('elevation/raised')?.bindings).toEqual([
    { property: '0/offsetY', collection: 'space', variable: 'space/sm' },
  ]);
});

test('a binding into a collection split for this seat is refused, with a note', async () => {
  const m = model([
    effect(
      'elevation/raised',
      layer(0).map((p) =>
        p.property === '0/color'
          ? { ...p, variable: 'shadow/ink', collection: 'color-scheme' }
          : p,
      ),
    ),
  ]);
  const { planned } = await drop(m, new FakeHost({ modeCapacity: 1 }), 1);
  expect(planned.notes).toContain(
    "style 'elevation/raised': not bound to 'color-scheme' variables — the collection is split for this seat",
  );
});

test('an effect style the model no longer holds is removed', async () => {
  const host = new FakeHost();
  await drop(
    model([
      effect('elevation/raised', layer(0)),
      effect('elevation/overlay', layer(0)),
    ]),
    host,
  );
  host.useStyle('elevation/overlay', 'card', 'effect');
  const { diffed, planned, report } = await drop(
    model([effect('elevation/raised', layer(0))]),
    host,
  );
  expect(diffed.styles).toContainEqual({
    name: 'elevation/overlay',
    kind: 'effect',
    state: 'remove',
  });
  expect(planned.ops).toContainEqual({
    op: 'removeStyle',
    kind: 'effect',
    name: 'elevation/overlay',
  });
  expect(report.removed).toContain('style elevation/overlay');
  expect(host.effects.has('elevation/overlay')).toBe(false);
  expect(host.layerStyle('card')).toBeUndefined();
});

test('per composition → shared: usages move onto the one replacement, then the old goes', async () => {
  const host = new FakeHost();
  const compositions = ['acme', 'globex'];
  await drop(
    model(
      [
        effect('acme/elevation/raised', layer(0)),
        effect('globex/elevation/raised', layer(0, { offsetY: '4px' })),
      ],
      compositions,
    ),
    host,
  );
  host.useStyle('acme/elevation/raised', 'card', 'effect');
  const { planned, report } = await drop(
    model([effect('elevation/raised', layer(0))], compositions),
    host,
  );
  const ops = planned.ops.map((o) => o.op);
  expect(ops.indexOf('migrateStyleUsages')).toBeGreaterThan(
    ops.indexOf('upsertEffectStyle'),
  );
  expect(ops.indexOf('removeStyle')).toBeGreaterThan(
    ops.lastIndexOf('migrateStyleUsages'),
  );
  expect(report.migrated).toContainEqual({
    from: 'acme/elevation/raised',
    to: 'elevation/raised',
    layers: 1,
  });
  expect(host.layerStyle('card')).toBe('elevation/raised');
  expect([...host.effects.keys()]).toEqual(['elevation/raised']);
});

test('a text and an effect style may share a name: each kind is its own', async () => {
  const host = new FakeHost();
  const text: FigmaStyle = {
    kind: 'text',
    name: 'card',
    properties: [{ property: 'font-size', value: '16px' }],
    source: { $type: 'typography', $value: {} },
  };
  await drop(model([text, effect('card', layer(0))]), host);
  expect(host.styles.get('card')?.kind).toBe('text');
  expect(host.effects.get('card')?.kind).toBe('effect');
  host.useStyle('card', 'title', 'text');

  // Dropping the shadow removes the effect style only.
  const { planned } = await drop(model([text]), host);
  expect(planned.ops).toEqual([
    { op: 'removeStyle', kind: 'effect', name: 'card' },
  ]);
  expect(host.styles.has('card')).toBe(true);
  expect(host.effects.has('card')).toBe(false);
  expect(host.layerStyle('title')).toBe('card');
  expect(await host.styleUses([{ kind: 'text', name: 'card' }])).toEqual({
    card: 1,
  });
});

test('a deprecated effect style is written, described, and reported', async () => {
  const host = new FakeHost();
  const { report } = await drop(
    model([effect('elevation/raised', layer(0), { deprecated: 'Use flat' })]),
    host,
  );
  expect(report.deprecated).toContain('style elevation/raised');
  expect(host.effects.get('elevation/raised')?.description).toMatch(/Use flat/);
});
