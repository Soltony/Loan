/**
 * Who may do what in the Manual Repayment module (BRD 3.1 / 3.10).
 *
 * The module keys match the sidebar labels in `menu-items.ts`, which is where this
 * portal's permission keys come from — renaming either label orphans every role's
 * stored permissions, so they are spelled out here once.
 *
 *   Maker (Repayment Officer)  manual-repayment-record: create
 *   Checker (Digital Ops)      repayment-approvals: update
 *   Auditor                    manual-repayment-report / repayment-approvals: read
 *   System Admin               access-control: update (policy)
 *
 * Each tab of the Manual Repayment page has its own key. `manual-repayment` is still
 * what the sidebar and the proxy check, so `normalizeRepaymentPermissions` derives it
 * from the tabs whenever a role is saved.
 */

import type { Permissions, User } from './types';

export const MAKER_MODULE = 'manual-repayment';
export const CHECKER_MODULE = 'repayment-approvals';

type Actor = Pick<User, 'permissions' | 'role'> | null | undefined;
type TabAction = 'create' | 'read' | 'update';

export const RECORD_TAB = 'manual-repayment-record';
export const REPORT_TAB = 'manual-repayment-report';
export const POLICY_TAB = 'manual-repayment-policy';

/** The page's tabs, each granted to a role on its own. `actions` are the ones that mean something there. */
export const REPAYMENT_TABS: { key: string; label: string; actions: TabAction[]; hint: string }[] = [
  {
    key: RECORD_TAB,
    label: 'Record repayment',
    actions: ['create'],
    hint: 'Create opens the tab and lets the role record repayments.',
  },
  {
    key: REPORT_TAB,
    label: 'Repayment report',
    actions: ['read', 'update'],
    hint: 'Read opens the tab. Update also allows requesting a reversal.',
  },
  {
    key: POLICY_TAB,
    label: 'Policy',
    actions: ['read'],
    hint: 'Read opens the tab. Changing the policy still needs Access Control update.',
  },
];

const grant = (on: Partial<Record<TabAction, boolean>>): Permissions[string] => ({
  create: !!on.create,
  read: !!on.read,
  update: !!on.update,
  delete: false,
});

/**
 * The role's permission on each tab. Roles saved before tabs had their own keys only
 * hold `manual-repayment`, and keep exactly the tabs that key used to open.
 */
export function repaymentTabPermissions(permissions: Permissions | null | undefined): Permissions {
  const stored = permissions ?? {};
  if (REPAYMENT_TABS.some((tab) => stored[tab.key])) {
    return Object.fromEntries(REPAYMENT_TABS.map((tab) => [tab.key, grant(stored[tab.key] ?? {})]));
  }
  const page = stored[MAKER_MODULE];
  return {
    [RECORD_TAB]: grant({ create: page?.create }),
    [REPORT_TAB]: grant({ read: page?.read, update: page?.update || page?.delete }),
    [POLICY_TAB]: grant({ read: page?.read }),
  };
}

/** A role's permissions with every tab key spelled out and the page key matching them. */
export function normalizeRepaymentPermissions(permissions: Permissions): Permissions {
  const tabs = repaymentTabPermissions(permissions);
  return {
    ...permissions,
    ...tabs,
    [MAKER_MODULE]: grant({
      create: tabs[RECORD_TAB].create,
      read: tabs[RECORD_TAB].create || tabs[REPORT_TAB].read || tabs[POLICY_TAB].read,
      update: tabs[REPORT_TAB].update,
    }),
  };
}

const can = (user: Actor, moduleKey: string, action: 'create' | 'read' | 'update' | 'delete' | 'approve') =>
  !!user?.permissions?.[moduleKey]?.[action];

const canOnTab = (user: Actor, tabKey: string, action: TabAction) =>
  repaymentTabPermissions(user?.permissions)[tabKey][action];

/** May open the Record repayment tab and key in a new repayment. */
export const canEnterRepayment = (user: Actor) => canOnTab(user, RECORD_TAB, 'create');

/** May open the Repayment report tab. */
export const canOpenReportTab = (user: Actor) => canOnTab(user, REPORT_TAB, 'read');

/** May open the Policy tab. Changing the policy is `canConfigureModule`. */
export const canOpenPolicyTab = (user: Actor) => canOnTab(user, POLICY_TAB, 'read');

/** May see repayments — anyone with the report tab, and checkers. */
export const canViewRepayments = (user: Actor) =>
  canOpenReportTab(user) || can(user, CHECKER_MODULE, 'read');

/** May approve or reject a repayment someone else entered. */
export const canDecideRepayment = (user: Actor) =>
  can(user, CHECKER_MODULE, 'update') || can(user, CHECKER_MODULE, 'approve');

/** May ask for a posted repayment to be backed out. */
export const canRequestReversal = (user: Actor) => canOnTab(user, REPORT_TAB, 'update');

/** May change the module's policy (allocation order, limits, overpayment handling). */
export const canConfigureModule = (user: Actor) =>
  user?.role === 'Super Admin' || can(user, 'access-control', 'update');

/** The IP and user agent the audit trail records for every transition (BRD 3.8). */
export function requestActorContext(req: Request) {
  const forwarded = req.headers.get('x-forwarded-for');
  return {
    ipAddress: (forwarded ? forwarded.split(',')[0].trim() : null) || req.headers.get('x-real-ip') || 'N/A',
    userAgent: req.headers.get('user-agent') || 'N/A',
  };
}
