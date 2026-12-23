/**
 * Token-level diff between the current repo state and a fresh export.
 * Works on parsed DTCG documents: flattens groups to dot paths, compares
 * $value/$type/$description per token.
 */

export interface FlatToken {
  path: string;
  token: Record<string, unknown>;
}

/** One leaf that differs inside a changed token, e.g. `$value.hex`. */
export interface FieldChange {
  /** Dot path inside the token, starting at a `$` property. */
  field: string;
  /** Absent when the field only exists in the new token. */
  before?: unknown;
  /** Absent when the field was dropped from the token. */
  after?: unknown;
}

export interface TokenChange {
  path: string;
  fields: FieldChange[];
}

export interface FileDiff {
  path: string;
  status: "new" | "deleted" | "modified" | "unchanged" | "replaced";
  added: string[];
  removed: string[];
  changed: string[];
  /** What changed in each token listed in `changed`, in the same order. */
  changes: TokenChange[];
  /**
   * `$value` of each token in `added` (from the export) and `removed` (from
   * the repo), keyed by token path. A path is never in both lists.
   */
  values: Record<string, unknown>;
}

function valuesOf(tokens: FlatToken[]): Record<string, unknown> {
  return Object.fromEntries(tokens.map((t) => [t.path, t.token.$value]));
}

function isToken(node: unknown): node is Record<string, unknown> {
  return typeof node === "object" && node !== null && "$value" in node;
}

export function flattenTokens(doc: Record<string, unknown>, prefix: string[] = []): FlatToken[] {
  const result: FlatToken[] = [];
  for (const [key, value] of Object.entries(doc)) {
    if (key.startsWith("$")) continue;
    if (isToken(value)) {
      result.push({ path: [...prefix, key].join("."), token: value });
    } else if (typeof value === "object" && value !== null) {
      result.push(...flattenTokens(value as Record<string, unknown>, [...prefix, key]));
    }
  }
  return result;
}

function stable(value: unknown): string {
  return JSON.stringify(value, (_key, v) => {
    if (typeof v === "object" && v !== null && !Array.isArray(v)) {
      return Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)));
    }
    return v;
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Leaf-level differences between two values. Objects are compared per key and
 * arrays of objects (shadow layers, gradient stops) per index; arrays of
 * primitives such as color components are compared whole, so a color change
 * reads as one line rather than one per channel.
 */
export function diffFields(before: unknown, after: unknown, field: string): FieldChange[] {
  if (stable(before) === stable(after)) return [];
  if (isPlainObject(before) && isPlainObject(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    return keys.flatMap((key) => diffFields(before[key], after[key], `${field}.${key}`));
  }
  const objectItems = (value: unknown[]) => value.some((item) => typeof item === "object" && item !== null);
  if (Array.isArray(before) && Array.isArray(after) && (objectItems(before) || objectItems(after))) {
    const length = Math.max(before.length, after.length);
    return Array.from({ length }, (_, index) =>
      diffFields(before[index], after[index], `${field}.${index}`)
    ).flat();
  }
  const change: FieldChange = { field };
  if (before !== undefined) change.before = before;
  if (after !== undefined) change.after = after;
  return [change];
}

/** Fields up to this length (before and after each) are shown inline in the diff. */
export const INLINE_CHANGE_LIMIT = 32;

/** Display form of a changed field value: compact JSON, or indented when `pretty`. */
export function formatFieldValue(value: unknown, pretty = false): string {
  if (value === undefined) return "(none)";
  return JSON.stringify(value, null, pretty ? 2 : undefined);
}

/** Whether a value is short enough to read on one line. */
export function isInlineValue(value: unknown): boolean {
  const text = formatFieldValue(value);
  return text.length <= INLINE_CHANGE_LIMIT && !text.includes("\n");
}

/** Whether a field change is short enough to read on one line. */
export function isInlineChange(change: FieldChange): boolean {
  return isInlineValue(change.before) && isInlineValue(change.after);
}

/** Field changes of a single token, with the top-level `$` keys as roots. */
function diffToken(before: Record<string, unknown>, after: Record<string, unknown>): FieldChange[] {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  return keys.flatMap((key) => diffFields(before[key], after[key], key));
}

export function diffTokenFile(
  path: string,
  oldContent: string | null,
  newContent: Record<string, unknown>
): FileDiff {
  const allNew = (status: "new" | "replaced"): FileDiff => {
    const tokens = flattenTokens(newContent);
    return {
      path,
      status,
      added: tokens.map((t) => t.path),
      removed: [],
      changed: [],
      changes: [],
      values: valuesOf(tokens)
    };
  };

  if (oldContent === null) return allNew("new");

  let oldDoc: Record<string, unknown>;
  try {
    oldDoc = JSON.parse(oldContent) as Record<string, unknown>;
  } catch {
    return allNew("replaced");
  }

  const oldTokens = new Map(flattenTokens(oldDoc).map((t) => [t.path, t.token]));
  const newTokens = new Map(flattenTokens(newContent).map((t) => [t.path, t.token]));

  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];
  const changes: TokenChange[] = [];
  const values: Record<string, unknown> = {};

  for (const [tokenPath, token] of newTokens) {
    const old = oldTokens.get(tokenPath);
    if (!old) {
      added.push(tokenPath);
      values[tokenPath] = token.$value;
    } else if (stable(old) !== stable(token)) {
      changed.push(tokenPath);
      changes.push({ path: tokenPath, fields: diffToken(old, token) });
    }
  }
  for (const [tokenPath, token] of oldTokens) {
    if (newTokens.has(tokenPath)) continue;
    removed.push(tokenPath);
    values[tokenPath] = token.$value;
  }

  // resolver.json has no tokens, and groups carry $description/$extensions of
  // their own: changes there only show up when comparing the whole document.
  const tokensChanged = added.length + removed.length + changed.length > 0;
  const status = tokensChanged || stable(oldDoc) !== stable(newContent) ? "modified" : "unchanged";
  return { path, status, added, removed, changed, changes, values };
}
