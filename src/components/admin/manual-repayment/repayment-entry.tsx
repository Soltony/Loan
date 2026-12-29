'use client';

import { useState } from 'react';
import { AlertTriangle, ArrowLeft, Loader2, Search } from 'lucide-react';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { BalanceBreakdown, dateOnly, money, sourceLabel } from './shared';
import { ProblemList, RepaymentFields, emptyRepayment, repaymentBody, repaymentProblems } from './repayment-fields';
import type { LoanSearchResult, Policy } from './types';

export function RepaymentEntry({ policy, onSubmitted }: { policy: Policy; onSubmitted: () => void }) {
  const { toast } = useToast();

  const [query, setQuery] = useState('');
  const [isSearching, setIsSearching] = useState(false);
  const [results, setResults] = useState<LoanSearchResult[] | null>(null);
  const [selected, setSelected] = useState<LoanSearchResult | null>(null);

  const [values, setValues] = useState(() => emptyRepayment());

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const numericAmount = Number(values.amount);
  const outstanding = selected?.outstanding.total ?? 0;
  const problems = selected ? repaymentProblems(values, policy, outstanding) : [];

  const overpaymentWarning =
    policy.overpaymentPolicy === 'WARN' && numericAmount > outstanding + 0.01
      ? `${money(numericAmount - outstanding)} ETB of this payment is above the balance and will not be posted.`
      : null;

  const search = async () => {
    if (query.trim().length < 3) {
      toast({
        title: 'Enter more characters',
        description: 'Search by loan ID, account number or telephone — at least 3 characters.',
        variant: 'destructive',
      });
      return;
    }
    setIsSearching(true);
    try {
      const res = await fetch(`/api/manual-repayments/search?q=${encodeURIComponent(query.trim())}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Search failed.');
      setResults(data.results ?? []);
      setSelected(null);
    } catch (e) {
      toast({ title: 'Error', description: String((e as Error)?.message ?? e), variant: 'destructive' });
    } finally {
      setIsSearching(false);
    }
  };

  const resetForm = () => setValues((current) => emptyRepayment(current.paymentSource));

  const submit = async () => {
    if (!selected) return;
    setIsSubmitting(true);
    try {
      const res = await fetch('/api/manual-repayments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ loanId: selected.loanId, ...repaymentBody(values) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || 'The repayment could not be recorded.');

      toast({
        title: 'Sent for approval',
        description: `${money(numericAmount)} ETB recorded against loan ${selected.loanId}. A checker must approve it before it posts.`,
      });
      setConfirmOpen(false);
      resetForm();
      setSelected(null);
      setResults(null);
      setQuery('');
      onSubmitted();
    } catch (e) {
      toast({ title: 'Error', description: String((e as Error)?.message ?? e), variant: 'destructive' });
    } finally {
      setIsSubmitting(false);
    }
  };

  if (selected) {
    return (
      <>
        <Card>
          <CardHeader className="flex-row items-start justify-between space-y-0">
            <div>
              <CardTitle>{selected.customerName || selected.telephone}</CardTitle>
              <CardDescription>
                Loan <span className="font-mono">{selected.loanId}</span> ·{' '}
                {selected.productName ?? 'Unknown product'} · due {dateOnly(selected.dueDate)}
                {selected.accountNumber ? ` · A/C ${selected.accountNumber}` : ''}
              </CardDescription>
            </div>
            <Button variant="ghost" size="sm" onClick={() => setSelected(null)}>
              <ArrowLeft className="mr-2 h-4 w-4" />
              Back to results
            </Button>
          </CardHeader>
          <CardContent className="space-y-5">
            <BalanceBreakdown balance={selected.outstanding} />

            {selected.pendingEntry && (
              <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  A repayment of {money(selected.pendingEntry.amount)} ETB (ref{' '}
                  {selected.pendingEntry.referenceNumber}) is already waiting for approval on this loan.
                  Check it before recording another.
                </span>
              </div>
            )}

            <RepaymentFields
              values={values}
              onChange={(patch) => setValues((current) => ({ ...current, ...patch }))}
              policy={policy}
              fullBalance={outstanding}
            />

            {overpaymentWarning && (
              <p className="flex items-start gap-2 rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-300">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                {overpaymentWarning}
              </p>
            )}
            {values.amount !== '' && <ProblemList problems={problems} />}
          </CardContent>
          <CardFooter className="justify-end gap-2">
            <Button variant="ghost" onClick={resetForm}>
              Clear
            </Button>
            <Button onClick={() => setConfirmOpen(true)} disabled={problems.length > 0}>
              Submit for approval
            </Button>
          </CardFooter>
        </Card>

        <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Send this repayment for approval?</DialogTitle>
              <DialogDescription>
                It will not touch the loan until a checker approves it. You will not be able to approve it
                yourself.
              </DialogDescription>
            </DialogHeader>
            <dl className="space-y-2 text-sm">
              <Row label="Customer" value={selected.customerName || selected.telephone} />
              <Row label="Loan" value={selected.loanId} />
              <Row label="Amount" value={`${money(numericAmount)} ETB`} />
              <Row label="Source" value={sourceLabel(values.paymentSource)} />
              <Row label="Reference" value={values.referenceNumber.trim()} />
              <Row label="Payment date" value={values.paymentDate} />
              <Row label="Balance before" value={`${money(outstanding)} ETB`} />
            </dl>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setConfirmOpen(false)} disabled={isSubmitting}>
                Cancel
              </Button>
              <Button onClick={submit} disabled={isSubmitting}>
                {isSubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Confirm
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Find the customer</CardTitle>
        <CardDescription>
          Search by loan ID, account number or customer telephone. Only loans with an outstanding balance
          are shown.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void search();
          }}
        >
          <div className="relative flex-1 max-w-lg">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Loan ID, account number or telephone…"
              className="pl-9"
            />
          </div>
          <Button type="submit" disabled={isSearching}>
            {isSearching && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Search
          </Button>
        </form>

        {results && results.length === 0 && (
          <p className="py-8 text-center text-sm text-muted-foreground">
            No loan with an outstanding balance matches “{query}”.
          </p>
        )}

        {results && results.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Customer</TableHead>
                <TableHead>Loan</TableHead>
                <TableHead>Product</TableHead>
                <TableHead>Due</TableHead>
                <TableHead className="text-right">Outstanding</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {results.map((r) => (
                <TableRow key={r.loanId}>
                  <TableCell>
                    <div className="font-medium">{r.customerName || '—'}</div>
                    <div className="text-xs text-muted-foreground">
                      {r.telephone}
                      {r.accountNumber ? ` · ${r.accountNumber}` : ''}
                    </div>
                  </TableCell>
                  <TableCell className="font-mono text-xs">{r.loanId}</TableCell>
                  <TableCell className="text-sm">{r.productName ?? '—'}</TableCell>
                  <TableCell className="text-sm">{dateOnly(r.dueDate)}</TableCell>
                  <TableCell className="text-right font-medium tabular-nums">
                    {money(r.outstanding.total)}
                  </TableCell>
                  <TableCell className="text-right">
                    <Button size="sm" onClick={() => setSelected(r)}>
                      Record payment
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4 border-b pb-1 last:border-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="truncate font-medium">{value}</dd>
    </div>
  );
}
