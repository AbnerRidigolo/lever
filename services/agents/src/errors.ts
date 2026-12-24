/** What may be logged about an unexpected error; see `describeError`. */
export interface ErrorDescription {
  type: string;
  code: string | undefined;
  frames: string[];
}

function codeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  if ('code' in error && typeof error.code === 'string') return error.code;
  return 'cause' in error ? codeOf(error.cause) : undefined;
}

/**
 * Class, code and stack frames of an error, without its message: the message of a failed query
 * carries the parameters, and one of them may be the question of the user (section 7.1).
 */
export function describeError(error: unknown): ErrorDescription {
  const isError = error instanceof Error;
  const stack = isError ? (error.stack ?? '') : '';
  return {
    type: isError ? error.name : typeof error,
    code: codeOf(error),
    frames: stack
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => /^at .+:\d+:\d+\)?$/.test(line)),
  };
}
