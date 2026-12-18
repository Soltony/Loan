import { describe, it, expect } from 'vitest';
import { ageFrom, customerScoringFields, employmentFrom, parseT24Date, wholeMonthsSince } from './customer-scoring-fields';

const today = new Date('2026-11-22T00:00:00');

describe('parseT24Date', () => {
  it('reads YYYYMMDD as text or number and refuses impossible dates', () => {
    expect(parseT24Date('19900512')).toEqual([1990, 5, 12]);
    expect(parseT24Date(19900512)).toEqual([1990, 5, 12]);
    expect(parseT24Date('19900231')).toBeNull();
    expect(parseT24Date('-5490147')).toBeNull();
    expect(parseT24Date(null)).toBeNull();
  });
});

describe('wholeMonthsSince', () => {
  it('counts a month once its day of the month is reached', () => {
    expect(wholeMonthsSince('20260522', today)).toBe(6);
    expect(wholeMonthsSince('20260523', today)).toBe(5);
    expect(wholeMonthsSince('20251122', today)).toBe(12);
  });

  it('gives null for future dates', () => {
    expect(wholeMonthsSince('20261201', today)).toBeNull();
  });
});

describe('ageFrom', () => {
  it('is whole years, a birthday counting on the day', () => {
    expect(ageFrom('20001122', today)).toBe(26);
    expect(ageFrom('20001123', today)).toBe(25);
  });

  it('ignores placeholder dates before 1900 and dates in the future', () => {
    expect(ageFrom('18820101', today)).toBeNull();
    expect(ageFrom('20270101', today)).toBeNull();
  });
});

describe('employmentFrom', () => {
  it('prefers T24 EMPLOYMENT_STATUS when filled in', () => {
    expect(employmentFrom({ employmentStatus: 'SELF-EMPLOYED', occupation: 'STUDENT' })).toBe('EMPLOYED');
    expect(employmentFrom({ employmentStatus: 'UNEMPLOYED', occupation: 'BANKER' })).toBe('UNEMPLOYED');
    expect(employmentFrom({ employmentStatus: 'RETIRED' })).toBe('UNEMPLOYED');
  });

  it('falls back to the free-text occupation, then the employer name', () => {
    expect(employmentFrom({ occupation: 'PVT' })).toBe('EMPLOYED');
    expect(employmentFrom({ occupation: 'JOB SEEKER' })).toBe('UNEMPLOYED');
    expect(employmentFrom({ occupation: 'House Wife' })).toBe('UNEMPLOYED');
    expect(employmentFrom({ occupation: '-' })).toBe('UNEMPLOYED');
    expect(employmentFrom({ occupation: '', employersName: 'NIB INTERNATIONAL BANK' })).toBe('EMPLOYED');
    expect(employmentFrom({})).toBeUndefined();
  });
});

describe('customerScoringFields', () => {
  it('works out age, tenure and employment from merged customer info', () => {
    expect(
      customerScoringFields({ dateOfBirth: 19900512, accountOpeningDate: 20260101, occupation: 'BANKER' }, today)
    ).toEqual({ age: 36, monthsSinceAccountOpening: 10, employment: 'EMPLOYED' });
  });

  it('keeps a field the data already has and leaves out what it cannot work out', () => {
    expect(customerScoringFields({ age: 40, dateOfBirth: 19900512 }, today)).toEqual({});
    expect(customerScoringFields({ dateOfBirth: null }, today)).toEqual({});
  });
});
