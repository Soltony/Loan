'use client';

import { useEffect, useRef } from 'react';
import { format } from 'date-fns';
import { Paperclip, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import {
  ALLOWED_ATTACHMENT_TYPES,
  MAX_ATTACHMENT_BYTES,
  PAYMENT_SOURCES,
  PAYMENT_SOURCE_LABELS,
  type PaymentSource,
} from '@/lib/manual-repayment';
import { money } from './shared';
import type { ManualRepaymentRow, Policy } from './types';

interface NewAttachment {
  name: string;
  type: (typeof ALLOWED_ATTACHMENT_TYPES)[number];
  size: number;
  data: string;
}
/** A receipt already saved with the repayment; its content stays on the server. */
interface StoredAttachment {
  name: string;
  stored: true;
}

/** The details of a repayment as they are typed, when recording one or correcting one. */
export interface RepaymentValues {
  amount: string;
  paymentSource: PaymentSource;
  referenceNumber: string;
  paymentDate: string;
  remarks: string;
  attachment: NewAttachment | StoredAttachment | null;
}

const todayInput = () => format(new Date(), 'yyyy-MM-dd');

export function emptyRepayment(paymentSource: PaymentSource = 'CASH'): RepaymentValues {
  return { amount: '', paymentSource, referenceNumber: '', paymentDate: todayInput(), remarks: '', attachment: null };
}

export function valuesOf(repayment: ManualRepaymentRow): RepaymentValues {
  return {
    amount: String(repayment.amount),
    paymentSource: repayment.paymentSource as PaymentSource,
    referenceNumber: repayment.referenceNumber,
    paymentDate: format(new Date(repayment.paymentDate), 'yyyy-MM-dd'),
    remarks: repayment.remarks ?? '',
    attachment: repayment.attachment?.name ? { name: repayment.attachment.name, stored: true } : null,
  };
}

/** The request body for the values. A stored receipt is left out, which keeps it. */
export function repaymentBody(values: RepaymentValues) {
  const { attachment } = values;
  return {
    amount: Number(values.amount),
    paymentSource: values.paymentSource,
    referenceNumber: values.referenceNumber.trim(),
    // Sent as a local calendar day; the server stores it as the payment date.
    paymentDate: new Date(`${values.paymentDate}T00:00:00`).toISOString(),
    remarks: values.remarks.trim() || null,
    attachment: attachment && 'stored' in attachment ? undefined : attachment,
  };
}

/**
 * What stops the values from being sent. Mirrors the server's rules so the Maker is
 * told before submitting (BRD 3.5); the balance is only checked when it is known.
 */
export function repaymentProblems(values: RepaymentValues, policy: Policy, outstanding?: number): string[] {
  const list: string[] = [];
  const amount = Number(values.amount);
  if (!Number.isFinite(amount) || amount <= 0) list.push('Enter a repayment amount.');
  if (!values.referenceNumber.trim()) list.push('Enter the transaction / reference number.');
  if (!values.paymentDate) list.push('Enter the payment date.');
  if (values.paymentDate > todayInput()) list.push('The payment date cannot be in the future.');
  if (outstanding !== undefined && amount > outstanding + 0.01 && policy.overpaymentPolicy === 'REJECT') {
    list.push(`The amount is more than the outstanding balance of ${money(outstanding)} ETB.`);
  }
  if (policy.makerApprovalLimit != null && amount > policy.makerApprovalLimit + 0.01) {
    list.push(`The amount is above your approval limit of ${money(policy.makerApprovalLimit)} ETB.`);
  }
  if (policy.requireAttachment && !values.attachment) list.push('Attach the receipt or bank slip.');
  return list;
}

export function ProblemList({ problems }: { problems: string[] }) {
  if (!problems.length) return null;
  return (
    <ul className="space-y-1 rounded-md bg-destructive/10 p-3 text-sm text-destructive">
      {problems.map((p) => (
        <li key={p}>• {p}</li>
      ))}
    </ul>
  );
}

export function RepaymentFields({
  values,
  onChange,
  policy,
  fullBalance,
}: {
  values: RepaymentValues;
  onChange: (patch: Partial<RepaymentValues>) => void;
  policy: Policy;
  /** Offers to fill in the whole outstanding balance. */
  fullBalance?: number;
}) {
  const { toast } = useToast();
  const fileInput = useRef<HTMLInputElement>(null);
  const { attachment } = values;

  // The browser keeps showing a picked file until its input is cleared.
  useEffect(() => {
    if (!attachment && fileInput.current) fileInput.current.value = '';
  }, [attachment]);

  const pickFile = async (file: File | undefined) => {
    if (!file) return;
    if (!(ALLOWED_ATTACHMENT_TYPES as readonly string[]).includes(file.type)) {
      toast({
        title: 'Unsupported file',
        description: 'Attach a JPG, PNG, WEBP image or a PDF.',
        variant: 'destructive',
      });
      return;
    }
    if (file.size > MAX_ATTACHMENT_BYTES) {
      toast({
        title: 'File too large',
        description: `The receipt must be under ${Math.round(MAX_ATTACHMENT_BYTES / (1024 * 1024))} MB.`,
        variant: 'destructive',
      });
      return;
    }
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    onChange({ attachment: { name: file.name, type: file.type as NewAttachment['type'], size: file.size, data } });
  };

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="space-y-2">
        <Label htmlFor="amount">Repayment amount (ETB)</Label>
        <Input
          id="amount"
          type="number"
          inputMode="decimal"
          min="0"
          step="0.01"
          value={values.amount}
          onChange={(e) => onChange({ amount: e.target.value })}
          placeholder="0.00"
        />
        {fullBalance !== undefined && (
          <button
            type="button"
            className="text-xs text-primary underline-offset-2 hover:underline"
            onClick={() => onChange({ amount: fullBalance.toFixed(2) })}
          >
            Use the full balance ({money(fullBalance)})
          </button>
        )}
      </div>

      <div className="space-y-2">
        <Label htmlFor="source">Payment source</Label>
        <Select value={values.paymentSource} onValueChange={(v) => onChange({ paymentSource: v as PaymentSource })}>
          <SelectTrigger id="source">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PAYMENT_SOURCES.map((s) => (
              <SelectItem key={s} value={s}>
                {PAYMENT_SOURCE_LABELS[s]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-2">
        <Label htmlFor="reference">Transaction / reference number</Label>
        <Input
          id="reference"
          value={values.referenceNumber}
          onChange={(e) => onChange({ referenceNumber: e.target.value })}
          placeholder="e.g. FT26198YH98D or the cheque number"
        />
        <p className="text-xs text-muted-foreground">
          Must be unique. A reference already used on another repayment is refused.
        </p>
      </div>

      <div className="space-y-2">
        <Label htmlFor="payment-date">Payment date</Label>
        <Input
          id="payment-date"
          type="date"
          max={todayInput()}
          value={values.paymentDate}
          onChange={(e) => onChange({ paymentDate: e.target.value })}
        />
      </div>

      <div className="space-y-2 sm:col-span-2">
        <Label htmlFor="remarks">Remarks (optional)</Label>
        <Textarea
          id="remarks"
          rows={2}
          value={values.remarks}
          onChange={(e) => onChange({ remarks: e.target.value })}
          placeholder="Anything the checker should know about this payment…"
        />
      </div>

      <div className="space-y-2 sm:col-span-2">
        <Label htmlFor="attachment">
          Receipt / bank slip {policy.requireAttachment ? '(required)' : '(optional)'}
        </Label>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id="attachment"
            ref={fileInput}
            type="file"
            accept={ALLOWED_ATTACHMENT_TYPES.join(',')}
            onChange={(e) => void pickFile(e.target.files?.[0])}
            className="max-w-sm"
          />
          {attachment && (
            <Badge variant="outline" className="gap-1">
              <Paperclip className="h-3 w-3" />
              {attachment.name}
              <button type="button" onClick={() => onChange({ attachment: null })} aria-label="Remove attachment">
                <X className="h-3 w-3" />
              </button>
            </Badge>
          )}
        </div>
      </div>
    </div>
  );
}
