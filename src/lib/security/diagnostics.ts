/**
 * Dependency-neutral diagnostic boundary for server logs and persisted
 * operational failures. Upstream exceptions can contain prompts, request
 * bodies, credentials, and URLs, so retain only a small allowlisted type.
 */
const DIAGNOSTIC_ERROR_TYPES = new Set([
  'AbortError',
  'Error',
  'FetchError',
  'PostgresError',
  // QStash SDK errors. The names are fixed by the SDK; the daily one means
  // the plan's message quota is spent and every dispatch fails until reset.
  'QstashDailyRatelimitError',
  'QstashError',
  'QstashRatelimitError',
  'TimeoutError',
  'TypeError',
  'ZodError',
]);

const SAFE_DETAIL_PATTERN = /^(?:diagnostic|generation)_error type=(?:AbortError|Error|FetchError|PostgresError|QstashDailyRatelimitError|QstashError|QstashRatelimitError|TimeoutError|TypeError|ZodError|non_error_throw)$/;
const SAFE_GENERATION_DETAIL_PATTERN = /^generation_error type=(?:AbortError|Error|FetchError|PostgresError|QstashDailyRatelimitError|QstashError|QstashRatelimitError|TimeoutError|TypeError|ZodError|non_error_throw)$/;
const DIAGNOSTIC_UNSAFE_CHARACTER = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
const DIAGNOSTIC_UNSAFE_CHARACTERS = /[\p{Cc}\p{Cf}\u2028\u2029]/gu;

function errorType(error: unknown): string {
  if (!(error instanceof Error)) return 'non_error_throw';
  return DIAGNOSTIC_ERROR_TYPES.has(error.name) ? error.name : 'Error';
}

/** Returns an allowlisted error type without retaining provider exception text. */
export function safeDiagnosticErrorDetail(error: unknown): string {
  return `diagnostic_error type=${errorType(error)}`;
}

const PROVIDER_ERROR_CODE = /^[a-z][a-z0-9-]{0,31}\/[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * Like safeDiagnosticErrorDetail, plus a provider error code when the error
 * carries one in the `namespace/kebab-case` shape (Firebase's
 * `auth/unauthorized-continue-uri`, for example). Codes are fixed enum values
 * from the SDK, not user data, so they are safe to log; anything else in that
 * field (messages, emails, URLs) fails the pattern and is dropped.
 */
export function safeDiagnosticErrorDetailWithCode(error: unknown): string {
  const base = safeDiagnosticErrorDetail(error);
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? (error as { code: unknown }).code
      : undefined;
  return typeof code === 'string' && PROVIDER_ERROR_CODE.test(code) ? `${base} code=${code}` : base;
}

/** Backwards-compatible generation-specific form for persisted job diagnostics. */
export function safeGenerationErrorDetail(error: unknown): string {
  return `generation_error type=${errorType(error)}`;
}

/**
 * Redacts legacy generation_jobs.error_message values before an admin route
 * projects them. Current writers persist the allowlisted form above, but old
 * rows may still contain provider response text, prompts, URLs, or stacks.
 */
export function safePersistedGenerationErrorDetail(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return typeof value === 'string' && SAFE_GENERATION_DETAIL_PATTERN.test(value)
    ? value
    : 'generation_failed';
}

/**
 * Reduces an HTTP(S) URL to a log-safe origin. Credentials, paths, queries,
 * fragments, control characters, and malformed values are never retained.
 */
export function safeDiagnosticUrl(value: unknown): string {
  if (typeof value !== 'string' || DIAGNOSTIC_UNSAFE_CHARACTER.test(value)) return 'invalid-url';
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : 'invalid-url';
  } catch {
    return 'invalid-url';
  }
}

/**
 * Formats a single perf field without allowing error text, raw URLs, or a
 * newline/control sequence to create a forged log field or line.
 */
export function safePerfDiagnosticValue(key: string, value: unknown): string {
  if (key === 'error') {
    return typeof value === 'string' && SAFE_DETAIL_PATTERN.test(value)
      ? value
      : safeDiagnosticErrorDetail(value);
  }
  if (/url/i.test(key)) return safeDiagnosticUrl(value);
  return String(value).replace(DIAGNOSTIC_UNSAFE_CHARACTERS, ' ').trim().slice(0, 160);
}

/** Normalizes field names so dynamic inputs cannot add whitespace or delimiters. */
export function safePerfDiagnosticKey(key: string): string {
  return key.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 64) || 'field';
}
