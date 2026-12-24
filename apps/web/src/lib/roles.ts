/**
 * Strict role-based workspace separation.
 *
 * Owner/Admin has full access to every screen. Every other role is isolated to
 * its own workspace:
 *  - AGENT    (Desk Officer): calls, conversations, officer desk, callbacks,
 *                             complaints & cases, enrolment review, appointments.
 *  - PROVIDER (Hospital/Pharmacy): Provider Card Verification Desk ONLY (scoped
 *                                  to their admin-assigned accredited facility).
 *  - VIEWER   (Auditor): read-only insights, analytics & reports ONLY.
 *  - Enrollee (Public): /portal self-service only (no dashboard login).
 *
 * The API enforces the exact same boundaries via JwtAuthGuard + RolesGuard;
 * layout.tsx hides disallowed links and redirects any direct URL access to
 * `defaultHome(role)`.
 */
export type Role = 'OWNER' | 'ADMIN' | 'AGENT' | 'VIEWER' | 'PROVIDER';

const ALL_ROLES: Role[] = ['OWNER', 'ADMIN', 'AGENT', 'VIEWER', 'PROVIDER'];
const OWNERS: Role[] = ['OWNER'];
const ADMINS: Role[] = ['OWNER', 'ADMIN'];
const DESK: Role[] = ['OWNER', 'ADMIN', 'AGENT'];
const ANALYTICS_VIEWERS: Role[] = ['OWNER', 'ADMIN', 'VIEWER'];
const DESK_AND_VIEWERS: Role[] = ['OWNER', 'ADMIN', 'AGENT', 'VIEWER'];
const PROVIDERS_AND_ADMINS: Role[] = ['OWNER', 'ADMIN', 'PROVIDER'];

/** Default landing page for each role (and redirect target on unauthorized URL). */
export function defaultHome(role: Role | string | undefined): string {
  switch (String(role || '').toUpperCase()) {
    case 'PROVIDER':
      return '/provider-portal';
    case 'AGENT':
      return '/agent-console';
    case 'VIEWER':
      return '/analytics';
    default:
      return '/';
  }
}

/**
 * Who a screen is for.
 *
 * `view` is who may reach it at all; `write` is who may change anything on it.
 */
export const SCREENS: Record<string, { view: Role[]; write: Role[]; label: string }> = {
  '/':                    { view: ANALYTICS_VIEWERS,    write: ADMINS,               label: 'Overview' },
  '/conversations':       { view: DESK,                 write: DESK,                 label: 'Live Conversations' },
  '/agent-console':       { view: DESK,                 write: DESK,                 label: 'Officer Desk' },
  '/callbacks':           { view: DESK,                 write: DESK,                 label: 'Callbacks' },
  // Every call is checked by a person: front-desk work, so AGENT corrects too.
  '/call-review':         { view: DESK,                 write: DESK,                 label: 'Call Review' },
  '/crm':                 { view: ADMINS,               write: ADMINS,               label: 'Enrollees' },
  '/enrolments':          { view: DESK_AND_VIEWERS,     write: DESK,                 label: 'Enrolments & Renewals' },
  '/payments':            { view: ANALYTICS_VIEWERS,    write: ADMINS,               label: 'Payments & Revenue' },
  '/scheduling':          { view: DESK,                 write: DESK,                 label: 'Enrolment Appointments' },
  '/cases':               { view: DESK_AND_VIEWERS,     write: DESK,                 label: 'Complaints & Cases' },
  '/broadcasts':          { view: ADMINS,               write: ADMINS,               label: 'Enrollee Notices' },
  '/services':            { view: ADMINS,               write: ADMINS,               label: 'Facilities Directory' },
  '/provider-portal':     { view: PROVIDERS_AND_ADMINS, write: PROVIDERS_AND_ADMINS, label: 'Provider Verification' },
  '/knowledge':           { view: ADMINS,               write: ADMINS,               label: 'Knowledge Base' },
  '/analytics':           { view: ANALYTICS_VIEWERS,    write: ADMINS,               label: 'Insights' },
  '/telephony':           { view: DESK,                 write: DESK,                 label: 'Telephone Service' },
  '/agent-provisioning':  { view: OWNERS,               write: OWNERS,               label: 'Agent Provisioning' },
  '/settings':            { view: ADMINS,               write: ADMINS,               label: 'Settings' },
  '/system-health':       { view: OWNERS,               write: OWNERS,               label: 'System Health' },
};

/** The signed-in member's role, as the stored session reports it. */
export function storedRole(): Role | undefined {
  try {
    const role = JSON.parse(localStorage.getItem('ace_user') || '{}')?.role;
    return ALL_ROLES.includes(role) ? role : undefined;
  } catch {
    return undefined;
  }
}

/** Can this role open this screen? */
export function canView(path: string, role: Role | undefined = storedRole()): boolean {
  const screen = SCREENS[path];
  if (!screen) return true;
  if (!role) return true;
  return screen.view.includes(role);
}

/** Can this role change anything on this screen? */
export function canWrite(path: string, role: Role | undefined = storedRole()): boolean {
  const screen = SCREENS[path];
  if (!screen) return true;
  if (!role) return true;
  return screen.write.includes(role);
}

/** Plain words for a member who may look but not change. */
export function readOnlyNotice(path: string, role: Role | undefined = storedRole()): string | null {
  if (canWrite(path, role)) return null;
  const who = role ? `a ${role.toLowerCase()}` : 'a member';
  return (
    `You are signed in as ${who}, so this screen is read-only for you. ` +
    `Changes here are made by an owner or administrator of your agency.`
  );
}
