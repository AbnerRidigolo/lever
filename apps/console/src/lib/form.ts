import {
  environmentKeySchema,
  variantModelSchema,
  type FlagType,
  type SegmentCondition,
} from '@lever/schemas';
import { z } from 'zod';

/** Text of a form field; an absent field is an empty string. */
export function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

/** The screen uses percentages and the database basis points. Invalid input stays invalid (NaN). */
export function percentToBps(percent: string): number {
  return percent.trim() === '' ? Number.NaN : Math.round(Number(percent) * 100);
}

export function bpsToPercent(bps: number): string {
  return String(bps / 100);
}

/**
 * Turns the text of a value field into the JSON value of the flag type. Anything unparsable is
 * returned as is, so the Zod schema of the type rejects it with a proper message (AC-1.4).
 */
export function parseFlagValue(type: FlagType, raw: string): unknown {
  switch (type) {
    case 'boolean':
      return raw === 'true' ? true : raw === 'false' ? false : raw;
    case 'number':
      return raw.trim() === '' ? raw : Number(raw);
    case 'string':
      return raw;
    case 'json':
      try {
        return JSON.parse(raw);
      } catch {
        return raw;
      }
  }
}

export function formatFlagValue(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/** Value of a `equals` or `in` rule: numbers and booleans are typed, the rest is text. */
function parseScalar(raw: string): string | number | boolean {
  const value = raw.trim();
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value !== '' && !Number.isNaN(Number(value)) ? Number(value) : value;
}

/** Turns the text of a rule value into the shape its operator requires (AC-4.2). */
export function parseRuleValue(operator: SegmentCondition['operator'], raw: string): unknown {
  switch (operator) {
    case 'in':
    case 'not_in':
      return raw
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item !== '')
        .map((item) => {
          const scalar = parseScalar(item);
          return typeof scalar === 'boolean' ? item : scalar;
        });
    case 'greater_than':
    case 'less_than':
      return raw.trim() === '' ? raw : Number(raw);
    case 'equals':
    case 'not_equals':
      return parseScalar(raw);
    case 'contains':
      return raw;
  }
}

export function formatRuleValue(value: SegmentCondition['value']): string {
  return Array.isArray(value) ? value.join(', ') : String(value);
}

/**
 * Metric definition from a form: only the fields of the chosen type are sent, so a field left
 * over from another type never reaches the schema (002/AC-4.1). Unknown values stay as typed,
 * for `metricInputSchema` to reject.
 */
export function metricFromForm(form: FormData): unknown {
  const type = text(form, 'type');
  const base = {
    key: text(form, 'key'),
    name: text(form, 'name'),
    type,
    eventName: text(form, 'eventName'),
    direction: text(form, 'direction'),
  };
  if (type === 'mean') return { ...base, valueProperty: text(form, 'valueProperty') };
  if (type === 'ratio') {
    return { ...base, denominatorEventName: text(form, 'denominatorEventName') };
  }
  return base;
}

/**
 * Whole number from a text field: empty is null, digits only. Any separator ("1,000", "1.000")
 * is NaN for the schema to reject, never silently read as 1.
 */
function optionalInteger(raw: string): number | null {
  const value = raw.trim();
  if (value === '') return null;
  return /^\d+$/.test(value) ? Number(value) : Number.NaN;
}

/** Number from a text field: empty is null, anything unparsable is NaN for the schema to reject. */
function optionalNumber(raw: string): number | null {
  return raw.trim() === '' ? null : Number(raw.trim().replace(',', '.'));
}

/**
 * Metrics of an experiment from a form: one `role:<metricKey>` select per catalog metric, where
 * an empty value means the metric is not attached (002/AC-4.2).
 */
export function metricsFromForm(form: FormData): unknown {
  const metrics: { metricKey: string; role: string }[] = [];
  for (const [name, value] of form.entries()) {
    if (!name.startsWith('role:') || typeof value !== 'string' || value === '') continue;
    metrics.push({ metricKey: name.slice('role:'.length), role: value });
  }
  return { metrics };
}

/** Experiment plan from a form; absurd numbers reach `experimentPlanInputSchema` unchanged. */
export function planFromForm(form: FormData): unknown {
  const mde = optionalNumber(text(form, 'mde'));
  return {
    plannedSampleSize: optionalInteger(text(form, 'plannedSampleSize')),
    mde: mde === null ? null : { kind: text(form, 'mdeKind'), value: mde },
    alpha: optionalNumber(text(form, 'alpha')) ?? Number.NaN,
    power: optionalNumber(text(form, 'power')) ?? Number.NaN,
  };
}

/** Number from a required text field: empty or unparsable is NaN for the schema to reject. */
function requiredNumber(raw: string): number {
  return optionalNumber(raw) ?? Number.NaN;
}

/**
 * Sample-size calculator fields (002/AC-5.2): only the fields of the chosen metric type are sent.
 * The variant count is not here: it comes from the experiment (002/AC-5.3).
 */
export function sampleSizeFromForm(form: FormData): Record<string, unknown> {
  const metricType = text(form, 'metricType');
  const shared = {
    metricType,
    mde: { kind: text(form, 'mdeKind'), value: requiredNumber(text(form, 'mde')) },
    alpha: requiredNumber(text(form, 'alpha')),
    power: requiredNumber(text(form, 'power')),
  };
  if (metricType === 'mean') {
    return {
      ...shared,
      baseMean: requiredNumber(text(form, 'baseMean')),
      baseSd: requiredNumber(text(form, 'baseSd')),
    };
  }
  return { ...shared, baseRate: requiredNumber(text(form, 'baseRate')) };
}

/**
 * Variant → model versions of an experiment (003/AC-6.1). Local to the console for now (plan
 * D7); `variantModelSchema` without the experiment key, which comes from the page.
 */
export const variantModelsInputSchema = z.object({
  variants: z.array(variantModelSchema.omit({ experimentKey: true })).max(100),
});
export type VariantModelsInput = z.infer<typeof variantModelsInputSchema>;

/**
 * Association from a form: `twoTower:<variant>` and `ranker:<variant>` selects. A variant with
 * both empty is not associated; with only one filled, the empty one reaches the schema and fails.
 */
export function variantModelsFromForm(form: FormData): unknown {
  const variants: { variantKey: string; twoTowerVersion: string; rankerVersion: string }[] = [];
  for (const [name, value] of form.entries()) {
    if (!name.startsWith('twoTower:') || typeof value !== 'string') continue;
    const variantKey = name.slice('twoTower:'.length);
    const rankerVersion = text(form, `ranker:${variantKey}`);
    if (value === '' && rankerVersion === '') continue;
    variants.push({ variantKey, twoTowerVersion: value, rankerVersion });
  }
  return { variants };
}

/**
 * Promotion to `production` (003/AC-3.7). `confirm` is the version label typed by the editor;
 * the service checks it against the version (plan D4). Local to the console for now (plan D7).
 */
export const promoteModelInputSchema = z.object({
  environment: environmentKeySchema,
  confirm: z.string().max(64),
});

export const archiveModelInputSchema = z.object({ environment: environmentKeySchema });
