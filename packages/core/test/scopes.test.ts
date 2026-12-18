import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FigmaModel, FigmaVariable } from '@vertekum/ext-export-figma';
import { expect, test } from 'vitest';
import { apply } from '../src/apply';
import { diff } from '../src/diff';
import { FakeHost } from '../src/fake-host';
import { readModel } from '../src/model';
import { plan } from '../src/plan';
import { appliedForm } from '../src/types';

/**
 * Scopes (`draft.08`): which of the design tool's pickers offer a variable. Absent = not set (the
 * tool's default, `ALL_SCOPES`); `[]` = no picker; a list = those. Tessellate writes them as
 * given, reads them back, and stamps them only when set — so a variable without scopes keeps the
 * stamp it always had.
 */
const variable = (name: string, scopes?: string[]): FigmaVariable => ({
  name,
  type: 'COLOR',
  valuesByMode: { default: { r: 1, g: 0, b: 0, a: 1 } },
  ...(scopes !== undefined ? { scopes } : {}),
  codeSyntax: {},
});

const model = (variables: FigmaVariable[]): FigmaModel =>
  ({
    version: 'draft.08',
    source: {
      compositions: ['acme'],
      generator: '@vertekum/ext-export-figma',
      notices: [],
    },
    collections: [{ name: 'theme', modes: ['default'], variables }],
    styles: [],
  }) as unknown as FigmaModel;

async function drop(m: FigmaModel, host: FakeHost) {
  const diffed = diff(m, await host.snapshot());
  const planned = plan(m, diffed, undefined);
  return { diffed, planned, report: await apply(planned, host) };
}

const held = (host: FakeHost, name: string) =>
  host.collections.get('theme')?.variables.find((v) => v.name === name);

test('scopes are written as given; absent leaves the tool’s default; a re-drop is a no-op', async () => {
  const host = new FakeHost();
  const m = model([
    variable('text', ['TEXT_FILL']),
    variable('none', []),
    variable('unset'),
  ]);
  const { planned, report } = await drop(m, host);
  expect(report.failed).toEqual([]);
  const op = (name: string) =>
    planned.ops.find((o) => o.op === 'upsertVariable' && o.name === name);
  expect(op('text')).toMatchObject({ scopes: ['TEXT_FILL'] });
  expect(op('none')).toMatchObject({ scopes: [] });
  const unset = op('unset');
  expect(unset).toBeDefined();
  expect(unset && 'scopes' in unset).toBe(false);

  expect(held(host, 'text')?.scopes).toEqual(['TEXT_FILL']);
  expect(held(host, 'none')?.scopes).toEqual([]);
  expect(held(host, 'unset')?.scopes).toEqual(['ALL_SCOPES']);

  const again = diff(m, await host.snapshot());
  expect(again.counts.add + again.counts.update + again.counts.drift).toBe(0);
  expect(plan(m, again, undefined).ops).toEqual([]);
});

test('a scope change re-applies, and the diff says so', async () => {
  const host = new FakeHost();
  await drop(model([variable('text', ['TEXT_FILL'])]), host);
  const { diffed } = await drop(
    model([variable('text', ['TEXT_FILL', 'SHAPE_FILL'])]),
    host,
  );
  expect(diffed.collections[0]?.variables[0]).toMatchObject({
    state: 'update',
    details: ['scopes change'],
  });
  expect(held(host, 'text')?.scopes).toEqual(['TEXT_FILL', 'SHAPE_FILL']);

  // Removing the rule gives the variable back to every picker.
  await drop(model([variable('text')]), host);
  expect(held(host, 'text')?.scopes).toEqual(['ALL_SCOPES']);
});

test('a scope edited in the host is drift, and an apply restores the model’s', async () => {
  const host = new FakeHost();
  const m = model([variable('text', ['TEXT_FILL'])]);
  await drop(m, host);
  const edited = held(host, 'text');
  if (edited) edited.scopes = ['ALL_SCOPES'];

  const { diffed } = await drop(m, host);
  expect(diffed.collections[0]?.variables[0]?.state).toBe('drift');
  expect(diffed.collections[0]?.variables[0]?.details).toContain(
    'scopes change',
  );
  expect(held(host, 'text')?.scopes).toEqual(['TEXT_FILL']);
});

test('a variable without scopes keeps the stamp it always had', () => {
  const values = { default: 1 };
  const before = appliedForm(values, undefined);
  expect(appliedForm(values, undefined, undefined, false, undefined)).toBe(
    before,
  );
  expect(appliedForm(values, undefined, undefined, false, ['ALL_SCOPES'])).toBe(
    before,
  );
  expect(appliedForm(values, undefined, undefined, false, [])).not.toBe(before);
  // Order never matters.
  expect(appliedForm(values, undefined, undefined, false, ['B', 'A'])).toBe(
    appliedForm(values, undefined, undefined, false, ['A', 'B']),
  );
});

test('a draft.07 model is refused: re-export with 0.19', async () => {
  const read = await readModel('{"version": "draft.07"}');
  expect('issues' in read && read.issues[0]?.message).toBe(
    'model version "draft.07" is older than this plugin reads — re-export with @vertekum/ext-export-figma 0.19 or newer',
  );
});

test('a model with the brand behind one collection applies, scoped, and re-applies as a no-op', async () => {
  const raw = readFileSync(
    join(import.meta.dirname, 'fixtures/brand-behind.model.json'),
    'utf8',
  );
  const read = await readModel(raw);
  if ('issues' in read) throw new Error(JSON.stringify(read.issues));
  const m = read.model;
  const host = new FakeHost();
  const { report } = await drop(m, host);
  expect(report.failed).toEqual([]);
  const theme = host.collections.get('theme');
  expect(theme?.modes).toEqual(['default']);
  expect(theme?.variables.find((v) => v.name === 'surface')?.scopes).toEqual([
    'FRAME_FILL',
    'SHAPE_FILL',
  ]);
  const brand = host.collections.get('brand');
  expect(brand?.modes).toEqual(['brand-a', 'brand-b']);
  expect(brand?.variables.every((v) => v.hiddenFromPublishing)).toBe(true);
  expect(brand?.variables.every((v) => v.scopes?.length === 0)).toBe(true);

  const again = diff(m, await host.snapshot());
  expect(again.counts.add + again.counts.update + again.counts.drift).toBe(0);
  expect(plan(m, again, undefined).ops).toEqual([]);
});
