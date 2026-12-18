/**
 * Seeds the NIB Digital Lending credit scorecard as Scoring Engine parameters for one provider.
 * Source: NIB-Digital Lending Procedure, 6.4 "Parameters Weight" and 6.4.1 "Detail Parameter Score".
 *
 *   npx tsx prisma/seed-scoring.ts --dry-run                 show what would be written, write nothing
 *   npx tsx prisma/seed-scoring.ts                           seed "NIB BANK" if it has no scorecard yet
 *   npx tsx prisma/seed-scoring.ts --replace                 replace the provider's current scorecard
 *   npx tsx prisma/seed-scoring.ts --provider "<name or id>"
 *
 * Points: the procedure's scorecard is out of 1000, so a parameter's weight is its weight % x 10
 * (Age 3% -> 30 points) and each rule scores the points in the detail table. Per parameter the engine
 * takes the best matching rule, capped at the weight (calculateScore in src/actions/eligibility.ts).
 *
 * Bands: the procedure prints touching ranges ("1 - 3", "3 - 5", "7 +"). A boundary value belongs to
 * the band that starts there: 3 bill payments is "3 - 5". Rising bands are ">=" thresholds and falling
 * ones "<" thresholds, so with best-match every value lands in exactly its band, and averages between
 * printed ends (50.5 Birr) never fall into a gap.
 *
 * Writes what an approved Scoring Engine change writes (ScoringRules in /api/approvals): a version in
 * ScoringConfigurationHistory and the provider's parameters replaced, in one transaction. It bypasses
 * maker-checker, so it refuses while a scoring change awaits approval and leaves an existing scorecard
 * alone unless --replace is given.
 */
import { PrismaClient } from '@prisma/client';

type Condition = '>' | '<' | '>=' | '<=' | '==' | '!=' | 'between';

type RuleSpec = {
  condition: Condition;
  value: string;
  score: number;
  /** The band as the procedure prints it. */
  band: string;
};

type ParameterSpec = {
  /** No. in the detail table (6.4.1). */
  no: number;
  /** The procedure's wording. */
  characteristic: string;
  /** The scoring field: the parameter's name and every rule's field, as the Scoring Engine stores them. */
  field: string;
  /** Max points: weight % x 10. */
  weight: number;
  /**
   * statement: a built-in statement figure (src/lib/statement-figures.ts).
   * derived: worked out by scoring itself, from customer info (src/lib/customer-scoring-fields.ts)
   *   or from loans on this platform (lastLoanRepayment in src/lib/credit-history.ts).
   * customer-info: a data provisioning column; seeded only when the provider has that column.
   */
  source: 'statement' | 'derived' | 'customer-info';
  rules: RuleSpec[];
  note?: string;
};

const rule = (condition: Condition, value: string | number, score: number, band: string): RuleSpec => ({
  condition,
  value: String(value),
  score,
  band,
});

/**
 * The parameters with a field to read today, in the procedure's order. Weights total 910 of the
 * procedure's 1000 and the highest possible score is 895 (Gender and average balance cannot reach
 * their weight), so every score group in 6.4.3 is reachable.
 */
