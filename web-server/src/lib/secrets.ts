/**
 * Resolve a secret from the environment.
 *
 * In production a missing secret is a startup error: falling back to a value committed in the
 * source means anyone who has read the code can, for example, forge a valid JWT for any user
 * (TA-072). Outside production a clearly-labelled development fallback keeps local setup working.
 */
export function requiredSecret(name: string, devFallback: string): string {
  const value = process.env[name];
  if (value && value.trim() !== "") return value;

  if (process.env.NODE_ENV === "production") {
    throw new Error(
      `${name} must be set in production. Refusing to start with a built-in default secret.`,
    );
  }

  console.warn(
    `[secrets] ${name} is not set; using an insecure development default. Never deploy like this.`,
  );
  return devFallback;
}

/**
 * Redact credential-bearing query parameters (e.g. `?token=` used by SSE/EventSource) from a
 * URL before it is written to access logs (TA-071).
 */
export function redactUrl(url: string | undefined): string {
  if (!url) return "";
  return url.replace(/([?&](?:token|access_token|refresh_token)=)[^&#]*/gi, "$1[REDACTED]");
}

/**
 * Query-string tokens are only accepted on Server-Sent Events requests, because EventSource
 * cannot set an Authorization header. Everywhere else a token in the URL would end up in logs,
 * browser history and Referer headers, so it is ignored (TA-071).
 */
export function isEventStreamRequest(acceptHeader: string | undefined): boolean {
  return typeof acceptHeader === "string" && acceptHeader.includes("text/event-stream");
}
