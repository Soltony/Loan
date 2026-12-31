/**
 * Who may approve or reject which kind of request (POST /api/approvals).
 *
 *   approvals          update  every request
 *   reversal-approval  update  reversals and cancellations only
 *   payment-approvals  update  pending payments only
 *
 * The module keys come from the sidebar labels in `menu-items.ts`.
 */

import type { User } from './types';

type Actor = Pick<User, 'permissions'> | null | undefined;

/** Requests listed under Reversal Approvals. */
export const REVERSAL_REQUEST_TYPES = ['DisbursementReversal', 'DisbursementCancel', 'LoanReversal', 'LoanCancel'];

/** Requests listed under Payment Approvals. */
export const PAYMENT_REQUEST_TYPE = 'PendingPaymentResolve';

const canUpdate = (user: Actor, moduleKey: string) => !!user?.permissions?.[moduleKey]?.update;

/** May decide a request of this kind. A kind not named here needs the general permission. */
export function canDecideRequest(user: Actor, entityType: string) {
  if (canUpdate(user, 'approvals')) return true;
  if (REVERSAL_REQUEST_TYPES.includes(entityType)) return canUpdate(user, 'reversal-approval');
  if (entityType === PAYMENT_REQUEST_TYPE) return canUpdate(user, 'payment-approvals');
  return false;
}
