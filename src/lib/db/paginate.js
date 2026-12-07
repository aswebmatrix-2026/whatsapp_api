export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 100;

/** Reads page/limit from URLSearchParams or a plain object and clamps them to safe values. */
export function parsePagination(input = {}, { defaultLimit = DEFAULT_LIMIT, maxLimit = MAX_LIMIT } = {}) {
  const get = (key) => (typeof input.get === "function" ? input.get(key) : input[key]);
  const page = Math.max(1, Number.parseInt(get("page"), 10) || 1);
  const limit = Math.min(maxLimit, Math.max(1, Number.parseInt(get("limit"), 10) || defaultLimit));
  return { page, limit };
}

/** Accepts only whitelisted sort fields, e.g. "-createdAt" or "name". */
export function parseSort(value, allowed, fallback = { createdAt: -1 }) {
  if (!value || typeof value !== "string") return fallback;
  const desc = value.startsWith("-");
  const field = desc ? value.slice(1) : value;
  return allowed.includes(field) ? { [field]: desc ? -1 : 1, _id: -1 } : fallback;
}

/**
 * Runs a paginated query and the matching count in parallel.
 * Uses lean() by default for speed; pass `select` to limit fields.
 */
export async function paginate(Model, filter = {}, { page = 1, limit = DEFAULT_LIMIT, sort = { createdAt: -1 }, select, populate, lean = true } = {}) {
  const safeLimit = Math.min(MAX_LIMIT, Math.max(1, limit));
  const safePage = Math.max(1, page);

  let query = Model.find(filter).sort(sort).skip((safePage - 1) * safeLimit).limit(safeLimit);
  if (select) query = query.select(select);
  if (populate) query = query.populate(populate);
  if (lean) query = query.lean();

  const [items, total] = await Promise.all([query.exec(), Model.countDocuments(filter)]);
  const totalPages = Math.max(1, Math.ceil(total / safeLimit));

  return {
    items,
    pagination: { page: safePage, limit: safeLimit, total, totalPages, hasNext: safePage < totalPages, hasPrev: safePage > 1 },
  };
}

/** Escapes user input before using it inside a RegExp (prevents regex injection / ReDoS). */
export function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
