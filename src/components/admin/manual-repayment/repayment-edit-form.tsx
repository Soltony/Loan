'use client';

import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { DEFAULT_POLICY } from '@/lib/manual-repayment';
import { ProblemList, RepaymentFields, repaymentBody, repaymentProblems, valuesOf } from './repayment-fields';
import type { ManualRepaymentRow, Policy } from './types';

/** The Maker corrects an entry that is waiting for approval, or answers its rejection. */
export function RepaymentEditForm({
  repayment,
  onCancel,
  onSaved,
}: {
  repayment: ManualRepaymentRow;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [values, setValues] = useState(() => valuesOf(repayment));
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const isRejected = repayment.status === 'REJECTED';

  useEffect(() => {
    let cancelled = false;
    fetch('/api/manual-repayments/config')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('Policy not available.'))))
      // Only spares the Maker a round trip: the server applies the real policy.
      .catch(() => ({ policy: DEFAULT_POLICY }))
      .then((data) => {
        if (!cancelled) setPolicy(data.policy);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!policy) {
    return (
      <div className="flex items-center justify-center py-10">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const problems = repaymentProblems(values, policy);

  const save = async () => {
    setIsSaving(true);
    try {
      const res = await fetch(`/api/manual-repayments/${repayment.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...repaymentBody(values), updatedAt: repayment.updatedAt }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || 'The changes could not be saved.');
      toast({
        title: isRejected ? 'Sent for approval again' : 'Changes saved',
        description: 'A checker must approve the repayment before it posts.',
      });
      onSaved();
    } catch (e) {
      toast({ title: 'Error', description: String((e as Error)?.message ?? e), variant: 'destructive' });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      {isRejected && repayment.rejectionReason && (
        <p className="whitespace-pre-wrap rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-900 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
          <span className="font-semibold">Rejected:</span> {repayment.rejectionReason}
        </p>
      )}
      <RepaymentFields
        values={values}
        onChange={(patch) => setValues((current) => ({ ...current, ...patch }))}
        policy={policy}
      />
      <ProblemList problems={problems} />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onCancel} disabled={isSaving}>
          Cancel
        </Button>
        <Button onClick={save} disabled={isSaving || problems.length > 0}>
          {isSaving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {isRejected ? 'Resubmit for approval' : 'Save changes'}
        </Button>
      </div>
    </div>
  );
}
