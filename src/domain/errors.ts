export type CortexErrorCode =
  | 'VALIDATION'
  | 'NOT_FOUND'
  | 'PATH_OUTSIDE_ROOT'
  | 'URL_BLOCKED'
  | 'FETCH_FAILED'
  | 'UNSUPPORTED_TYPE'
  | 'PDF_ENCRYPTED'
  | 'PDF_INVALID'
  | 'PDF_NO_TEXT'
  | 'PARSE_FAILED'
  | 'PROVIDER_ERROR'
  | 'SECRET_STORAGE_UNAVAILABLE'
  | 'CONFLICT'
  | 'ABORTED'
  | 'INTERNAL';

export class CortexError extends Error {
  readonly code: CortexErrorCode;

  constructor(code: CortexErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'CortexError';
    this.code = code;
  }
}

export function isCortexError(value: unknown): value is CortexError {
  return value instanceof CortexError;
}

export function errorMessage(value: unknown): string {
  if (value instanceof Error) return value.message;
  return String(value);
}
