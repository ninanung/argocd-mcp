/** An error whose message is written for whoever called the tool. */
export class ToolError extends Error {}

export class ConnectionError extends ToolError {
  /** The request cannot have reached the server. */
  readonly beforeSending: boolean;

  constructor(message: string, beforeSending = false) {
    super(message);
    this.beforeSending = beforeSending;
  }
}

export class RequestTimeoutError extends ConnectionError {}

export class AuthError extends ToolError {}

export class ApiError extends ToolError {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
