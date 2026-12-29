/**
 * How a repayment reached the portal, read from the journal description its channel
 * writes (see repayment-reference.ts, which reads the reference from the same text).
 */

import type { Prisma } from '@prisma/client';
import { PAYMENT_SOURCES, PAYMENT_SOURCE_LABELS, type PaymentSource } from './manual-repayment';

type ManualMethod = `manual-${PaymentSource}`;
export type RepaymentMethod = 'superapp' | 'npl' | 'resolution' | 'manual' | ManualMethod;

/** Channels that post repayments without a Maker keying them in. */
export const CHANNEL_METHODS: Array<{ value: RepaymentMethod; label: string }> = [
  { value: 'superapp', label: 'Super App' },
  { value: 'npl', label: 'NPL Collection' },
  { value: 'resolution', label: 'Pending Payment Resolution' },
];

/** The Manual Repayment module: every entry, or one payment source. */
export const MANUAL_METHODS: Array<{ value: RepaymentMethod; label: string }> = [
  { value: 'manual', label: 'All Manual Repayments' },
  ...PAYMENT_SOURCES.map((source) => ({
    value: `manual-${source}` as const,
    label: `Manual – ${PAYMENT_SOURCE_LABELS[source]}`,
  })),
];

export function repaymentMethodFilter(value: string | null | undefined): RepaymentMethod | undefined {
  return [...CHANNEL_METHODS, ...MANUAL_METHODS].find((m) => m.value === value)?.value;
}

const PREFIXES = {
  superapp: ['SuperApp repayment'],
  npl: ['CBS NPL collection'],
  // Older resolutions read "Manual repayment resolution …": not the manual module.
  resolution: ['Manual resolution for pending payment', 'Manual repayment resolution for pending payment'],
};
const MANUAL_PREFIX = 'Manual repayment ';
/** "Manual repayment <id> — Cash (Ref: …)": references hold no spaces, so this cannot come from one. */
const sourceMark = (source: PaymentSource) => ` — ${PAYMENT_SOURCE_LABELS[source]} (Ref:`;

/** The method in words, for a repayment's journal description. */
export function repaymentMethodLabel(description: string): string {
  for (const { value, label } of CHANNEL_METHODS) {
    if (PREFIXES[value as keyof typeof PREFIXES].some((prefix) => description.startsWith(prefix))) return label;
  }
  if (description.startsWith(MANUAL_PREFIX)) {
    const source = PAYMENT_SOURCES.find((s) => description.includes(sourceMark(s)));
    return source ? `Manual – ${PAYMENT_SOURCE_LABELS[source]}` : 'Manual';
  }
  return 'Other';
}

/** The journals of one method. */
export function repaymentMethodWhere(method: RepaymentMethod): Prisma.JournalEntryWhereInput {
  const startsWithAny = (prefixes: string[]): Prisma.JournalEntryWhereInput => ({
    OR: prefixes.map((prefix) => ({ description: { startsWith: prefix } })),
  });
  if (method === 'superapp' || method === 'npl' || method === 'resolution') return startsWithAny(PREFIXES[method]);

  const source = PAYMENT_SOURCES.find((s) => method === `manual-${s}`);
  return {
    description: { startsWith: MANUAL_PREFIX, ...(source ? { contains: sourceMark(source) } : {}) },
    NOT: startsWithAny(PREFIXES.resolution),
  };
}
