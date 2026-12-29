import { describe, expect, test } from 'vitest';
import { repaymentMethodFilter, repaymentMethodLabel, repaymentMethodWhere } from './repayment-method';

describe('repaymentMethodLabel', () => {
  test.each([
    ['SuperApp repayment for installment 1 of loan cm1 via TxRef a3743ed2', 'Super App'],
    ['SuperApp repayment for loan cm1 via TxRef a3743ed2', 'Super App'],
    ['CBS NPL collection for loan cm1 (correlationId=x cbsTxn=FT26198YH98D)', 'NPL Collection'],
    ['Manual resolution for pending payment cm1 (FT: FT261059WJCV)', 'Pending Payment Resolution'],
    ['Manual repayment resolution for pending payment cm1 (FT: FT261059WJCV)', 'Pending Payment Resolution'],
    ['Manual repayment cm1 — Bank Transfer (Ref: FT123456789)', 'Manual – Bank Transfer'],
    ['Manual repayment cm1 — Cash (Ref: RCPT-1)', 'Manual – Cash'],
    ['Repayment of 100 for loan cm1', 'Other'],
  ])('%s', (description, label) => {
    expect(repaymentMethodLabel(description)).toBe(label);
  });
});

describe('repaymentMethodWhere', () => {
  test('manual repayments leave out the older resolutions that share their prefix', () => {
    expect(repaymentMethodWhere('manual')).toEqual({
      description: { startsWith: 'Manual repayment ' },
      NOT: {
        OR: [
          { description: { startsWith: 'Manual resolution for pending payment' } },
          { description: { startsWith: 'Manual repayment resolution for pending payment' } },
        ],
      },
    });
  });

  test('a manual source also matches the source the Maker chose', () => {
    expect(repaymentMethodWhere('manual-CHEQUE')).toMatchObject({
      description: { startsWith: 'Manual repayment ', contains: ' — Cheque (Ref:' },
    });
  });
});

test('repaymentMethodFilter accepts known methods only', () => {
  expect(repaymentMethodFilter('manual-CASH')).toBe('manual-CASH');
  expect(repaymentMethodFilter('superapp')).toBe('superapp');
  expect(repaymentMethodFilter('manual-GOLD')).toBeUndefined();
  expect(repaymentMethodFilter(null)).toBeUndefined();
});
