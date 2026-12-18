import { describe, it, expect } from 'vitest';
import { mergeProvisionedData, parameterPoints, toCamelCase, valueFor } from './score-points';

const rule = (field: string, condition: string, value: string | number, score: number) => ({ field, condition, value: String(value), score });

describe('mergeProvisionedData', () => {
  it('reads detail when present, camelCases keys, turns numeric text into numbers, and keeps the first value', () => {
    const data = mergeProvisionedData('251911223344', [
      JSON.stringify({ detail: { MaritalStatus: 'MARRIED', DateOfBirth: '19900512', Occupation: 'PVT' } }),
      JSON.stringify({ MaritalStatus: 'SINGLE', Salary: '15000.50' }),
      'not json',
    ]);
    expect(data).toEqual({ id: '251911223344', maritalStatus: 'MARRIED', dateOfBirth: 19900512, occupation: 'PVT', salary: 15000.5 });
  });

  it('never lets a payload replace the borrower id', () => {
    expect(mergeProvisionedData('251911223344', [JSON.stringify({ Id: 'other' })]).id).toBe('251911223344');
  });
});

describe('parameterPoints', () => {
  const parameters = [
    { name: 'MaritalStatus', weight: 20, rules: [rule('MaritalStatus', '==', 'SINGLE', 10), rule('MaritalStatus', '==', 'MARRIED', 20)] },
    { name: 'avgBalance', weight: 70, rules: [rule('avgBalance', '>=', 500, 20), rule('avgBalance', '>=', 5000, 60)] },
    { name: 'Gender', weight: 20, rules: [rule('Gender', '==', 'MALE', 5), rule('Gender', '==', 'FEMALE', 15)] },
    { name: 'bonus', weight: 10, rules: [rule('bonus', '>', 0, 50)] },
  ];

  it('gives each parameter its best matching rule, capped at the weight, and the most it can give', () => {
    const out = parameterPoints({ maritalStatus: 'married', avgBalance: 38854.7, bonus: 1 }, parameters);
    expect(out.byField).toEqual({
      maritalStatus: { points: 20, max: 20 },
      avgBalance: { points: 60, max: 60 },
      gender: { points: 0, max: 15 }, // no value: no rule matches
      bonus: { points: 10, max: 10 }, // a rule above the weight is capped
    });
    expect(out.total).toBe(90);
    expect(out.max).toBe(105);
  });

  it('reads the latest repaid loans for rules on loansOnTime, loansLate and loansEarly', () => {
    const p = [{ name: 'loansOnTime', weight: 30, rules: [rule('loansOnTime', '>=', 3, 30)] }];
    expect(parameterPoints({ loansOnTime: 8, loansOnTimeTop5: 2 }, p).total).toBe(0);
    expect(parameterPoints({ loansOnTime: 8, loansOnTimeTop5: 4 }, p).total).toBe(30);
    expect(valueFor({ loansLate: 3 }, 'loansLate')).toBe(3); // no Top5 field: the all-time count
  });
});

describe('toCamelCase', () => {
  it('converts rule field names the way the eligibility check does', () => {
    expect(toCamelCase('MaritalStatus')).toBe('maritalStatus');
    expect(toCamelCase('Net Monthly Income')).toBe('netMonthlyIncome');
    expect(toCamelCase('avgMonthlyDeposit')).toBe('avgMonthlyDeposit');
  });
});
