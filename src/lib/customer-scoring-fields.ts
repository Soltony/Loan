/**
 * @fileOverview Scoring fields worked out from customer info, for the NIB Digital Lending Procedure
 * scorecard (6.4.1): customer info carries dates and free text, while the scorecard bands ages,
 * months and employed / unemployed. Pure functions; getBorrowerDataForScoring passes the merged
 * customer-info fields (camelCase keys, numeric strings already turned into numbers).
 */

export type Employment = 'EMPLOYED' | 'UNEMPLOYED';

/** A T24 date (YYYYMMDD, as text or a number) as [year, month, day]; null when it is not a real date. */
export function parseT24Date(value: unknown): [number, number, number] | null {
  const s = String(value ?? '').trim();
  const m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
  return [y, mo, d];
}

/** Whole months from a T24 date to `today` (a month counts once its day of the month is reached); null if unreadable or in the future. */
export function wholeMonthsSince(value: unknown, today: Date): number | null {
  const date = parseT24Date(value);
  if (!date) return null;
  const [y, m, d] = date;
  const months = (today.getFullYear() - y) * 12 + (today.getMonth() + 1 - m) - (today.getDate() < d ? 1 : 0);
  return months >= 0 ? months : null;
}

/**
 * Age in whole years on `today` from the T24 DateOfBirth. Null when missing, unreadable, in the
 * future or before 1900 (ODS holds placeholders such as 18820101), so rules give it no points.
 */
export function ageFrom(dateOfBirth: unknown, today: Date): number | null {
  const date = parseT24Date(dateOfBirth);
  if (!date || date[0] < 1900) return null;
  const months = wholeMonthsSince(dateOfBirth, today);
  return months === null ? null : Math.floor(months / 12);
}

// Occupation texts that mean the customer has no job. T24 Occupation is free text (BANKER, PVT,
// EMPLOYEE, STUDENT, JOB SEEKER, PENSIONER, HOUSE WIFE, "-" ...): anything else counts as employed.
// Students and retired customers count as unemployed (the bank confirmed this on 2026-11-22).
const NOT_WORKING = /unemploy|job ?less|no ?job|job ?seek|student|house ?wife|home ?maker|pension|retire|^none$|^no$|^nil$|^n\/?a$|^-+$|^\.+$/i;

/**
 * Employed or unemployed (6.4.1 no. 6 "Occupation: Employed / Unemployed"), from the best field
 * customer info has:
 * 1. EmploymentStatus, T24's coded EMPLOYMENT_STATUS (EMPLOYED, SELF-EMPLOYED, UNEMPLOYED, STUDENT,
 *    RETIRED ...), when the data API sends it and it is filled in: only EMPLOYED / SELF-EMPLOYED
 *    count as employed.
 * 2. Else the free-text Occupation: employed unless it reads as not working (see NOT_WORKING).
 * 3. Else EmployersName: an employer means employed.
 * Undefined when none of them says anything, which scores like unemployed (no points).
 */
export function employmentFrom(fields: { employmentStatus?: unknown; occupation?: unknown; employersName?: unknown }): Employment | undefined {
  const status = String(fields.employmentStatus ?? '').trim().toUpperCase();
  if (status) return /EMPLOY/.test(status) && !/UNEMPLOY/.test(status) ? 'EMPLOYED' : 'UNEMPLOYED';
  const occupation = String(fields.occupation ?? '').trim();
  if (occupation) return NOT_WORKING.test(occupation) ? 'UNEMPLOYED' : 'EMPLOYED';
  if (String(fields.employersName ?? '').trim()) return 'EMPLOYED';
  return undefined;
}

/**
 * The worked-out fields for a borrower's merged customer info. A field the data already has (a
 * provider's own uploaded "age" column, say) is kept as it is.
 */
export function customerScoringFields(data: Record<string, unknown>, today: Date): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  const age = ageFrom(data.dateOfBirth, today);
  if (data.age === undefined && age !== null) out.age = age;
  const tenure = wholeMonthsSince(data.accountOpeningDate, today);
  if (data.monthsSinceAccountOpening === undefined && tenure !== null) out.monthsSinceAccountOpening = tenure;
  const employment = employmentFrom(data);
  if (data.employment === undefined && employment) out.employment = employment;
  return out;
}
