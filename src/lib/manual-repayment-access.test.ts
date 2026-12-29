import { describe, expect, it } from 'vitest';
import {
  canEnterRepayment,
  canOpenPolicyTab,
  canOpenReportTab,
  canRequestReversal,
  canViewRepayments,
  normalizeRepaymentPermissions,
} from './manual-repayment-access';
import type { Permissions } from './types';

const p = (...actions: string[]) => ({
  create: actions.includes('create'),
  read: actions.includes('read'),
  update: actions.includes('update'),
  delete: actions.includes('delete'),
});
const user = (permissions: Permissions) => ({ role: 'Auditor' as const, permissions });
const tabs = (permissions: Permissions) => [
  canEnterRepayment(user(permissions)),
  canOpenReportTab(user(permissions)),
  canOpenPolicyTab(user(permissions)),
];

describe('manual repayment tab permissions', () => {
  it.each([
    ['record', { 'manual-repayment-record': p('create') }, [true, false, false]],
    ['report', { 'manual-repayment-report': p('read') }, [false, true, false]],
    ['policy', { 'manual-repayment-policy': p('read') }, [false, false, true]],
  ])('opens only the %s tab, and the page itself', (_name, granted, expected) => {
    const saved = normalizeRepaymentPermissions(granted as Permissions);
    expect(tabs(saved)).toEqual(expected);
    expect(saved['manual-repayment'].read).toBe(true);
  });

  it('keeps what a role saved before the tab keys could open', () => {
    expect(tabs({ 'manual-repayment': p('create', 'read', 'update') })).toEqual([true, true, true]);
    expect(tabs({ 'manual-repayment': p('read') })).toEqual([false, true, true]);
    expect(tabs({})).toEqual([false, false, false]);
    expect(canRequestReversal(user({ 'manual-repayment': p('read', 'delete') }))).toBe(true);
  });

  it('closes the page when no tab is granted, whatever the page key says', () => {
    const saved = normalizeRepaymentPermissions({
      'manual-repayment': p('create', 'read', 'update', 'delete'),
      'manual-repayment-record': p(),
    });
    expect(saved['manual-repayment']).toEqual(p());
    expect(tabs(saved)).toEqual([false, false, false]);
  });

  it('does not let a record-only or policy-only role list repayments, but lets a checker', () => {
    expect(canViewRepayments(user({ 'manual-repayment-record': p('create') }))).toBe(false);
    expect(canViewRepayments(user({ 'manual-repayment-policy': p('read') }))).toBe(false);
    expect(canViewRepayments(user({ 'repayment-approvals': p('read') }))).toBe(true);
  });
});
