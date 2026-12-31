'use server';
// Every function exported here can be called by any browser, so it must check the login itself and
// must never take the customer's phone number from the caller.

import { checkLoanEligibility } from '@/actions/eligibility';
import { MiniAppAuthError, requireMiniAppAuthContext } from '@/lib/miniapp-auth';

type MyLoanLimit = { isEligible: boolean; reason: string; maxLoanAmount: number };

const noLimit = (reason: string): MyLoanLimit => ({ isEligible: false, reason, maxLoanAmount: 0 });

/** The signed-in borrower's own limit for one product. */
export async function checkMyLoanEligibility(providerId: string, productId: string): Promise<MyLoanLimit> {
  let borrowerId: string;
  try {
    ({ borrowerId } = await requireMiniAppAuthContext());
  } catch (error) {
    if (!(error instanceof MiniAppAuthError)) throw error;
    return noLimit('Your session has ended. Please close Loans and open it again from the app.');
  }

  // The types above are not enforced on what a browser sends.
  if (typeof providerId !== 'string' || typeof productId !== 'string') {
    return noLimit('Loan product not found.');
  }

  const { isEligible, reason, maxLoanAmount } = await checkLoanEligibility(borrowerId, providerId, productId);
  return { isEligible, reason, maxLoanAmount };
}
