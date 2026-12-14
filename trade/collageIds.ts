/** JSON with object keys sorted, so equal content always gives the same text. */
export const serialize = (value: unknown) => JSON.stringify(value, (_, v) =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map((key) => [key, v[key]]))
    : v
);

/** A short FNV-1a hash of some content. */
export function hashOf(value: unknown) {
  let hash = 2166136261;
  const text = serialize(value);
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(36);
}

type Collage = { id?: unknown; updatedAt?: unknown; [field: string]: unknown };

/**
 * Old collages have no id. Each gets one from its content, so the same collage gets the same id
 * on every device and in the account, and is never saved twice.
 */
export function withCollageIds<T>(value: T): T {
  if (!Array.isArray(value)) return value;
  const used = new Map<string, number>();
  return value.map((item: Collage) => {
    if (typeof item?.id === 'string') return item;
    const { updatedAt: _u, ...content } = item || {};
    const key = hashOf(content);
    const count = (used.get(key) ?? 0) + 1;
    used.set(key, count);
    return { ...item, id: 'legacy-' + key + '-' + count };
  }) as T;
}