export const SCORING_PARAMETERS: ParameterSpec[] = [
  {
    no: 1,
    characteristic: 'Age',
    field: 'age',
    weight: 30,
    source: 'derived',
    rules: [
      rule('<', 20, 0, '< 20'),
      rule('between', '20-26', 10, '20 - 26'),
      rule('between', '27-45', 30, '27 - 45'),
      rule('between', '46-65', 20, '46 - 65'),
      rule('>', 65, 0, '> 65'),
    ],
    note: 'Whole years from customer info DateOfBirth (T24 DATE_OF_BIRTH); placeholder dates before 1900 score 0.',
  },
  {
    no: 2,
    characteristic: 'Gender',
    field: 'Gender',
    weight: 20,
    source: 'customer-info',
    rules: [rule('==', 'MALE', 5, 'Male'), rule('==', 'FEMALE', 15, 'Female')],
    note: 'Weight is 2% (20 points) but the best band scores 15, as in the procedure.',
  },
  {
    no: 3,
    characteristic: 'Marital status',
    field: 'MaritalStatus',
    weight: 20,
    source: 'customer-info',
    rules: [rule('==', 'SINGLE', 10, 'Single'), rule('==', 'MARRIED', 20, 'Married'), rule('==', 'DIVORCED', 0, 'Divorced')],
    note: 'OTHER, PARTNER, WIDOWED and empty values match no band and score 0.',
  },
  {
    no: 4,
    characteristic: 'Time since account opening (months)',
    field: 'monthsSinceAccountOpening',
    weight: 20,
    source: 'derived',
    rules: [rule('<', 6, 0, '0 - 6'), rule('>=', 6, 10, '6 - 12'), rule('>=', 12, 20, '12 +')],
    note: 'Whole months from customer info AccountOpeningDate (FBNK_ACCOUNT.OPENINGDATE) of the active account.',
  },
  {
    no: 6,
    characteristic: 'Occupation (employed / unemployed)',
    field: 'employment',
    weight: 30,
    source: 'derived',
    rules: [rule('==', 'EMPLOYED', 30, 'Employed'), rule('==', 'UNEMPLOYED', 0, 'Unemployed')],
    note:
      'From T24 EMPLOYMENT_STATUS when the data API sends it (EmploymentStatus), else the free-text ' +
      'Occupation, else an employer name. Students, retired and job seekers are unemployed (bank, 2026-11-22).',
  },
  {
    no: 8,
    characteristic: 'Time at e-birr (months)',
    field: 'monthsAtEbirr',
    weight: 40,
    source: 'statement',
    rules: [rule('<', 6, 0, '0 - 6'), rule('>=', 6, 20, '6 - 12'), rule('>=', 12, 40, '12 +')],
    note:
      'Whole months since the first e-birr transaction in the statement; Telebirr does not count (bank, ' +
      '2026-11-22). The wallet opening date is only in Kaafi\'s system, and the statement is 6 months by ' +
      'default, so "12 +" needs a 12-month statement or the first-transfer date from ODS2.F_EB_NIB_KAAFI_LOG.',
  },
  {
    no: 10,
    characteristic: 'Number of transactions (excluding cash out, cash in below 50 Birr, last 6 months)',
    field: 'txCountRelevant',
    weight: 70,
    source: 'statement',
    rules: [
      rule('<', 10, 0, '0 - 10'),
      rule('>=', 10, 30, '10 - 20'),
      rule('>=', 20, 50, '20 - 30'),
      rule('>=', 30, 70, '30 +'),
    ],
    note:
      'Money in of 50 or more plus money out, without cash withdrawals and what the bank books (tax, charges, ' +
      'loan repayments), in total over the 6 months; the bands are for the 6 months (bank, 2026-11-22).',
  },
  {
    no: 11,
    characteristic: 'Number of bill payments (total last 6 months)',
    field: 'billPaymentsCount',
    weight: 110,
    source: 'statement',
    rules: [
      rule('<', 1, 0, '0'),
      rule('>=', 1, 20, '1 - 3'),
      rule('>=', 3, 50, '3 - 5'),
      rule('>=', 5, 80, '5 - 7'),
      rule('>=', 7, 110, '7 +'),
    ],
  },
  {
    no: 12,
    characteristic: 'Monthly average deposit (except extreme values)',
    field: 'avgMonthlyDeposit',
    weight: 100,
    source: 'statement',
    rules: [
      rule('<=', 50, 0, '0 - 50'),
      rule('>', 50, 20, '51 - 500'),
      rule('>=', 500, 40, '500 - 2500'),
      rule('>=', 2500, 60, '2500 - 5000'),
      rule('>=', 5000, 80, '5000 - 15000'),
      rule('>=', 15000, 100, '15000 +'),
    ],
  },
  {
    no: 13,
    characteristic: 'Number of unique deposit sources (average last 6 months)',
    field: 'avgUniqueDepositSources',
    weight: 70,
    source: 'statement',
    rules: [
      rule('<', 1, 0, '0 - 1'),
      rule('>=', 1, 10, '1 - 2'),
      rule('>=', 2, 30, '2 - 3'),
      rule('>=', 3, 40, '3 - 4'),
      rule('>=', 4, 50, '4 - 5'),
      rule('>=', 5, 70, '5 +'),
    ],
    note: 'Kinds of deposit per month (cash in, salary, transfer within NIB, other bank, Telebirr, e-birr, IMT, merchant/QR), as 6.4 lists them.',
  },
  {
    no: 14,
    characteristic: 'Number of NIB Tera Online services used',
    field: 'teraOnlineServicesUsed',
    weight: 80,
    source: 'statement',
    rules: [rule('<', 1, 0, '0 - 1'), rule('>=', 1, 20, '1 - 2'), rule('>=', 2, 40, '2 - 5'), rule('>=', 5, 80, '5 +')],
    note:
      'Services the account paid out through in the 6-month statement (transfers, Telebirr, e-birr, ' +
      'airtime, bills, QR/merchant, flights, ECX), as the bank confirmed on 2026-11-22.',
  },
  {
    no: 15,
    characteristic: 'Number of average monthly airtime top-ups (last 6 months)',
    field: 'avgMonthlyAirtimeCount',
    weight: 40,
    source: 'statement',
    rules: [
      rule('<', 7, 0, '0 - 7'),
      rule('>=', 7, 10, '7 - 15'),
      rule('>=', 15, 20, '15 - 23'),
      rule('>=', 23, 30, '23 - 31'),
      rule('>=', 31, 40, '31 +'),
    ],
  },
  {
    no: 16,
    characteristic: 'Value of average monthly airtime top-ups (last 6 months)',
    field: 'avgMonthlyAirtimeValue',
    weight: 70,
    source: 'statement',
    rules: [
      rule('<', 20, 0, '0 - 20'),
      rule('>=', 20, 10, '20 - 40'),
      rule('>=', 40, 20, '40 - 60'),
      rule('>=', 60, 30, '60 - 80'),
      rule('>=', 80, 50, '80 - 100'),
      rule('>=', 100, 70, '100 +'),
    ],
  },
  {
    no: 17,
    characteristic: 'Withdrawal ratio from deposits (last 6 months)',
    field: 'withdrawalToDepositRatio',
    weight: 50,
    source: 'statement',
    rules: [rule('<', 0.5, 50, '0 - 0.5'), rule('<', 0.75, 20, '0.5 - 0.75'), rule('>=', 0.75, 0, '0.75 +')],
    note: 'The ratio is empty when there was no income in the months, which scores 0.',
  },
  {
    no: 18,
    characteristic: 'Average account balance (last 6 months excluding extreme values)',
    field: 'avgBalance',
    weight: 70,
    source: 'statement',
    rules: [
      rule('<', 500, 0, '0 - 500'),
      rule('>=', 500, 20, '500 - 1000'),
      rule('>=', 1000, 40, '1000 - 5000'),
      rule('>=', 5000, 60, '5000 +'),
    ],
    note:
      'Weight is 7% (70 points) but the best band scores 60, as in the procedure. Needs ' +
      'STATEMENT_OPENING_BALANCE=true (set in production); without it the balance is not calculated and scores 0.',
  },
  {
    no: 19,
    characteristic: 'Loan repayment history (last loan)',
    field: 'lastLoanRepayment',
    weight: 90,
    source: 'derived',
    rules: [
      rule('==', 'NO_ARREARS', 90, 'No arrears'),
      rule('==', 'NEW_CUSTOMER', 50, 'New customer'),
      rule('==', 'WITH_ARREARS', 0, 'With arrears'),
    ],
    note:
      'From loans taken and repaid on this platform only (bank, 2026-11-22): arrears = a loan overdue now, ' +
      'or the last repaid loan (or one of its installments) paid after its due date.',
  },
];

