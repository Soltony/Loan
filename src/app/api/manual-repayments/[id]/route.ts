/**
 * GET /api/manual-repayments/[id]
 *
 * One repayment with its full audit trail (BRD 3.8): who entered it, who decided
 * on it, when it was posted, the balance before and after, and every IP address
 * recorded along the way. `?attachment=1` streams the stored receipt instead.
 *
 * PUT /api/manual-repayments/[id]
 *
 * The Maker corrects their own entry while it waits, or after it was rejected, and
 * sends it for approval again. The loan stays the same: a repayment keyed against
 * the wrong loan is rejected and recorded anew.
 */

import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { z, ZodError } from 'zod';
import prisma from '@/lib/prisma';
import { getUserFromSession } from '@/lib/user';
import { createAuditLog } from '@/lib/audit-log';
import { handleApiError, validationErrorResponse } from '@/lib/error-utils';
import { resolveBranchBorrowerIdsForUser } from '@/lib/branch-filter';
import {
  MANUAL_REPAYMENT_INCLUDE,
  serializeManualRepayment,
} from '@/lib/manual-repayment-serialize';
import { canEnterRepayment, canViewRepayments, requestActorContext } from '@/lib/manual-repayment-access';
import { EDITABLE_STATUSES } from '@/lib/manual-repayment';
import {
  attachmentColumns,
  attachmentSchema,
  checkRepaymentEntry,
  repaymentChanges,
  repaymentFieldsSchema,
} from '@/lib/manual-repayment-entry';

const editSchema = repaymentFieldsSchema.extend({
  /** The version of the entry the Maker edited. */
  updatedAt: z.string().min(1),
  /** Left out: keep the stored receipt. Null: remove it. */
  attachment: attachmentSchema.nullable().optional(),
});

