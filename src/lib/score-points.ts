import { evaluateCondition } from './utils';

/**
 * @fileOverview Pure parts of the score breakdown (score-breakdown.ts): merging provisioned data and
 * the points per scoring parameter, the way the eligibility check does them (getBorrowerDataForScoring
 * and calculateScore in src/actions/eligibility.ts). Keep the two in step.
 */

/** The conversion the eligibility check applies to field names. */
export const toCamelCase = (str: string) =>
  !str ? '' : str.replace(/[^a-zA-Z0-9]+(.)?/g, (_m, chr) => (chr ? chr.toUpperCase() : '')).replace(/^./, (m) => m.toLowerCase());

type RuleLike = { field: string; condition: string; value: string; score: number };
type ParameterLike = { name: string; weight: number; rules?: RuleLike[] | null };

export type FieldPoints = { points: number; max: number };

/** One provider's points for the borrower. */
export type ProviderPoints = {
  providerId: string;
  providerName: string;
  /** The score: what the eligibility check gives when it gets as far as scoring. */
  total: number;
  /** The highest score the provider's parameters allow. */
  max: number;
  /** Points by field (camelCase, as scoring reads it). */
  byField: Record<string, FieldPoints>;
  /** Why the eligibility check answers without a score, when the statement figures stop it. */
  notScoredBecause: string | null;
};

/** A scoring field outside the statement figures (customer info, loan history), with the value scoring reads. */
export type OtherField = { key: string; field: string; label: string; about: string; value: string | number | null };

export type BorrowerScoring = { fields: OtherField[]; providers: ProviderPoints[] };

// Rules on these read the latest repaid loans (the ...Top5 fields), as calculateScore does.
const TOP5: Record<string, string> = { loansOnTime: 'loansOnTimeTop5', loansLate: 'loansLateTop5', loansEarly: 'loansEarlyTop5' };

/** The value a rule on `field` reads. */
export function valueFor(data: Record<string, unknown>, field: string) {
  const key = toCamelCase(field);
  return TOP5[key] && typeof data[TOP5[key]] !== 'undefined' ? data[TOP5[key]] : data[key];
}

/**
 * Provisioned data (customer info first, newest first) merged the way the eligibility check merges
 * it: `detail` when present, camelCase keys, numeric text turned into numbers, the first value wins.
 */
export function mergeProvisionedData(borrowerId: string, rawPayloads: string[]): Record<string, unknown> {
  const combined: Record<string, unknown> = { id: borrowerId };
  for (const raw of rawPayloads) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object') continue;
    const detail = (parsed as { detail?: unknown }).detail;
    const source = (detail && typeof detail === 'object' ? detail : parsed) as Record<string, unknown>;
    for (const key in source) {
      if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
      let val = source[key];
      if (typeof val === 'string' && val.trim() !== '' && !isNaN(Number(val))) {
        const maybeNum = Number(val);
        if (String(maybeNum) === val.trim() || /^\d+(\.\d+)?$/.test(val.trim())) val = maybeNum;
      }
      const camel = toCamelCase(key);
      if (!Object.prototype.hasOwnProperty.call(combined, camel)) combined[camel] = val;
    }
  }
  return combined;
}

/** Points per parameter: the best matching rule, capped at the parameter's weight. */
export function parameterPoints(data: Record<string, unknown>, parameters: ParameterLike[]) {
  const byField: Record<string, FieldPoints> = {};
  let total = 0;
  let max = 0;
  for (const p of parameters) {
    let best = 0;
    let top = 0;
    for (const rule of p.rules ?? []) {
      top = Math.max(top, rule.score);
      const value = valueFor(data, rule.field) as string | number | undefined;
      if (evaluateCondition(value, rule.condition, rule.value) && rule.score > best) best = rule.score;
    }
    const points = Math.min(best, p.weight);
    const cap = Math.min(top, p.weight);
    const key = toCamelCase(p.name);
    const prev = byField[key] ?? { points: 0, max: 0 };
    byField[key] = { points: prev.points + points, max: prev.max + cap };
    total += points;
    max += cap;
  }
  return { byField, total: Math.round(total), max };
}
