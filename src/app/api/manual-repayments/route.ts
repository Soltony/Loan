/**
 * GET  /api/manual-repayments  — the Manual Repayment / Pending Approval /
 *                                Rejected & Reversed reports (BRD 3.9).
 * POST /api/manual-repayments  — a Maker records a repayment (BRD 3.4, 3.5).
 *
 * A POST only ever creates a PENDING_APPROVAL row. Nothing reaches the loan until
 * a Checker approves it in `[id]/decision`.
 */

import { NextRequest, NextResponse } from 'next/server';
import { z, ZodError } from 'zod';
import { Prisma } from '@prisma/client';
import prisma from '@/lib/prisma';
import { getUserFromSession } from '@/lib/user';
import { createAuditLog } from '@/lib/audit-log';
import { parseDayEnd, parseDayStart } from '@/lib/date-utils';
import { handleApiError, validationErrorResponse } from '@/lib/error-utils';
import { resolveBranchBorrowerIdsForUser } from '@/lib/branch-filter';
import { MANUAL_REPAYMENT_STATUSES, PAYMENT_SOURCES } from '@/lib/manual-repayment';
import {
  attachmentColumns,
  attachmentSchema,
  checkRepaymentEntry,
  repaymentFieldsSchema,
} from '@/lib/manual-repayment-entry';
import {
  MANUAL_REPAYMENT_INCLUDE,
  emptyStatusSummary,
  serializeManualRepayment,
} from '@/lib/manual-repayment-serialize';
import {
  canEnterRepayment,
  canViewRepayments,
  requestActorContext,
} from '@/lib/manual-repayment-access';

const DEFAULT_PAGE_SIZE = 20;

const entrySchema = repaymentFieldsSchema.extend({
  loanId: z.string().min(1),
  attachment: attachmentSchema.optional().nullable(),
});

// --------------------------------------
// Reports / listing
// --------------------------------------

export async function GET(req: NextRequest) {
  const user = await getUserFromSession();
  if (!user || !canViewRepayments(user)) {
    return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  }

  const params = new URL(req.url).searchParams;
  const page = Math.max(1, parseInt(params.get('page') || '1', 10));
  const limit = Math.min(
    500,
    Math.max(1, parseInt(params.get('limit') || String(DEFAULT_PAGE_SIZE), 10)),
  );
  const statuses = (params.get('status') || '')
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter((s) => (MANUAL_REPAYMENT_STATUSES as readonly string[]).includes(s));
  const source = params.get('paymentSource')?.trim().toUpperCase();
  const makerId = params.get('makerId')?.trim();
  const search = params.get('search')?.trim();
  const from = parseDayStart(params.get('from'));
  const to = parseDayEnd(params.get('to'));

  try {
    const where: Prisma.ManualRepaymentWhereInput = {};
    if (statuses.length) where.status = { in: statuses };
    if (source && (PAYMENT_SOURCES as readonly string[]).includes(source)) {
      where.paymentSource = source;
    }
    if (makerId) where.makerId = makerId;
    if (from || to) {
      where.paymentDate = {};
      if (from) where.paymentDate.gte = from;
      if (to) where.paymentDate.lte = to;
    }
    if (search) {
      where.OR = [
        { referenceNumber: { contains: search } },
        { loanId: { contains: search } },
        { borrowerId: { contains: search } },
      ];
    }

    // Branch and District users only see their own branches' repayments.
    const branchBorrowerIds = await resolveBranchBorrowerIdsForUser(user);
    if (branchBorrowerIds !== null) {
      if (branchBorrowerIds.length === 0) {
        return NextResponse.json({
          page,
          limit,
          total: 0,
          totalPages: 0,
          rows: [],
          summary: emptyStatusSummary(),
        });
      }
      where.borrowerId = { in: branchBorrowerIds };
    }

    const [total, rows, grouped] = await Promise.all([
      prisma.manualRepayment.count({ where }),
      prisma.manualRepayment.findMany({
        where,
        include: MANUAL_REPAYMENT_INCLUDE,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.manualRepayment.groupBy({
        by: ['status'],
        where,
        _count: { _all: true },
        _sum: { amount: true },
      }),
    ]);

    const summary = emptyStatusSummary();
    for (const g of grouped) {
      summary[g.status] = { count: g._count._all, amount: g._sum.amount ?? 0 };
    }

    return NextResponse.json({
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
      rows: rows.map(serializeManualRepayment),
      summary,
    });
  } catch (error) {
    return handleApiError(error, { operation: 'GET /api/manual-repayments' });
  }
}

// --------------------------------------
// Entry
// --------------------------------------

export async function POST(req: NextRequest) {
  const user = await getUserFromSession();
  if (!user || !canEnterRepayment(user)) {
    return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  }

  const { ipAddress, userAgent } = requestActorContext(req);

  try {
    const body = entrySchema.parse(await req.json());
    const checked = await checkRepaymentEntry(user, {
      loanId: body.loanId,
      fields: body,
      hasAttachment: !!body.attachment,
    });
    if (!checked.ok) return NextResponse.json(checked.body, { status: checked.status });
    const { borrowerId, columns, outstanding, warnings } = checked;

    const created = await prisma.manualRepayment.create({
      data: {
        ...columns,
        ...attachmentColumns(body.attachment),
        loanId: body.loanId,
        borrowerId,
        status: 'PENDING_APPROVAL',
        makerId: user.id,
        makerIp: ipAddress,
        makerUserAgent: userAgent,
      },
      select: { id: true, referenceNumber: true, amount: true, status: true },
    });

    await createAuditLog({
      actorId: user.id,
      action: 'MANUAL_REPAYMENT_SUBMITTED',
      entity: 'ManualRepayment',
      entityId: created.id,
      ipAddress,
      userAgent,
      details: {
        loanId: body.loanId,
        borrowerId,
        amount: columns.amount,
        paymentSource: columns.paymentSource,
        referenceNumber: columns.referenceNumber,
        paymentDate: columns.paymentDate.toISOString(),
        balanceBefore: outstanding,
        makerName: user.fullName,
      },
    });

    return NextResponse.json({ ok: true, repayment: created, warnings }, { status: 201 });
  } catch (error) {
    if (error instanceof ZodError) return validationErrorResponse(error);
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return NextResponse.json(
        { error: 'This reference number is already used on another repayment.' },
        { status: 409 },
      );
    }
    return handleApiError(error, { operation: 'POST /api/manual-repayments' });
  }
}
