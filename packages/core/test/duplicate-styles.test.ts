import type {
  FigmaModel,
  FigmaStyle,
  FigmaVariable,
} from '@vertekum/ext-export-figma';
import { expect, test } from 'vitest';
import { apply } from '../src/apply';
import { diff } from '../src/diff';
import { FakeHost } from '../src/fake-host';
import { hostStyles } from '../src/host-styles';
import { plan } from '../src/plan';

/**
 * A host may hold two local styles of one kind under one name (Figma's *Duplicate style* makes
 * one, right after the original). Tessellate works with the copy it stamped — else the first — and
 * says the others are there. It never touches a copy it didn't stamp.
 */
const text = (name: string, size = '16px'): FigmaStyle => ({
  kind: 'text',
  name,
  properties: [{ property: 'font-size', value: size }],
  source: { $type: 'typography', $value: {} },
});

const model = (styles: FigmaStyle[]): FigmaModel =>
  ({
    version: 'draft.07',
    source: {
      compositions: ['acme'],
      generator: '@vertekum/ext-export-figma',
      notices: [],
    },
    collections: [
      {
        name: 'core',
        modes: ['default'],
        variables: [
          {
            name: 'size',
            type: 'FLOAT',
            valuesByMode: { default: 16 },
            scopes: [],
            codeSyntax: {},
          } satisfies FigmaVariable,
        ],
      },
    ],
    styles,
  }) as unknown as FigmaModel;

async function drop(m: FigmaModel, host: FakeHost) {
  const diffed = diff(m, await host.snapshot());
  const planned = plan(m, diffed, undefined);
  return { diffed, planned, report: await apply(planned, host) };
}

const NOTE =
  "2 local text styles named 'heading/md' — tessellate updates the one it stamped; remove the other";

test('a hand-made copy is noted, and the stamped one is what the diff compares', async () => {
  const host = new FakeHost();
  const m = model([text('heading/md'), text('body')]);
  await drop(m, host);
  host.duplicateStyle('text', 'heading/md');

  const { diffed, planned } = await drop(m, host);
  expect(diffed.styles).toContainEqual({
    name: 'heading/md',
    kind: 'text',
    state: 'unchanged',
  });
  expect(planned.ops).toEqual([]);
  expect(planned.notes).toContain(NOTE);
});

test('an update reaches the stamped copy only', async () => {
  const host = new FakeHost();
  await drop(model([text('heading/md')]), host);
  host.duplicateStyle('text', 'heading/md');

  await drop(model([text('heading/md', '20px')]), host);
  expect(host.styles.get('heading/md')?.properties).toEqual([
    { property: 'font-size', value: '20px' },
  ]);
  expect(host.copies.map((c) => c.properties)).toEqual([
    [{ property: 'font-size', value: '16px' }],
  ]);
  // And it settles.
  const again = await drop(model([text('heading/md', '20px')]), host);
  expect(again.planned.ops).toEqual([]);
});

test('a style the model drops is removed once; the copy tessellate never stamped stays', async () => {
  const host = new FakeHost();
  await drop(model([text('heading/md'), text('body')]), host);
  host.duplicateStyle('text', 'heading/md');

  const { diffed, planned } = await drop(model([text('body')]), host);
  expect(
    diffed.styles.filter(
      (s) => s.name === 'heading/md' && s.state === 'remove',
    ),
  ).toHaveLength(1);
  expect(
    planned.ops.filter(
      (o) => o.op === 'removeStyle' && o.name === 'heading/md',
    ),
  ).toHaveLength(1);
  expect(host.styles.has('heading/md')).toBe(false);
  expect(host.copies.map((c) => c.name)).toEqual(['heading/md']);
});

test('with no stamped copy, the first is used and the note says none is tessellate’s', () => {
  const plain = {
    kind: 'text' as const,
    name: 'heading/md',
    properties: [],
  };
  const picked = hostStyles([
    { ...plain, description: 'first' },
    { ...plain, description: 'second' },
  ]);
  expect(picked.styles.map((s) => s.description)).toEqual(['first']);
  expect(picked.notes).toEqual([
    "2 local text styles named 'heading/md' — none carries tessellate's stamp; it updates the first",
  ]);
});

test('a text and an effect style of one name are not duplicates', () => {
  const picked = hostStyles([
    { kind: 'text', name: 'card', properties: [] },
    { kind: 'effect', name: 'card', properties: [] },
  ]);
  expect(picked.styles).toHaveLength(2);
  expect(picked.notes).toEqual([]);
});
