/**
 * Only what is safe to log about an error: its name and, when a driver gave one, its code.
 * Never the message: the message of a Drizzle error carries the query parameters, which can
 * hold the customer name and address.
 */
export function safeErrorInfo(error: unknown): { errorName: string; code?: string } {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current instanceof Error; depth++) {
    const code: unknown = (current as { code?: unknown }).code;
    if (typeof code === 'string') return { errorName: current.name, code };
    current = current.cause;
  }
  return { errorName: error instanceof Error ? error.name : 'unknown' };
}
