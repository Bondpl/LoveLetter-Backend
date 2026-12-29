export type LogSeverity = "info" | "warn" | "error";

/**
 * One structured log line per business event. Cloud Run parses JSON written to stdout
 * and exposes the fields as jsonPayload.* (and `severity` as the log level), so entries
 * can be filtered e.g. by jsonPayload.event or jsonPayload.userId.
 * Never put tokens (JWT, FCM, purchase) or drawing data in `fields`.
 */
export function logEvent(
  severity: LogSeverity,
  event: string,
  fields: Record<string, unknown> = {},
): void {
  console.log(
    // fields first: severity and event always come from the arguments
    JSON.stringify({ ...fields, severity: severity.toUpperCase(), event }),
  );
}