/**
 * In the procedure but not seeded: no data source has these fields (checked against the ODS
 * catalog read on 13 Nov 2026, 1,670 tables), and the Scoring Engine rejects a parameter on a field
 * it does not know. Weights total 90. Move one into SCORING_PARAMETERS once its field exists (field
 * names here are proposals).
 */
export const PARAMETERS_WITHOUT_DATA: (ParameterSpec & { missing: string })[] = [
  {
    no: 5,
    characteristic: 'Educational status',
    field: 'EducationalStatus',
    weight: 20,
    source: 'customer-info',
    rules: [rule('==', 'PRIMARY', 0, 'Primary'), rule('==', 'SECONDARY', 10, 'Secondary'), rule('==', 'GRADUATE', 20, 'Graduate')],
    missing: 'No ODS table has an education column (FBNK_CUSTOMER has none of its 233 columns).',
  },
  {
    no: 7,
    characteristic: 'Number of dependents (a count, not yes/no: bank, 2026-11-22)',
    field: 'NumberOfDependents',
    weight: 30,
    source: 'customer-info',
    rules: [rule('<', 1, 30, '0 - 1'), rule('<', 3, 20, '1 - 3'), rule('<', 5, 10, '3 - 5'), rule('>=', 5, 0, '5 +')],
    missing: 'FBNK_CUSTOMER.NO_OF_DEPENDENTS exists but holds one value for all 4.2M customers: it is not captured.',
  },
  {
    no: 9,
    characteristic: 'Customer trust level',
    field: 'CustomerTrustLevel',
    weight: 40,
    source: 'customer-info',
    rules: [rule('==', 1, 0, 'Level 1'), rule('==', 2, 30, 'Level 2'), rule('==', 3, 40, 'Level 3')],
    missing: 'The NIB Tera Online KYC level is in no ODS table; it has to come from the Tera Online platform.',
  },
];

