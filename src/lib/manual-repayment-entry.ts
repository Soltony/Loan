/**
 * The checks a manual repayment passes before it goes to a checker (BRD 3.5), shared
 * by recording one and by editing one that is waiting or was rejected.
 */

import { z } from 'zod';
import prisma from './prisma';
import { resolveBranchBorrowerIdsForUser } from './branch-filter';
import { getAsOfDate } from './date-utils';
import {
  ALLOWED_ATTACHMENT_TYPES,
  MAX_ATTACHMENT_BYTES,
  PAYMENT_SOURCES,
  activeReferenceKey,
  getManualRepaymentPolicy,
  loanBalanceSnapshot,
  normalizeReference,
  validateRepaymentEntry,
} from './manual-repayment';
import { LIVE_STATUSES, findReferenceConflict } from './manual-repayment-reference';

/** What a Maker keys in, and may correct later. */
export const repaymentFieldsSchema = z.object({
  amount: z.number().positive(),
  paymentSource: z.enum(PAYMENT_SOURCES),
  referenceNumber: z.string().min(1).max(100),
  paymentDate: z.string().min(1),
  remarks: z.string().max(2000).optional().nullable(),
});
export type RepaymentFields = z.infer<typeof repaymentFieldsSchema>;

export const attachmentSchema = z.object({
  name: z.string().min(1).max(255),
  type: z.enum(ALLOWED_ATTACHMENT_TYPES),
  size: z.number().int().positive().max(MAX_ATTACHMENT_BYTES),
  data: z.string().min(1),
});

/** The receipt columns of a row; no attachment clears them. */
export function attachmentColumns(attachment: z.infer<typeof attachmentSchema> | null | undefined) {
  return {
    attachmentName: attachment?.name ?? null,
    attachmentType: attachment?.type ?? null,
    attachmentSize: attachment?.size ?? null,
    attachmentData: attachment?.data ?? null,
  };
}

const refuse = (status: number, error: string, extra: Record<string, unknown> = {}) => ({
  ok: false as const,
  status,
  body: { error, ...extra },
});

/**
 * Checks the entry against its loan, the policy and the references already used, and
 * returns the columns to store. `editingId` is the repayment being corrected, which
 * must not count as a duplicate of itself.
 */
export async function checkRepaymentEntry(
  user: Parameters<typeof resolveBranchBorrowerIdsForUser>[0],
  entry: { loanId: string; fields: RepaymentFields; hasAttachment: boolean; editingId?: string },
) {
  const { loanId, fields, hasAttachment, editingId } = entry;
  const referenceNumber = normalizeReference(fields.referenceNumber);
  const paymentDate = new Date(fields.paymentDate);

  const [loan, taxConfigs, policy] = await Promise.all([
    prisma.loan.findUnique({
      where: { id: loanId },
      include: {
        product: { include: { provider: { select: { id: true, name: true } } } },
        installments: { orderBy: { installmentNumber: 'asc' } },
        payments: { orderBy: { date: 'asc' } },
      },
    }),
    prisma.tax.findMany({ where: { status: 'ACTIVE' } }),
    getManualRepaymentPolicy(prisma),
  ]);
  if (!loan) return refuse(404, 'Loan not found.');

  // Branch users may only record against their own branch's borrowers.
  const branchBorrowerIds = await resolveBranchBorrowerIdsForUser(user);
  if (branchBorrowerIds !== null && !branchBorrowerIds.includes(loan.borrowerId)) {
    return refuse(403, 'This loan is outside your branch.');
  }

  const today = getAsOfDate();
  const outstanding = loanBalanceSnapshot(loan, loan.product, taxConfigs, today);
  const { errors, warnings } = validateRepaymentEntry(
    { amount: fields.amount, paymentSource: fields.paymentSource, referenceNumber, paymentDate, hasAttachment },
    {
      policy,
      outstanding: outstanding.total,
      loanRepaymentStatus: loan.repaymentStatus,
      loanDisbursedDate: loan.disbursedDate,
      today: endOfDayOf(today),
    },
  );
  if (errors.length) return refuse(400, errors[0], { errors, warnings });

  // A reference is used once, whichever loan, payment source or channel recorded it.
  const referenceConflict = await findReferenceConflict(prisma, referenceNumber, { excludeId: editingId });
  if (referenceConflict) return refuse(409, referenceConflict);

  // Duplicate payment: the same amount, on the same day, through the same source,
  // against the same loan — a re-submitted form rather than a second repayment.
  const duplicate = await prisma.manualRepayment.findFirst({
    where: {
      loanId: loan.id,
      amount: fields.amount,
      paymentSource: fields.paymentSource,
      status: { in: LIVE_STATUSES },
      paymentDate: { gte: startOfDayOf(paymentDate), lte: endOfDayOf(paymentDate) },
      ...(editingId ? { id: { not: editingId } } : {}),
    },
    select: { id: true, referenceNumber: true, status: true },
  });
  if (duplicate) {
    return refuse(
      409,
      `An identical repayment (${duplicate.referenceNumber}) is already recorded for this loan ` +
        `on this date and is ${duplicate.status.replace(/_/g, ' ').toLowerCase()}.`,
      { duplicateId: duplicate.id },
    );
  }

  return {
    ok: true as const,
    borrowerId: loan.borrowerId,
    outstanding,
    warnings,
    columns: {
      amount: fields.amount,
      paymentSource: fields.paymentSource,
      referenceNumber,
      referenceKey: activeReferenceKey(referenceNumber),
      paymentDate,
      remarks: fields.remarks?.trim() || null,
      balanceBefore: outstanding.total,
      principalBefore: outstanding.principal,
      interestBefore: outstanding.interest,
      serviceFeeBefore: outstanding.serviceFee,
      penaltyBefore: outstanding.penalty,
      taxBefore: outstanding.tax,
      loanStatusBefore: loan.repaymentStatus,
    },
  };
}

export interface FieldChange {
  field: 'amount' | 'paymentSource' | 'referenceNumber' | 'paymentDate' | 'remarks' | 'receipt';
  from: string | number | null;
  to: string | number | null;
}

type Comparable = {
  amount: number;
  paymentSource: string;
  referenceNumber: string;
  paymentDate: Date;
  remarks: string | null;
  attachmentName: string | null;
};

/**
 * What an edit changed, for the audit trail and the checker who reviews it again.
 * `receiptReplaced` marks a new file even when it carries the old file's name.
 */
export function repaymentChanges(before: Comparable, after: Comparable, receiptReplaced: boolean): FieldChange[] {
  const changes: FieldChange[] = [];
  for (const field of ['amount', 'paymentSource', 'referenceNumber', 'remarks'] as const) {
    if (before[field] !== after[field]) changes.push({ field, from: before[field], to: after[field] });
  }
  if (before.paymentDate.getTime() !== after.paymentDate.getTime()) {
    changes.push({
      field: 'paymentDate',
      from: before.paymentDate.toISOString(),
      to: after.paymentDate.toISOString(),
    });
  }
  if (receiptReplaced || before.attachmentName !== after.attachmentName) {
    changes.push({ field: 'receipt', from: before.attachmentName, to: after.attachmentName });
  }
  return changes;
}

const startOfDayOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const endOfDayOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
