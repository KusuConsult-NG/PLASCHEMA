/**
 * What each role can actually do with each screen.
 *
 * This is NOT a permission boundary (`ace_user` lives in localStorage, so every
 * screen still calls the API and renders whatever refusal comes back). It
 * decides what to OFFER in the sidebar and when to show a read-only or
 * unavailable notice, mirroring the API controllers' `@Roles` decorators.
 */
export type Role = 'OWNER' | 'ADMIN' | 'AGENT' | 'VIEWER';

const ALL: Role[] = ['OWNER', 'ADMIN', 'AGENT', 'VIEWER'];
const ADMINS: Role[] = ['OWNER', 'ADMIN'];
const DESK: Role[] = ['OWNER', 'ADMIN', 'AGENT'];

/**
 * Who a screen is for.
 *
 * `view` is who may reach it at all; `write` is who may change anything on it.
 */
export const SCREENS: Record<string, { view: Role[]; write: Role[]; label: string }> = {
  '/':                    { view: ALL,    write: ALL,    label: 'Overview' },
  '/conversations':       { view: ALL,    write: DESK,   label: 'Live Conversations' },
  '/agent-console':       { view: ALL,    write: DESK,   label: 'Officer Desk' },
  '/callbacks':           { view: ALL,    write: DESK,   label: 'Callbacks' },
  '/crm':                 { view: ALL,    write: ADMINS, label: 'Enrollees' },
  '/enrolments':          { view: ALL,    write: DESK,   label: 'Enrolments & Renewals' },
  '/payments':            { view: ALL,    write: DESK,   label: 'Payments & Revenue' },
  '/scheduling':          { view: ALL,    write: DESK,   label: 'Enrolment Appointments' },
  '/cases':               { view: ALL,    write: DESK,   label: 'Complaints & Cases' },
  '/broadcasts':          { view: ADMINS, write: ADMINS, label: 'Enrollee Notices' },
  '/services':            { view: ALL,    write: ADMINS, label: 'Facilities Directory' },
  '/provider-portal':     { view: ALL,    write: ALL,    label: 'Provider Verification' },
  '/knowledge':           { view: ALL,    write: ADMINS, label: 'Knowledge Base' },
  '/analytics':           { view: ALL,    write: ALL,    label: 'Insights' },
  '/telephony':           { view: ALL,    write: DESK,   label: 'Telephone Service' },
  '/agent-provisioning':  { view: ADMINS, write: ADMINS, label: 'Agent Provisioning' },
  '/settings':            { view: ALL,    write: ADMINS, label: 'Settings' },
  '/system-health':       { view: ADMINS, write: ADMINS, label: 'System Health' },
};

/** The signed-in member's role, as the stored session reports it. */
export function storedRole(): Role | undefined {
  try {
    const role = JSON.parse(localStorage.getItem('ace_user') || '{}')?.role;
    return ALL.includes(role) ? role : undefined;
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
