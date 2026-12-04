/**
 * Structured errors shared by the engine, HTTP layer, and CLI.
 *
 * The HTTP envelope is `{error: {code, message, details: [{path, message}]}}`.
 */

export interface ValidationDetail {
  path: string;
  message: string;
}

export type ErrorCode =
  | 'validation_error'
  | 'not_found'
  | 'task_not_waiting'
  | 'task_not_assignable'
  | 'daemon_locked'
  | 'internal_error'
  | (string & {});

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly details: ValidationDetail[];

  constructor(code: ErrorCode, message: string, details: ValidationDetail[] = []) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.details = details;
  }

  static validation(details: ValidationDetail[], message?: string): AppError {
    const first = details[0];
    const summary = message ?? (first === undefined
      ? 'no validation details available'
      : details.length === 1
        ? `${first.path}: ${first.message}`
        : `${first.path}: ${first.message} (and ${details.length - 1} more error(s))`);
    return new AppError('validation_error', summary, details);
  }

  static notFound(resource: string, id: string): AppError {
    return new AppError('not_found', `${resource} not found: ${id}`);
  }

  static conflict(code: string, message: string): AppError {
    return new AppError(code, message);
  }

  static internal(message: string): AppError {
    return new AppError('internal_error', `internal error: ${message}`);
  }

  toJSON(): { error: { code: string; message: string; details: ValidationDetail[] } } {
    return { error: { code: this.code, message: this.message, details: this.details } };
  }
}

/** A YAML parser failure retains line/column when the parser supplied it. */
export class YamlError extends AppError {
  readonly line: number | null;
  readonly column: number | null;

  constructor(message: string, line: number | null = null, column: number | null = null) {
    super('validation_error', `YAML parse error: ${message}`);
    this.name = 'YamlError';
    this.line = line;
    this.column = column;
  }
}

export function isAppError(value: unknown): value is AppError {
  return value instanceof AppError;
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
