export interface ErrorBody {
  error: { code: string; message: string; details?: Record<string, unknown> };
}

/** An error that maps directly to an HTTP response. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  toBody(): ErrorBody {
    return { error: { code: this.code, message: this.message, ...(this.details ? { details: this.details } : {}) } };
  }
}

export const badRequest = (message: string, details?: Record<string, unknown>) =>
  new ApiError(400, 'invalid_request', message, details);
export const notFound = (what: string) => new ApiError(404, 'not_found', `${what} not found`);
export const insufficientFunds = (available: number, requested: number) =>
  new ApiError(422, 'insufficient_funds', 'Available balance is too low for this operation', { available, requested });
