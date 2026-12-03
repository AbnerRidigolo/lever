export const STATS_INPUT_ERROR_CODES = [
  'insufficient_data',
  'zero_variance',
  'zero_control_mean',
  'invalid_input',
] as const;
export type StatsInputErrorCode = (typeof STATS_INPUT_ERROR_CODES)[number];

/** Thrown for input the statistics cannot handle, instead of returning NaN or Infinity. */
export class StatsInputError extends Error {
  readonly code: StatsInputErrorCode;

  constructor(code: StatsInputErrorCode, message: string) {
    super(message);
    this.name = 'StatsInputError';
    this.code = code;
  }
}