export async function GET(req: NextRequest, { params }: { params: any }) {
  const user = await getUserFromSession();
  if (!user || !canViewRepayments(user)) {
    return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  }

  const { id } = (await params) ?? {};
  if (!id) return NextResponse.json({ error: 'Missing id' }, { status: 400 });

  try {
    const row = await prisma.manualRepayment.findUnique({
      where: { id },
      include: MANUAL_REPAYMENT_INCLUDE,
    });
    if (!row) return NextResponse.json({ error: 'Repayment not found.' }, { status: 404 });

    const branchBorrowerIds = await resolveBranchBorrowerIdsForUser(user);
    if (branchBorrowerIds !== null && !branchBorrowerIds.includes(row.borrowerId)) {
      return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
    }

    // The attachment is held back from the list payload; it is fetched on demand.
    if (new URL(req.url).searchParams.get('attachment') === '1') {
      if (!row.attachmentData) {
        return NextResponse.json({ error: 'No attachment on this repayment.' }, { status: 404 });
      }
      return NextResponse.json({
        name: row.attachmentName,
        type: row.attachmentType,
        size: row.attachmentSize,
        data: row.attachmentData,
      });
    }

    const trail = await prisma.auditLog.findMany({
      where: { entity: 'ManualRepayment', entityId: id },
      orderBy: { createdAt: 'asc' },
    });

    const actorIds = [...new Set(trail.map((t) => t.actorId))];
    const actors = actorIds.length
      ? await prisma.user.findMany({
          where: { id: { in: actorIds } },
          select: { id: true, fullName: true, email: true },
        })
      : [];
    const actorById = new Map(actors.map((a) => [a.id, a]));

    return NextResponse.json({
      repayment: serializeManualRepayment(row),
      auditTrail: trail.map((t) => ({
        id: t.id,
        action: t.action,
        actorId: t.actorId,
        actorName: actorById.get(t.actorId)?.fullName ?? t.actorId,
        ipAddress: t.ipAddress,
        userAgent: t.userAgent,
        createdAt: t.createdAt.toISOString(),
        details: safeParse(t.details),
      })),
    });
  } catch (error) {
    return handleApiError(error, { operation: 'GET /api/manual-repayments/[id]' });
  }
}

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getUserFromSession();
  if (!user || !canEnterRepayment(user)) {
    return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  }
  const { id } = await params;
  const { ipAddress, userAgent } = requestActorContext(req);

  try {
    const body = editSchema.parse(await req.json());

    const before = await prisma.manualRepayment.findUnique({
      where: { id },
      select: {
        loanId: true,
        amount: true,
        paymentSource: true,
        referenceNumber: true,
        paymentDate: true,
        remarks: true,
        attachmentName: true,
        status: true,
        makerId: true,
        rejectionReason: true,
        updatedAt: true,
      },
    });
    if (!before) return NextResponse.json({ error: 'Repayment not found.' }, { status: 404 });
    // The Maker on record can never approve the entry, so nobody else may rewrite it.
    if (before.makerId !== user.id) {
      return NextResponse.json(
        { error: 'Only the person who recorded this repayment can edit it.' },
        { status: 403 },
      );
    }
    if (!EDITABLE_STATUSES.includes(before.status)) {
      return NextResponse.json(
        { error: 'Only a repayment that is waiting for approval or was rejected can be edited.' },
        { status: 409 },
      );
    }
    const staleError = 'This repayment changed after you opened it. Close it, open it again and redo the edit.';
    if (body.updatedAt !== before.updatedAt.toISOString()) {
      return NextResponse.json({ error: staleError }, { status: 409 });
    }

    const keepsReceipt = body.attachment === undefined;
    const checked = await checkRepaymentEntry(user, {
      loanId: before.loanId,
      fields: body,
      hasAttachment: keepsReceipt ? !!before.attachmentName : !!body.attachment,
      editingId: id,
    });
    if (!checked.ok) return NextResponse.json(checked.body, { status: checked.status });
    const { borrowerId, columns, outstanding, warnings } = checked;

    const changes = repaymentChanges(
      before,
      { ...columns, attachmentName: keepsReceipt ? before.attachmentName : (body.attachment?.name ?? null) },
      !!body.attachment,
    );
    const isResubmission = before.status === 'REJECTED';
    if (!isResubmission && changes.length === 0) {
      return NextResponse.json({ error: 'Nothing was changed.' }, { status: 400 });
    }

    // Matching the version read above: a checker's decision made meanwhile wins.
    const { count } = await prisma.manualRepayment.updateMany({
      where: { id, status: before.status, updatedAt: before.updatedAt },
      data: {
        ...columns,
        ...(keepsReceipt ? {} : attachmentColumns(body.attachment)),
        status: 'PENDING_APPROVAL',
        makerIp: ipAddress,
        makerUserAgent: userAgent,
        // A rejection is answered by the new entry; its reason stays in the audit trail.
        checkerId: null,
        checkerIp: null,
        decidedAt: null,
        rejectionReason: null,
      },
    });
    if (count !== 1) return NextResponse.json({ error: staleError }, { status: 409 });

    await createAuditLog({
      actorId: user.id,
      action: isResubmission ? 'MANUAL_REPAYMENT_RESUBMITTED' : 'MANUAL_REPAYMENT_EDITED',
      entity: 'ManualRepayment',
      entityId: id,
      ipAddress,
      userAgent,
      details: {
        loanId: before.loanId,
        borrowerId,
        changes,
        balanceBefore: outstanding,
        makerName: user.fullName,
        ...(isResubmission ? { previousRejectionReason: before.rejectionReason } : {}),
      },
    });

    return NextResponse.json({ ok: true, status: 'PENDING_APPROVAL', warnings });
  } catch (error) {
    if (error instanceof ZodError) return validationErrorResponse(error);
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return NextResponse.json(
        { error: 'This reference number is already used on another repayment.' },
        { status: 409 },
      );
    }
    return handleApiError(error, { operation: 'PUT /api/manual-repayments/[id]' });
  }
}

function safeParse(value: string | null) {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}
