/**
 * Seeds the NIB Digital Lending loan limits on one scored product. Source: NIB-Digital Lending
 * Procedure, 6.4.2 "Maximum loan amount by loan cycle" and 6.4.3 "Maximum loan amount by score group
 * and loan cycle".
 *
 *   npx tsx prisma/seed-loan-cycle.ts --dry-run                       show the limits, write nothing
 *   npx tsx prisma/seed-loan-cycle.ts --product "<name or id>"        seed a product with no tiers/cycle yet
 *   npx tsx prisma/seed-loan-cycle.ts --product "<name>" --replace    replace its tiers and loan cycle
 *   other options: --provider "<name or id>" (default NIB BANK)
 *                  --metric TOTAL_COUNT | PAID_ON_TIME | PAID_EARLY | PAID_LATE (default TOTAL_COUNT)
 *
 * Reading of the procedure: a borrower's limit is the cycle's maximum (6.4.2) times their score group's
 * percentage for that cycle (6.4.3). Group A gets 35% of 2,000 = 700 Birr on a first loan and 100% of
 * 30,000 from the 10th. "Loan cycle" means the same in both tables: cycle 1 is the first loan, so the
 * cycle is the borrower's loan count (the metric) + 1, and "0 - 1" is the first loan. Where ranges touch
 * ("5 - 10", "10 +"), the boundary belongs to the range starting there, as in seed-scoring.ts.
 *
 * How the engine holds it (checkLoanEligibility in src/actions/eligibility.ts): limit = floor(tier amount
 * for the score x the cycle percentage of the borrower's grade). There is no per-cycle maximum, so 6.4.2
 * is folded into the percentages: one 30,000 tier for every score allowed to borrow (450, group C, and up;
 * lower scores are declined), cycle ranges split wherever either table changes (cycles 1, 2, 3, 4, 5-9,
 * 10+), and each cell = cycle maximum x group % / 30,000. Settings therefore shows group A's first cycle
 * as 2.3334%, not 35%. Every group and cycle is checked against the procedure before anything is written.
 *
 * Also raises the product's maximum loan to 30,000 when it is lower: it caps the offer, and Settings
 * rejects a tier above it. Like seed-scoring.ts this bypasses maker-checker, so it refuses while a change
 * to the product or its loan cycle awaits approval, and keeps existing tiers/cycle unless --replace.
 */
import { PrismaClient } from '@prisma/client';

type ScoreGroup = { group: string; minScore: number; allowLoans: boolean; percentages: number[] };

/** 6.4.2: maximum loan amount (ETB) from a loan cycle on; the last row is "5+". */
export const CYCLE_LIMITS: { fromCycle: number; limit: number }[] = [
  { fromCycle: 1, limit: 2_000 },
  { fromCycle: 2, limit: 4_000 },
  { fromCycle: 3, limit: 6_000 },
  { fromCycle: 4, limit: 10_000 },
  { fromCycle: 5, limit: 30_000 },
];

/** 6.4.3 columns and the loan cycle each starts at. */
export const GROUP_COLUMNS: { label: string; fromCycle: number }[] = [
  { label: '0 - 1', fromCycle: 1 },
  { label: '2 - 4', fromCycle: 2 },
  { label: '5 - 10', fromCycle: 5 },
  { label: '10 +', fromCycle: 10 },
];

/** 6.4.3 rows: minimum score, "Allow Loans", and the % of the cycle maximum per column. */
export const SCORE_GROUPS: ScoreGroup[] = [
  { group: 'A', minScore: 700, allowLoans: true, percentages: [35, 50, 75, 100] },
  { group: 'B', minScore: 600, allowLoans: true, percentages: [25, 40, 50, 75] },
  { group: 'C', minScore: 450, allowLoans: true, percentages: [15, 25, 35, 50] },
  { group: 'D', minScore: 300, allowLoans: false, percentages: [0, 0, 0, 0] },
];

