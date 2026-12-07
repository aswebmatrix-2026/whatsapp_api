/** Error with an HTTP status that is safe to show to the client. */
export class AppError extends Error {
  constructor(message, { status = 400, code = "BAD_REQUEST", details } = {}) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const notFound = (what = "Resource") => new AppError(`${what} not found`, { status: 404, code: "NOT_FOUND" });
export const conflict = (message, details) => new AppError(message, { status: 409, code: "CONFLICT", details });
export const badRequest = (message, details) => new AppError(message, { status: 400, code: "VALIDATION_ERROR", details });

/**
 * Converts Mongoose / MongoDB errors into AppErrors with safe messages.
 * Anything unknown is returned unchanged so callers can log it and send a generic 500.
 */
export function normalizeDbError(error) {
  if (error instanceof AppError) return error;
  if (error?.code === 11000) {
    const fields = Object.keys(error.keyPattern || error.keyValue || {});
    return conflict(`A record with this ${fields.join(", ") || "value"} already exists`, { fields });
  }
  if (error?.name === "ValidationError") {
    const details = Object.fromEntries(Object.entries(error.errors).map(([path, e]) => [path, e.message]));
    return badRequest("Validation failed", details);
  }
  if (error?.name === "CastError") {
    return badRequest(`Invalid value for ${error.path}`);
  }
  return error;
}
