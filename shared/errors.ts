export type ErrorCode =
  | 'invalid_request'
  | 'missing_capability'
  | 'unsupported_value'
  | 'not_found'
  | 'unauthorized'
  | 'conflict'
  | 'confirmation_required'
  | 'connection_busy'
  | 'connection_failed'
  | 'provider_auth'
  | 'provider_error'
  | 'provider_timeout'
  | 'provider_response_too_large'
  | 'invalid_provider_response'
  | 'rate_limited'
  | 'payment_required'
  | 'ambiguous_submission'
  | 'interrupted'
  | 'poll_failed'
  | 'payload_too_large'
  | 'unsupported_media_type'
  | 'internal_error';

export class ApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly details?: unknown;
  readonly retryable: boolean;

  constructor(
    status: number,
    code: ErrorCode,
    message: string,
    details?: unknown,
    retryable = false,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
    this.retryable = retryable;
  }
}

const ERROR_STATUS: Record<ErrorCode, number> = {
  invalid_request: 400,
  missing_capability: 400,
  unsupported_value: 400,
  not_found: 404,
  unauthorized: 401,
  conflict: 409,
  confirmation_required: 409,
  connection_busy: 409,
  connection_failed: 502,
  provider_auth: 502,
  provider_error: 502,
  provider_timeout: 504,
  provider_response_too_large: 502,
  invalid_provider_response: 502,
  rate_limited: 429,
  payment_required: 402,
  ambiguous_submission: 504,
  interrupted: 503,
  poll_failed: 502,
  payload_too_large: 413,
  unsupported_media_type: 415,
  internal_error: 500,
};

export function errorStatus(code: ErrorCode): number {
  return ERROR_STATUS[code];
}
