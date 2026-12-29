/**
 * Whether a reference already stands for money recorded somewhere in the portal.
 *
 * One bank transfer must reach a loan once. Besides other manual repayments, its FT
 * may have been booked by:
 *
 *   Super App payment            PaymentTransaction.transactionId
 *   Resolved pending payment     PendingPayment.transactionId (the FT replaces the TxRef)
 *   Resolution awaiting approval PendingChange payload, `ftReference`
 *   NPL collection               NplCreditNotification.repayTransactionId
 */

import type { Prisma } from '@prisma/client';
import { PAYMENT_SOURCE_LABELS, normalizeReference, type PaymentSource } from './manual-repayment';
import { normalizeFtReference } from './repayment-reference';

/** Statuses that still hold a claim on their reference number. */
export const LIVE_STATUSES = ['PENDING_APPROVAL', 'APPROVED', 'PENDING_REVERSAL'];
/** Statuses whose money is on the loan. */
const POSTED_STATUSES = ['APPROVED', 'PENDING_REVERSAL'];

type Db = Pick<
  Prisma.TransactionClient,
  'manualRepayment' | 'paymentTransaction' | 'pendingPayment' | 'pendingChange' | 'nplCreditNotification'
>;

/**
 * Why the reference cannot be used, or null when it is free. Pass `approvingId` when a
 * checker approves an entry: the entry itself is ignored, and only posted manual
 * repayments count, so two waiting entries do not block each other.
 */
export async function findReferenceConflict(
  db: Db,
  reference: string,
  approvingId?: string,
): Promise<string | null> {
  const ref = normalizeReference(reference);
  const ft = normalizeFtReference(ref);

  const [manual, superApp, pendingPayment, resolution, npl] = await Promise.all([
    db.manualRepayment.findFirst({
      where: {
        referenceNumber: ref,
        status: { in: approvingId ? POSTED_STATUSES : LIVE_STATUSES },
        ...(approvingId ? { id: { not: approvingId } } : {}),
      },
      select: { paymentSource: true, status: true },
    }),
    db.paymentTransaction.findUnique({ where: { transactionId: ref }, select: { txnRef: true } }),
    db.pendingPayment.findUnique({ where: { transactionId: ref }, select: { status: true } }),
    // Resolutions only accept a CBS FT, so anything else cannot be waiting in one.
    ft
      ? db.pendingChange.findFirst({
          where: {
            entityType: 'PendingPaymentResolve',
            status: 'PENDING',
            payload: { contains: `"ftReference":"${ft}"` },
          },
          select: { id: true },
        })
      : null,
    db.nplCreditNotification.findFirst({ where: { repayTransactionId: ref }, select: { id: true } }),
  ]);

  if (manual) {
    const source = PAYMENT_SOURCE_LABELS[manual.paymentSource as PaymentSource] ?? manual.paymentSource;
    return (
      `Reference ${ref} is already used on another repayment ` +
      `(${source}, ${manual.status.replace(/_/g, ' ').toLowerCase()}).`
    );
  }
  if (resolution) {
    return `Reference ${ref} is already used on a pending payment resolution that is waiting for approval.`;
  }
  if (npl) return `Reference ${ref} is already used on an NPL collection.`;

  if (superApp) {
    // A callback the portal refused to post (an overpayment) leaves its payment open.
    // Recording it here as well would let the same transfer be credited twice.
    const payment = superApp.txnRef
      ? await db.pendingPayment.findUnique({
          where: { transactionId: superApp.txnRef },
          select: { status: true },
        })
      : null;
    return payment && payment.status !== 'COMPLETED'
      ? `Reference ${ref} is a Super App payment that has not been posted yet. Resolve it under Pending Payments instead.`
      : `Reference ${ref} is already used on a Super App payment.`;
  }
  if (pendingPayment) {
    return pendingPayment.status === 'COMPLETED'
      ? `Reference ${ref} is already used on a resolved pending payment.`
      : `Reference ${ref} is a Super App payment that has not been posted yet. Resolve it under Pending Payments instead.`;
  }
  return null;
}
