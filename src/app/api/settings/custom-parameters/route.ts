
import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { loadStatementParameters } from '@/lib/statement-parameters';

// This route fetches all columns from all data provisioning configs for a given provider,
// and now also includes hardcoded behavioral metrics.
// These can be used as custom parameters in the credit scoring engine.
export async function GET(req: NextRequest) {
    const { searchParams } = new URL(req.url);
    const providerId = searchParams.get('providerId');

    if (!providerId) {
        return NextResponse.json({ error: 'Provider ID is required' }, { status: 400 });
    }

    try {
        const configs = await prisma.dataProvisioningConfig.findMany({
            where: { providerId },
        });

        // Flatten all columns from all configs into a single array
        let customParameters = configs.flatMap(config => {
            try {
                const columns = JSON.parse(config.columns as string);
                // Map to a more detailed object for the frontend
                return columns.map((col: { name: string, type: string, options?: string[] }) => ({
                    value: col.name, // The technical field name
                    label: col.name, // The display name
                    type: col.options && typeof col.options === 'object' && col.options.length > 0 ? 'select' : col.type,
                    options: col.options || []
                }));
            } catch (e) {
                return [];
            }
        });

        // --- NEW: Add hardcoded behavioral parameters ---
        const behavioralParameters = [
            // History fields: see repaymentHistory in lib/credit-history.ts.
            { value: 'totalLoansCount', label: 'Total Loans Count (reversed loans left out)', type: 'number', options: [] },
            { value: 'loansOnTime', label: 'Loans Paid On Time (of the last 5 repaid, early included)', type: 'number', options: [] },
            { value: 'loansLate', label: 'Loans Paid Late (of the last 5 repaid)', type: 'number', options: [] },
            { value: 'loansEarly', label: 'Loans Paid Early (of the last 5 repaid)', type: 'number', options: [] },
            { value: 'lastLoanRepayment', label: 'Last Loan Repayment (arrears / new customer)', type: 'select', options: ['NO_ARREARS', 'NEW_CUSTOMER', 'WITH_ARREARS'] },
            // Worked out from customer info: see lib/customer-scoring-fields.ts.
            { value: 'age', label: 'Age (years, from date of birth)', type: 'number', options: [] },
            { value: 'monthsSinceAccountOpening', label: 'Months Since Account Opening', type: 'number', options: [] },
            { value: 'employment', label: 'Employment (employed / unemployed)', type: 'select', options: ['EMPLOYED', 'UNEMPLOYED'] },
            // Account statement derived metrics
            { value: 'monthsAtEbirr', label: 'Months Since First e-birr Transaction', type: 'number', options: [] },
            { value: 'txCountRelevant', label: 'Transactions (no cash out, no money in below 50)', type: 'number', options: [] },
            { value: 'billPaymentsCount', label: 'Bill Payments Count', type: 'number', options: [] },
            { value: 'avgMonthlyDeposit', label: 'Avg Monthly Deposit', type: 'number', options: [] },
            { value: 'avgUniqueDepositSources', label: 'Kinds of Deposit / Month', type: 'number', options: [] },
            { value: 'teraOnlineServicesUsed', label: 'Tera Online Services Used (from statement)', type: 'number', options: [] },
            { value: 'avgMonthlyAirtimeCount', label: 'Avg Monthly Airtime Purchases', type: 'number', options: [] },
            { value: 'avgMonthlyAirtimeValue', label: 'Avg Monthly Airtime Value', type: 'number', options: [] },
            { value: 'withdrawalToDepositRatio', label: 'Withdrawal-to-Deposit Ratio', type: 'number', options: [] },
            { value: 'avgBalance', label: 'Avg Balance', type: 'number', options: [] },
        ];
        
        customParameters = customParameters.concat(behavioralParameters);
        // --- END NEW ---

        // Statement parameters defined (and approved) in the Scoring Engine
        const statementParameters = await loadStatementParameters();
        customParameters = customParameters.concat(
            statementParameters.map((p) => ({ value: p.field, label: `${p.name} (statement)`, type: 'number', options: [] }))
        );

        // Remove duplicates in case multiple configs have the same column name
        const uniqueParameters = Array.from(new Map(customParameters.map(item => [item['value'], item])).values());


        return NextResponse.json(uniqueParameters);
    } catch (error) {
        console.error('Error fetching custom parameters:', error);
        return NextResponse.json({ error: 'Internal ServerError' }, { status: 500 });
    }
}
