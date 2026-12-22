// Typed errors. Services throw these; the handler wrapper turns them into the API error shape
// { "error": { "code", "message", "fields" } } (SDS 7.1).

export type ErrorCode = "invalid" | "unauthorized" | "forbidden" | "not_found" | "conflict";

/** Per-field messages, for example { email: "Enter a valid email address" }. */
export type FieldErrors = Record<string, string>;

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly fields: FieldErrors;

  constructor(code: ErrorCode, status: number, message: string, fields: FieldErrors = {}) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.status = status;
    this.fields = fields;
  }
}

export class InvalidError extends AppError {
  constructor(message = "The request is not valid", fields: FieldErrors = {}) {
    super("invalid", 400, message, fields);
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = "You need to sign in") {
    super("unauthorized", 401, message);
  }
}

export class ForbiddenError extends AppError {
  constructor(message = "You do not have permission to do this") {
    super("forbidden", 403, message);
  }
}

export class NotFoundError extends AppError {
  constructor(message = "Not found") {
    super("not_found", 404, message);
  }
}

export class ConflictError extends AppError {
  constructor(message = "This conflicts with the current state", fields: FieldErrors = {}) {
    super("conflict", 409, message, fields);
  }
}
