import type { SnapshotStyle } from './types';

/**
 * A host's styles, one per kind and name. A host may hold several local styles of one kind under
 * one name (Figma's *Duplicate style* puts a copy right after the original); tessellate works with
 * the copy it stamped — else the first — and says the others are there. It never touches a copy
 * it didn't stamp, so the choice here is the one every adapter makes too (see `pickStyle`).
 */
export function hostStyles(styles: SnapshotStyle[]): {
  styles: SnapshotStyle[];
  notes: string[];
} {
  const groups = new Map<string, SnapshotStyle[]>();
  for (const style of styles) {
    const key = `${style.kind}\u0000${style.name}`;
    const group = groups.get(key);
    if (group) group.push(style);
    else groups.set(key, [style]);
  }
  const picked: SnapshotStyle[] = [];
  const notes: string[] = [];
  for (const group of groups.values()) {
    const chosen = pickStyle(group, (s) => s.stamp !== undefined);
    if (chosen) picked.push(chosen);
    if (group.length < 2 || !chosen) continue;
    const { kind, name } = chosen;
    const others = group.length - 1;
    notes.push(
      chosen.stamp !== undefined
        ? `${group.length} local ${kind} styles named '${name}' — tessellate updates the one it stamped; remove the other${others > 1 ? 's' : ''}`
        : `${group.length} local ${kind} styles named '${name}' — none carries tessellate's stamp; it updates the first`,
    );
  }
  return { styles: picked, notes };
}

/** Among same-named styles of one kind: the first one tessellate stamped, else the first. */
export function pickStyle<T>(
  styles: readonly T[],
  stamped: (style: T) => boolean,
): T | undefined {
  return styles.find(stamped) ?? styles[0];
}
