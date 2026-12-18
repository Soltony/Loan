import prisma from './prisma';
import { getPhoneNumbersForAccount } from './account-utils';
import { parseStoredPayload } from './customer-data-api';
import { customerScoringFields } from './customer-scoring-fields';
import { lastLoanRepayment, repaymentHistory } from './credit-history';
import { getAsOfDate } from './date-utils';
import { STATEMENT_FIGURE_FIELDS, statementFiguresEnabled, statementScoringData } from './statement-figures';
import { loadStatementParameters } from './statement-parameters';
import { mergeProvisionedData, parameterPoints, toCamelCase, valueFor, type BorrowerScoring, type OtherField, type ProviderPoints } from './score-points';

/**
 * @fileOverview The points a borrower gets for each scoring field, for the Saved Statement Figures
 * card. Read-only.
 *
 * The eligibility check keeps its own copy of this (getBorrowerDataForScoring and calculateScore in
 * src/actions/eligibility.ts, which stays as it is): keep the two in step. The statement-figures
 * route compares this total with checkLoanEligibility's score and logs any difference.
 */

/** The customer-info and loan-history fields the card lists, whether or not a rule uses them. */
const OTHER_FIELDS: Omit<OtherField, 'key' | 'value'>[] = [
  { field: 'age', label: 'Age', about: 'Whole years, from the date of birth in customer info.' },
  { field: 'Gender', label: 'Gender', about: 'From customer info (T24).' },
  { field: 'MaritalStatus', label: 'Marital status', about: 'From customer info (T24).' },
  { field: 'monthsSinceAccountOpening', label: 'Months since account opening', about: 'Whole months since the account was opened.' },
  { field: 'employment', label: 'Employment', about: 'EMPLOYED or UNEMPLOYED: the T24 employment status, else the occupation, else the employer.' },
  { field: 'Occupation', label: 'Occupation', about: 'Free text from customer info (T24).' },
  { field: 'EmploymentStatus', label: 'Employment status (T24)', about: 'Sent by the data API; empty for many customers.' },
  { field: 'lastLoanRepayment', label: 'Last loan repayment', about: 'How the last loan on this platform was repaid: NO_ARREARS, NEW_CUSTOMER or WITH_ARREARS.' },
  { field: 'totalLoansCount', label: 'Loans taken', about: 'Loans on this platform, reversed ones left out. Loan cycles count these.' },
  { field: 'loansOnTime', label: 'Loans repaid on time (last 5)', about: 'Of the last 5 repaid loans, those repaid by the due date, early ones included.' },
  { field: 'loansLate', label: 'Loans repaid late (last 5)', about: 'Of the last 5 repaid loans, those repaid after the due date.' },
  { field: 'loansEarly', label: 'Loans repaid early (last 5)', about: 'Of the last 5 repaid loans, those repaid before the due date.' },
];

/** The data the eligibility check scores a borrower on for a provider, and the statement figures it may use. */
async function scoringData(borrowerId: string, providerId: string) {
  const today = getAsOfDate();
  const activeAccount = await prisma.phoneAccount.findFirst({
    where: { phoneNumber: borrowerId, isActive: true },
    select: { accountNumber: true },
  });
  const phones = await getPhoneNumbersForAccount(borrowerId);
  const ids = Array.from(new Set([...phones, activeAccount?.accountNumber].filter((v): v is string => Boolean(v && String(v).trim()))));
  const entries = await prisma.provisionedData.findMany({
    where: { borrowerId: { in: ids }, OR: [{ config: { name: 'ExternalCustomerInfo' } }, { config: { providerId } }] },
    select: { data: true },
    orderBy: { createdAt: 'desc' },
  });

  const data = mergeProvisionedData(borrowerId, entries.map((e) => String(e.data)));
  const statement: Record<string, unknown> = activeAccount?.accountNumber
    ? await statementScoringData(entries.map((e) => parseStoredPayload(String(e.data))), activeAccount.accountNumber)
    : {};
  for (const [key, value] of Object.entries(statement)) if (value != null) data[key] = value;
  Object.assign(data, customerScoringFields(data, today));

  const loans = await prisma.loan.findMany({
    where: { borrowerId: { in: phones } },
    select: {
      repaymentStatus: true,
      repaymentBehavior: true,
      disbursedDate: true,
      dueDate: true,
      installments: { select: { dueDate: true, amount: true, paidAmount: true, paidAt: true, status: true } },
    },
  });
  Object.assign(data, repaymentHistory(loans));
  data.lastLoanRepayment = lastLoanRepayment(loans, today);
  return { data, statement };
}

const shown = (v: unknown): string | number | null =>
  v === undefined || v === null || v === '' ? null : typeof v === 'number' || typeof v === 'string' ? v : String(v);

/**
 * The points each provider's approved scoring rules give the borrower, by field, and the
 * customer-info and loan-history fields with the values scoring reads.
 */
export async function borrowerScoring(borrowerId: string, providers: { id: string; name: string }[]): Promise<BorrowerScoring> {
  const statementFields = new Set<string>([...STATEMENT_FIGURE_FIELDS, ...(await loadStatementParameters()).map((d) => d.field)]);
  const cache = new Map<string, Awaited<ReturnType<typeof scoringData>>>();
  const dataFor = async (providerId: string) => {
    if (!cache.has(providerId)) cache.set(providerId, await scoringData(borrowerId, providerId));
    return cache.get(providerId)!;
  };

  const points: ProviderPoints[] = [];
  const ruleFields = new Map<string, string>();
  for (const provider of providers) {
    const parameters = await prisma.scoringParameter.findMany({ where: { providerId: provider.id }, include: { rules: true } });
    if (parameters.length === 0) continue;
    const { data, statement } = await dataFor(provider.id);
    for (const p of parameters) if (!ruleFields.has(toCamelCase(p.name))) ruleFields.set(toCamelCase(p.name), p.name);

    // As the eligibility check: no score while rules need statement figures it may not use.
    const fromStatement = parameters.flatMap((p) => (p.rules ?? []).map((r) => toCamelCase(r.field))).filter((f) => statementFields.has(f));
    const notScoredBecause =
      fromStatement.length === 0
        ? null
        : !statementFiguresEnabled()
          ? 'Statement fetching is switched off, so the eligibility check cannot score.'
          : fromStatement.some((f) => !(f in statement))
            ? 'The statement figures the rules need are missing or too old, so the eligibility check answers "still checking".'
            : null;
    points.push({ providerId: provider.id, providerName: provider.name, ...parameterPoints(data, parameters), notScoredBecause });
  }

  const valuesFrom = points[0]?.providerId ?? providers[0]?.id;
  const data = valuesFrom ? (await dataFor(valuesFrom)).data : {};
  const standard = new Set(OTHER_FIELDS.map((f) => toCamelCase(f.field)));
  const fields: OtherField[] = OTHER_FIELDS.map((f) => ({ ...f, key: toCamelCase(f.field), value: shown(valueFor(data, f.field)) }));
  // Fields the rules use that neither table lists: a provider's own uploaded columns.
  for (const [key, name] of ruleFields) {
    if (standard.has(key) || statementFields.has(key)) continue;
    fields.push({ key, field: name, label: name, about: "From the provider's own data.", value: shown(valueFor(data, name)) });
  }
  return { fields, providers: points };
}
