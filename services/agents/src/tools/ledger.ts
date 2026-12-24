import type { CitationSource } from '@lever/schemas';

/**
 * How a stored number may be written in a text (plan D8):
 * - `count`: users, always exact;
 * - `proportion`: a rate, `0.112` or `11.2%`;
 * - `relative`: a relative effect, `0.12` or `12%`;
 * - `points`: an absolute effect between rates, `0.012` or `1.2 p.p.`, never `%`;
 * - `amount`: a value in the unit of the metric, without `%`;
 * - `p_value`: a p-value, always bare.
 */
export type ValueUnit = 'count' | 'proportion' | 'relative' | 'points' | 'amount' | 'p_value';

export interface ReadValue {
  source: CitationSource;
  id: string;
  field: string;
  value: number;
  unit: ValueUnit;
}

const keyOf = (source: CitationSource, id: string, field: string) => `${source}:${id}:${field}`;

/** What the tools read in one run: the only numbers a text may cite (AC-2.1). */
export class ReadLedger {
  private readonly values = new Map<string, ReadValue>();
  private readonly records = new Set<string>();
  private readonly identifierSet = new Set<string>();
  private readonly dateSet = new Set<string>();

  /** Registers a record and its citable fields; null and non-finite values are skipped. */
  recordValues(
    source: CitationSource,
    id: string,
    fields: Readonly<Record<string, { value: number | null; unit: ValueUnit }>>,
  ): void {
    this.records.add(`${source}:${id}`);
    for (const [field, { value, unit }] of Object.entries(fields)) {
      if (value === null || !Number.isFinite(value)) continue;
      this.values.set(keyOf(source, id, field), { source, id, field, value, unit });
    }
  }

  /** Keys, names and versions: digits inside them are not numbers of the text. */
  recordIdentifiers(...identifiers: readonly (string | null | undefined)[]): void {
    for (const identifier of identifiers) {
      if (identifier !== null && identifier !== undefined && identifier.length > 0) {
        this.identifierSet.add(identifier);
      }
    }
  }

  /** Kept as UTC calendar days, `YYYY-MM-DD`. */
  recordDates(...dates: readonly (Date | null | undefined)[]): void {
    for (const date of dates) {
      if (date !== null && date !== undefined) this.dateSet.add(date.toISOString().slice(0, 10));
    }
  }

  hasRecord(source: CitationSource, id: string): boolean {
    return this.records.has(`${source}:${id}`);
  }

  find(source: CitationSource, id: string, field: string): ReadValue | undefined {
    return this.values.get(keyOf(source, id, field));
  }

  get identifiers(): ReadonlySet<string> {
    return this.identifierSet;
  }

  get dates(): ReadonlySet<string> {
    return this.dateSet;
  }
}
