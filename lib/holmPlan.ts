// Floor plans for the Space Planner: rooms are polygons in metres (x across, z down the page).
export type Pt = [number, number];
export type PlanRead = {
  rooms: { name: string; points: Pt[] }[];
  blocks: { name: string; points: Pt[] }[];
  scale: { a: Pt; b: Pt; meters: number } | null;
};

export const PLAN_READ_ERROR_CODES = [
  'AI_UNAUTHENTICATED',
  'AI_NOT_VERIFIED',
  'AI_INVALID_IMAGE',
  'AI_UNCONFIGURED',
  'AI_DAILY_LIMIT',
  'AI_BUSY',
  'AI_UNREADABLE_PLAN',
  'AI_FAILED',
] as const;
export type PlanReadErrorCode = (typeof PLAN_READ_ERROR_CODES)[number];
export type PlanReadErrorData = { code: PlanReadErrorCode; message: string };

/** Extracts typed ConvexError data from a plan-reading failure across client and test transports. */
export function parsePlanReadError(error: unknown): PlanReadErrorData | null {
  let data = (error as { data?: unknown })?.data;
  if (data === undefined && typeof (error as { message?: unknown })?.message === 'string') {
    const raw = (error as { message: string }).message;
    const jsonStart = raw.indexOf('{');
    const jsonEnd = raw.lastIndexOf('}');
    data = jsonStart >= 0 && jsonEnd > jsonStart ? raw.slice(jsonStart, jsonEnd + 1) : raw;
  }
  for (let i = 0; i < 3 && typeof data === 'string'; i++) {
    try {
      data = JSON.parse(data);
    } catch {
      return null;
    }
  }
  const parsed = data as Partial<PlanReadErrorData> | undefined;
  if (
    parsed &&
    typeof parsed.code === 'string' &&
    (PLAN_READ_ERROR_CODES as readonly string[]).includes(parsed.code) &&
    typeof parsed.message === 'string' &&
    parsed.message.trim()
  ) {
    return { code: parsed.code as PlanReadErrorCode, message: parsed.message };
  }
  return null;
}

/** Client-side classification for FloorPlanEditor readWalls failures. */
export function classifyPlanReadFailure(error: unknown, fallbackMessage: string) {
  const parsed = parsePlanReadError(error);
  const message = parsed?.message ?? fallbackMessage;
  return {
    code: parsed?.code ?? null,
    message,
    dailyLimited: parsed?.code === 'AI_DAILY_LIMIT',
    toast:
      parsed?.code === 'AI_DAILY_LIMIT' ||
      parsed?.code === 'AI_BUSY' ||
      parsed?.code === 'AI_NOT_VERIFIED' ||
      parsed?.code === 'AI_FAILED',
  };
}

const clamp01 = (n: number) => Math.max(0, Math.min(1, n));
const isNum = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
// A shape with any point that is not two finite numbers is dropped whole, never repaired to the corner.
const pts = (p: unknown): Pt[] => {
  if (!Array.isArray(p) || p.length > 64) return [];
  if (!p.every((q) => Array.isArray(q) && isNum(q[0]) && isNum(q[1]))) return [];
  return p.map((q) => [clamp01(q[0]), clamp01(q[1])] as Pt);
};

/** Keeps only well-formed shapes from an AI reading: 3 to 64 points each, coordinates within the image. */
export function cleanPlanRead(raw: unknown): PlanRead {
  const r = (raw ?? {}) as { rooms?: unknown[]; blocks?: unknown[]; scale?: { a?: unknown; b?: unknown; meters?: unknown } | null };
  const shapes = (list: unknown[] | undefined, fallback: string) =>
    (Array.isArray(list) ? list : [])
      .slice(0, 12)
      .map((x, i) => {
        const o = (x ?? {}) as { name?: unknown; points?: unknown };
        return { name: String(o.name || `${fallback} ${i + 1}`).slice(0, 40), points: pts(o.points) };
      })
      .filter((x) => validRoomPolygon(x.points) && Math.abs(area(x.points)) > 1e-4);
  const s = r.scale;
  const sa = pts([s?.a])[0], sb = pts([s?.b])[0], m = Number(s?.meters);
  return {
    rooms: shapes(r.rooms, 'Room'),
    blocks: shapes(r.blocks, 'Block'),
    scale: sa && sb && m > 0 && m < 500 && (sa[0] !== sb[0] || sa[1] !== sb[1]) ? { a: sa, b: sb, meters: m } : null,
  };
}