/** Score groups from 6.4.3 (minimum score). Applied through products' tiers/loan cycles, not seeded here. */
const SCORE_GROUPS: [string, number][] = [['A', 700], ['B', 600], ['C', 450], ['D (no loans)', 300]];

const bestScore = (p: ParameterSpec) => Math.min(p.weight, Math.max(0, ...p.rules.map((r) => r.score)));

/** The checks the Scoring Engine makes before a change can be submitted (draftProblems). */
function problemsIn(parameters: ParameterSpec[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const p of parameters) {
    if (seen.has(p.field.toLowerCase())) problems.push(`${p.field}: used more than once.`);
    seen.add(p.field.toLowerCase());
    if (!Number.isInteger(p.weight) || p.weight <= 0) problems.push(`${p.field}: weight must be a whole number above 0.`);
    if (p.rules.length === 0) problems.push(`${p.field}: no rules.`);
    for (const r of p.rules) {
      const isNum = (v: string) => v.trim() !== '' && !isNaN(Number(v));
      if (r.condition === 'between') {
        const [min = '', max = '', extra] = r.value.split('-');
        if (extra !== undefined || !isNum(min) || !isNum(max) || Number(min) >= Number(max)) {
          problems.push(`${p.field} ${r.band}: range must be "min-max" with min below max.`);
        }
      } else if (['>', '<', '>=', '<='].includes(r.condition) && !isNum(r.value)) {
        problems.push(`${p.field} ${r.band}: "${r.condition}" needs a number.`);
      } else if (!r.value.trim()) {
        problems.push(`${p.field} ${r.band}: empty value.`);
      }
      if (!Number.isInteger(r.score) || r.score < 0 || r.score > p.weight) {
        problems.push(`${p.field} ${r.band}: score ${r.score} must be a whole number from 0 to the weight ${p.weight}.`);
      }
    }
  }
  return problems;
}