const MAX_SCORE = 1000; // the scorecard is out of 1000 points
const METRICS = ['TOTAL_COUNT', 'PAID_ON_TIME', 'PAID_EARLY', 'PAID_LATE'] as const;

/** The last row starting at or before `cycle`. */
function rowFor<T extends { fromCycle: number }>(rows: T[], cycle: number): T {
  const matching = rows.filter((r) => r.fromCycle <= cycle);
  return matching[matching.length - 1];
}

/** What the procedure lets `group` borrow on loan cycle `cycle`. */
export function procedureLimit(group: ScoreGroup, cycle: number): number {
  if (!group.allowLoans) return 0;
  const column = GROUP_COLUMNS.indexOf(rowFor(GROUP_COLUMNS, cycle));
  return (rowFor(CYCLE_LIMITS, cycle).limit * group.percentages[column]) / 100;
}

/** The one tier: the highest cycle maximum, for every score allowed to borrow. */
export const TIER = {
  fromScore: Math.min(...SCORE_GROUPS.filter((g) => g.allowLoans).map((g) => g.minScore)),
  toScore: MAX_SCORE,
  loanAmount: Math.max(...CYCLE_LIMITS.map((c) => c.limit)),
};

// Cycles where either table changes: 1, 2, 3, 4, 5, 10.
const cycleStarts = [...new Set([...CYCLE_LIMITS, ...GROUP_COLUMNS].map((r) => r.fromCycle))].sort((a, b) => a - b);

/** The engine's ranges are loan counts (the metric), so cycle n is count n - 1. The last one is open-ended. */
export const CYCLE_RANGES = cycleStarts.map((from, i) => {
  const to = i + 1 < cycleStarts.length ? cycleStarts[i + 1] - 1 : null;
  return {
    label: to === null ? `Cycle ${from}+` : to === from ? `Cycle ${from}` : `Cycle ${from}-${to}`,
    min: from - 1,
    max: to === null ? 999 : to - 1,
  };
});

/** The engine's amount for a tier and a cycle percentage. */
const engineAmount = (tierAmount: number, pct: number) => Math.floor(tierAmount * Math.max(0, Math.min(1, pct / 100)));

/** The smallest percentage, to 4 decimals, the engine turns into exactly `amount` of the tier. */
function percentFor(amount: number): number {
  if (amount <= 0) return 0;
  let pct = Math.ceil((amount / TIER.loanAmount) * 100 * 10_000 - 1e-6) / 10_000;
  while (engineAmount(TIER.loanAmount, pct) < amount) pct = Math.round(pct * 10_000 + 1) / 10_000;
  return pct;
}

/** The grade rows as stored on LoanCycleConfig.grades. */
export const GRADES = SCORE_GROUPS.map((g) => ({
  label: g.group,
  minScore: g.minScore,
  percentages: CYCLE_RANGES.map((r) => percentFor(procedureLimit(g, r.min + 1))),
}));

/** The limit checkLoanEligibility gives a score and loan count with these tiers and cycles (no outstanding loans). */
export function engineLimit(score: number, loanCount: number): number {
  const tierAmount = score >= TIER.fromScore && score <= TIER.toScore ? TIER.loanAmount : 0;
  if (tierAmount <= 0) return 0;
  let idx = -1;
  CYCLE_RANGES.forEach((r, i) => {
    if (loanCount >= r.min) idx = i;
  });
  if (idx === -1) idx = 0;
  const sorted = [...GRADES].sort((a, b) => b.minScore - a.minScore);
  const grade = sorted.find((g) => score >= g.minScore) ?? sorted[sorted.length - 1];
  const pct = grade.percentages[Math.max(0, Math.min(grade.percentages.length - 1, idx))];
  return Math.min(tierAmount, engineAmount(tierAmount, pct));
}