/** Signed area (shoelace); positive when the points run clockwise on screen (y down). */
export function area(p: Pt[]) {
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const [x1, y1] = p[i], [x2, y2] = p[(i + 1) % p.length];
    s += x1 * y2 - x2 * y1;
  }
  return s / 2;
}

export function inside(p: Pt, poly: Pt[]) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

export const centroid = (p: Pt[]): Pt => {
  const a = area(p);
  if (Math.abs(a) < 1e-9) return [p.reduce((s, q) => s + q[0], 0) / p.length, p.reduce((s, q) => s + q[1], 0) / p.length];
  let cx = 0, cy = 0;
  for (let i = 0; i < p.length; i++) {
    const [x1, y1] = p[i], [x2, y2] = p[(i + 1) % p.length];
    const f = x1 * y2 - x2 * y1;
    cx += (x1 + x2) * f;
    cy += (y1 + y2) * f;
  }
  return [cx / (6 * a), cy / (6 * a)];
};

export const bounds = (polys: Pt[][]) => {
  const all = polys.flat();
  const xs = all.map((p) => p[0]), ys = all.map((p) => p[1]);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...ys), maxZ: Math.max(...ys) };
};

/** Sets one wall to a new length by moving its end point along the wall's own direction. */
export function setWallLength(poly: Pt[], i: number, length: number): Pt[] {
  const a = poly[i], b = poly[(i + 1) % poly.length];
  const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (!Number.isFinite(d) || !Number.isFinite(length) || !(d > 0) || !(length > 0)) return poly;
  const k = length / d;
  const out = poly.slice();
  out[(i + 1) % poly.length] = [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
  return out;
}

/** A room must be finite, nondegenerate and simple; touching/crossing nonadjacent walls is invalid. */
export function validRoomPolygon(raw: unknown): raw is Pt[] {
  if (!Array.isArray(raw) || raw.length < 3 || raw.length > 64
    || !raw.every(p => Array.isArray(p) && p.length === 2 && p.every(isNum))) return false;
  const points = raw as Pt[];
  const measured = area(points), epsilon = 1e-8;
  if (!Number.isFinite(measured) || Math.abs(measured) <= epsilon) return false;
  const cross = (a: Pt, b: Pt, c: Pt) => (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
  const on = (a: Pt, b: Pt, p: Pt) => Math.abs(cross(a,b,p)) <= epsilon
    && p[0] >= Math.min(a[0],b[0])-epsilon && p[0] <= Math.max(a[0],b[0])+epsilon
    && p[1] >= Math.min(a[1],b[1])-epsilon && p[1] <= Math.max(a[1],b[1])+epsilon;
  for (let i=0; i<points.length; i++) {
    const a=points[i], b=points[(i+1)%points.length];
    if (Math.hypot(b[0]-a[0],b[1]-a[1]) <= epsilon) return false;
    for (let j=i+1; j<points.length; j++) {
      if (j===i+1 || (i===0 && j===points.length-1)) continue;
      const c=points[j], d=points[(j+1)%points.length];
      const abC=cross(a,b,c), abD=cross(a,b,d), cdA=cross(c,d,a), cdB=cross(c,d,b);
      if (on(a,b,c)||on(a,b,d)||on(c,d,a)||on(c,d,b)
        || (((abC>epsilon&&abD < -epsilon)||(abC < -epsilon&&abD>epsilon))
          && ((cdA>epsilon&&cdB < -epsilon)||(cdA < -epsilon&&cdB>epsilon)))) return false;
    }
  }
  return true;
}
