import { describe, expect, test, vi } from 'vitest';
import { findReferenceConflict } from './manual-repayment-reference';

const FT = 'FT26198YH98D';

/** A database where nothing uses the reference, except what a test puts there. */
function fakeDb(rows: {
  manual?: { paymentSource: string; status: string };
  superApp?: { txnRef: string | null };
  /** Pending payment status by transactionId (the TxRef, or the FT once resolved). */
  pendingPayments?: Record<string, string>;
  resolution?: { id: string };
  npl?: { id: string };
} = {}) {
  return {
    manualRepayment: { findFirst: vi.fn(async () => rows.manual ?? null) },
    paymentTransaction: { findUnique: vi.fn(async () => rows.superApp ?? null) },
    pendingPayment: {
      findUnique: vi.fn(async ({ where }: { where: { transactionId: string } }) => {
        const status = rows.pendingPayments?.[where.transactionId];
        return status ? { status } : null;
      }),
    },
    pendingChange: { findFirst: vi.fn(async () => rows.resolution ?? null) },
    nplCreditNotification: { findFirst: vi.fn(async () => rows.npl ?? null) },
  };
}
const check = (
  db: ReturnType<typeof fakeDb>,
  reference = FT,
  options?: Parameters<typeof findReferenceConflict>[2],
) => findReferenceConflict(db as never, reference, options);

describe('findReferenceConflict', () => {
  test('an unused reference is free', async () => {
    expect(await check(fakeDb())).toBeNull();
  });

  test.each([
    ['another manual repayment', { manual: { paymentSource: 'CASH', status: 'APPROVED' } }, 'already used on a manual repayment (Cash, approved)'],
    ['a posted Super App payment', { superApp: { txnRef: 'tx-1' }, pendingPayments: { 'tx-1': 'COMPLETED' } }, 'already used on a Super App payment'],
    ['a Super App payment whose TxRef was replaced on resolution', { superApp: { txnRef: 'tx-1' } }, 'already used on a Super App payment'],
    ['a resolved pending payment', { pendingPayments: { [FT]: 'COMPLETED' } }, 'already used on a resolved pending payment'],
    ['a resolution waiting for approval', { resolution: { id: 'c1' } }, 'waiting for approval'],
    ['an NPL collection', { npl: { id: 'n1' } }, 'already used on an NPL collection'],
  ])('refuses the reference of %s', async (_name, rows, message) => {
    expect(await check(fakeDb(rows as never))).toContain(message);
  });

  test('sends a Super App payment that was never posted to Pending Payments', async () => {
    const db = fakeDb({ superApp: { txnRef: 'tx-1' }, pendingPayments: { 'tx-1': 'FAILED' } });
    expect(await check(db)).toContain('Resolve it under Pending Payments');
  });

  test('looks the reference up normalised, and a non-FT never searches resolutions', async () => {
    const db = fakeDb();
    await check(db, ' ft 26198yh98d ');
    expect(db.paymentTransaction.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { transactionId: FT } }),
    );
    const other = fakeDb();
    await check(other, 'RCPT-%');
    expect(other.pendingChange.findFirst).not.toHaveBeenCalled();
  });

  test('on approval, ignores the entry itself and entries still waiting', async () => {
    const db = fakeDb();
    await check(db, FT, { excludeId: 'me', postedOnly: true });
    expect(db.manualRepayment.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { referenceNumber: FT, id: { not: 'me' }, status: { in: ['APPROVED', 'PENDING_REVERSAL'] } },
      }),
    );
  });
});