/** Every group's lowest and highest score on cycles 1-15 against the procedure, plus scores below every group. */
export function mismatches(): string[] {
  const problems: string[] = [];
  const byScore = [...SCORE_GROUPS].sort((a, b) => b.minScore - a.minScore);
  byScore.forEach((g, i) => {
    const top = i === 0 ? MAX_SCORE : byScore[i - 1].minScore - 1;
    for (const score of [g.minScore, top]) {
      for (let cycle = 1; cycle <= 15; cycle++) {
        const want = procedureLimit(g, cycle);
        const got = engineLimit(score, cycle - 1);
        if (got !== want) problems.push(`Group ${g.group}, score ${score}, cycle ${cycle}: engine ${got}, procedure ${want}.`);
      }
    }
  });
  const lowest = byScore[byScore.length - 1].minScore;
  for (const score of [0, lowest - 1]) {
    if (engineLimit(score, 0) !== 0) problems.push(`Score ${score} is below every group but would get ${engineLimit(score, 0)}.`);
  }
  return problems;
}

function argValue(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

const birr = (n: number) => n.toLocaleString('en-US');
const pad = (s: string | number, n: number) => String(s).padStart(n);

function printPlan() {
  console.log(`\nLimit by score group and loan cycle (ETB), as the procedure gives it and the engine will compute it:`);
  console.log(`  ${'Group'.padEnd(18)}${CYCLE_RANGES.map((r) => pad(r.label, 12)).join('')}`);
  for (const g of SCORE_GROUPS) {
    const name = `${g.group} (${g.minScore}+)${g.allowLoans ? '' : ' no loans'}`;
    console.log(`  ${name.padEnd(18)}${CYCLE_RANGES.map((r) => pad(birr(engineLimit(g.minScore, r.min)), 12)).join('')}`);
  }
  console.log(`  Below ${TIER.fromScore}: declined ("score does not meet the minimum requirement").`);

  console.log(`\nWhat Settings > product > Loan cycle will show (% of the ${birr(TIER.loanAmount)} tier):`);
  const countLabel = (r: { min: number; max: number }) => (r.max === 999 ? `${r.min}+` : r.max === r.min ? `${r.min}` : `${r.min}-${r.max}`);
  console.log(`  ${'Grade'.padEnd(18)}${CYCLE_RANGES.map((r) => pad(`${countLabel(r)} loans`, 12)).join('')}`);
  for (const g of GRADES) {
    console.log(`  ${`${g.label} (min ${g.minScore})`.padEnd(18)}${g.percentages.map((p) => pad(p, 12)).join('')}`);
  }
  console.log(`  Tier: score ${TIER.fromScore}-${TIER.toScore} -> ${birr(TIER.loanAmount)}`);
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const replace = args.includes('--replace');
  const providerArg = argValue(args, '--provider') ?? 'NIB BANK';
  const productArg = argValue(args, '--product');
  const metric = (argValue(args, '--metric') ?? 'TOTAL_COUNT').toUpperCase();
  if (!(METRICS as readonly string[]).includes(metric)) throw new Error(`--metric must be one of ${METRICS.join(', ')}.`);

  const problems = mismatches();
  if (problems.length > 0) throw new Error(`The engine would not give the procedure's limits:\n  ${problems.join('\n  ')}`);

  const prisma = new PrismaClient();
  try {
    const providers = await prisma.loanProvider.findMany({
      where: { OR: [{ id: providerArg }, { name: providerArg }] },
      select: { id: true, name: true },
    });
    if (providers.length !== 1) {
      const all = await prisma.loanProvider.findMany({ select: { name: true } });
      throw new Error(`No single provider matches "${providerArg}". Pass --provider with one of: ${all.map((p) => `"${p.name}"`).join(', ')}.`);
    }
    const provider = providers[0];

    const products = await prisma.loanProduct.findMany({
      where: { providerId: provider.id },
      select: { id: true, name: true, isSalaryAdvance: true, minLoan: true, maxLoan: true, status: true },
    });
    const scored = products.filter((p) => !p.isSalaryAdvance);
    const product = productArg
      ? products.find((p) => p.id === productArg || p.name === productArg)
      : scored.length === 1
        ? scored[0]
        : undefined;
    if (!product) {
      throw new Error(
        `${productArg ? `No ${provider.name} product matches "${productArg}"` : `${provider.name} has ${scored.length} scored products`}. ` +
          `Pass --product with one of: ${scored.map((p) => `"${p.name}"`).join(', ') || '(none)'}.`
      );
    }
    if (product.isSalaryAdvance) {
      throw new Error(`"${product.name}" is a salary advance: its limit comes from the salary list, not the score, so tiers and loan cycles do not apply.`);
    }

    console.log(`Provider: ${provider.name}. Product: ${product.name} (${product.id}, ${product.status}).`);
    console.log(`Loan cycle = ${metric} + 1, so the ranges are counts of earlier loans.`);
    printPlan();

    const raiseMaxLoan = product.maxLoan != null && product.maxLoan > 0 && product.maxLoan < TIER.loanAmount;
    if (raiseMaxLoan) console.log(`\nProduct maximum loan: ${birr(product.maxLoan!)} -> ${birr(TIER.loanAmount)}.`);
    const smallest = Math.min(...GRADES.flatMap((g) => g.percentages).filter((p) => p > 0).map((p) => engineAmount(TIER.loanAmount, p)));
    if (product.minLoan != null && product.minLoan > smallest) {
      console.log(`Warning: the product minimum loan (${birr(product.minLoan)}) is above the smallest limit (${birr(smallest)}); those borrowers cannot take a loan.`);
    }

    const pending = await prisma.pendingChange.count({
      where: { status: 'PENDING', entityId: product.id, entityType: { in: ['LoanProduct', 'LoanCycleConfig'] } },
    });
    if (pending > 0) {
      console.error(`\nNothing written: a change to "${product.name}" or its loan cycle awaits approval. Approve or reject it first.`);
      process.exitCode = 1;
      return;
    }

    const [tiers, cycle] = await Promise.all([
      prisma.loanAmountTier.findMany({ where: { productId: product.id }, orderBy: { fromScore: 'asc' } }),
      prisma.loanCycleConfig.findUnique({ where: { productId: product.id } }),
    ]);
    if ((tiers.length > 0 || cycle) && !replace) {
      console.error(
        `\nNothing written: "${product.name}" already has ` +
          [
            tiers.length ? `tiers ${tiers.map((t) => `${t.fromScore}-${t.toScore}: ${birr(t.loanAmount)}`).join(', ')}` : '',
            cycle ? `a loan cycle (${cycle.metric})` : '',
          ].filter(Boolean).join(' and ') +
          '. Re-run with --replace to replace them.'
      );
      process.exitCode = 1;
      return;
    }

    if (dryRun) {
      console.log(`\nDry run: nothing written.${tiers.length || cycle ? ' --replace would replace the current tiers and loan cycle.' : ''}`);
      return;
    }

    await prisma.$transaction(
      async (tx) => {
        await tx.loanAmountTier.deleteMany({ where: { productId: product.id } });
        await tx.loanAmountTier.create({ data: { productId: product.id, ...TIER } });
        const config = {
          metric,
          enabled: true,
          cycleRanges: JSON.stringify(CYCLE_RANGES),
          grades: JSON.stringify(GRADES),
          cycles: null,
        };
        await tx.loanCycleConfig.upsert({
          where: { productId: product.id },
          create: { productId: product.id, ...config },
          update: config,
        });
        if (raiseMaxLoan) await tx.loanProduct.update({ where: { id: product.id }, data: { maxLoan: TIER.loanAmount } });
      },
      { timeout: 60_000 }
    );

    console.log(
      `\nSeeded "${product.name}": 1 tier, ${CYCLE_RANGES.length} cycle ranges, ${GRADES.length} grades` +
        `${raiseMaxLoan ? `, maximum loan ${birr(TIER.loanAmount)}` : ''}${tiers.length || cycle ? ' (replaced the previous ones)' : ''}.`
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