function argValue(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function printParameters(title: string, parameters: ParameterSpec[]) {
  console.log(`\n${title}`);
  for (const p of parameters) {
    console.log(`  ${String(p.no).padStart(2)}. ${p.field} - weight ${p.weight}, best ${bestScore(p)}  (${p.characteristic})`);
    for (const r of p.rules) {
      const test = r.condition === 'between' ? `between ${r.value.replace('-', ' and ')}` : `${r.condition} ${r.value}`;
      console.log(`        ${r.band.padEnd(14)} ${test.padEnd(22)} -> ${r.score}`);
    }
  }
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const replace = args.includes('--replace');
  const providerArg = argValue(args, '--provider') ?? 'NIB BANK';

  const problems = problemsIn([...SCORING_PARAMETERS, ...PARAMETERS_WITHOUT_DATA]);
  if (problems.length > 0) throw new Error(`Scorecard definition problems:\n  ${problems.join('\n  ')}`);

  const prisma = new PrismaClient();
  try {
    const providers = await prisma.loanProvider.findMany({
      where: { OR: [{ id: providerArg }, { name: providerArg }] },
      select: { id: true, name: true },
    });
    if (providers.length !== 1) {
      const all = await prisma.loanProvider.findMany({ select: { name: true } });
      throw new Error(
        `${providers.length === 0 ? 'No' : 'More than one'} provider matches "${providerArg}". ` +
          `Pass --provider with one of: ${all.map((p) => `"${p.name}"`).join(', ')}.`
      );
    }
    const provider = providers[0];

    // A customer-info parameter needs that column in one of the provider's data provisioning configs,
    // the list the Scoring Engine offers as fields (/api/settings/custom-parameters).
    const configs = await prisma.dataProvisioningConfig.findMany({
      where: { providerId: provider.id },
      select: { columns: true },
    });
    const columns = new Set<string>();
    for (const c of configs) {
      try {
        for (const col of JSON.parse(String(c.columns)) as { name: string }[]) columns.add(col.name);
      } catch {
        // an unreadable column list offers no fields
      }
    }
    const toSeed = SCORING_PARAMETERS.filter((p) => p.source !== 'customer-info' || columns.has(p.field));
    const noColumn = SCORING_PARAMETERS.filter((p) => !toSeed.includes(p));

    console.log(`Provider: ${provider.name} (${provider.id})`);
    printParameters('Parameters to seed:', toSeed);
    for (const p of noColumn) {
      console.log(`  Skipped ${p.field}: ${provider.name} has no data provisioning column "${p.field}".`);
    }
    console.log('\nIn the procedure but not seeded (no field yet):');
    for (const p of PARAMETERS_WITHOUT_DATA) console.log(`  ${String(p.no).padStart(2)}. ${p.characteristic} (${p.weight}): ${p.missing}`);
    for (const p of toSeed.filter((x) => x.note)) console.log(`  Note, ${p.field}: ${p.note}`);

    const weightTotal = toSeed.reduce((s, p) => s + p.weight, 0);
    const maxScore = toSeed.reduce((s, p) => s + bestScore(p), 0);
    console.log(`\nWeights seeded: ${weightTotal} of 1000. Highest possible score: ${maxScore}.`);
    const unreachable = SCORE_GROUPS.filter(([, min]) => min > maxScore).map(([g, min]) => `${g} (${min})`);
    if (unreachable.length > 0) console.log(`Score groups out of reach with these parameters: ${unreachable.join(', ')}.`);

    const pending = await prisma.pendingChange.count({
      where: { entityType: 'ScoringRules', entityId: provider.id, status: 'PENDING' },
    });
    if (pending > 0) {
      console.error(`\nNothing written: ${provider.name} has a scoring change awaiting approval. Approve or reject it first.`);
      process.exitCode = 1;
      return;
    }

    const existing = await prisma.scoringParameter.findMany({
      where: { providerId: provider.id },
      select: { name: true, weight: true },
    });
    if (existing.length > 0 && !replace) {
      console.error(
        `\nNothing written: ${provider.name} already has ${existing.length} scoring parameter(s) ` +
          `(${existing.map((p) => `${p.name} ${p.weight}`).join(', ')}). Re-run with --replace to replace them.`
      );
      process.exitCode = 1;
      return;
    }

    if (dryRun) {
      console.log(`\nDry run: nothing written.${existing.length ? ` --replace would remove ${existing.length} parameter(s).` : ''}`);
      return;
    }

    const created = await prisma.$transaction(
      async (tx) => {
        await tx.scoringParameter.deleteMany({ where: { providerId: provider.id } });
        const rows = [];
        for (const p of toSeed) {
          rows.push(
            await tx.scoringParameter.create({
              data: {
                providerId: provider.id,
                name: p.field,
                weight: p.weight,
                rules: {
                  create: p.rules.map((r) => ({ field: p.field, condition: r.condition, value: r.value, score: r.score })),
                },
              },
              include: { rules: true },
            })
          );
        }
        // The version the Scoring Engine lists under history, in the shape it restores from.
        await tx.scoringConfigurationHistory.create({
          data: { providerId: provider.id, parameters: JSON.stringify(rows) },
        });
        return rows;
      },
      { timeout: 60_000 }
    );

    console.log(
      `\nSeeded ${created.length} parameters with ${created.reduce((s, p) => s + p.rules.length, 0)} rules for ${provider.name}` +
        `${existing.length ? `, replacing ${existing.length}` : ''}.`
    );
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
