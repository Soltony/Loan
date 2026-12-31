import { describe, expect, it } from 'vitest';
import { canDecideRequest } from './approval-access';

const user = (...modules: string[]) => ({
  permissions: Object.fromEntries(modules.map((m) => [m, { create: false, read: true, update: true, delete: false }])),
});

const REVERSALS = ['DisbursementReversal', 'DisbursementCancel', 'LoanReversal', 'LoanCancel'];
const PAYMENTS = ['PendingPaymentResolve'];
const SETTINGS = ['LoanProvider', 'LoanProduct', 'Tax', 'ScoringRules', 'LoanCycleConfig', 'TermsAndConditions', 'EligibilityList'];
const EVERYTHING = [...REVERSALS, ...PAYMENTS, ...SETTINGS, 'SomethingAddedLater'];

describe('who may approve or reject a request', () => {
  it.each([
    ['Approvals', ['approvals'], EVERYTHING],
    ['Reversal Approval', ['reversal-approval'], REVERSALS],
    ['Payment Approvals', ['payment-approvals'], PAYMENTS],
    ['Reversal Approval and Payment Approvals', ['reversal-approval', 'payment-approvals'], [...REVERSALS, ...PAYMENTS]],
    ['another module only', ['reports'], []],
  ])('%s', (_name, modules, allowed) => {
    expect(EVERYTHING.filter((type) => canDecideRequest(user(...modules), type))).toEqual(allowed);
  });

  it('needs update, not just read', () => {
    const reader = { permissions: { approvals: { create: true, read: true, update: false, delete: true } } };
    expect(EVERYTHING.some((type) => canDecideRequest(reader, type))).toBe(false);
  });

  it('refuses when nobody is signed in', () => {
    expect(canDecideRequest(null, 'LoanReversal')).toBe(false);
  });
});
