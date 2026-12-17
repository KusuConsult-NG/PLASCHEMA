import { test, expect, Page } from '@playwright/test';
import { randomBytes } from 'crypto';

/**
 * Does a front-desk officer see the same dashboard as an administrator?
 *
 * They did — exactly the same. Every signed-in member was shown all fifteen
 * screens, System Settings, Branding & White Label, Agent Provisioning,
 * Automation Workflows and WhatsApp Broadcasts included, and found out which
 * ones were not theirs by pressing a button and receiving a 403 with nothing
 * attached to explain it. The API's rules were right the whole time; the
 * dashboard did not reflect them.
 *
 * What a browser adds over the API suite is the thing only a browser can get
 * wrong: that hiding a link is COSMETIC. `ace_user` is in localStorage and
 * anybody can edit it, so a member who forces their way onto an admin screen
 * must still get a plain explanation and still be refused by the server — the
 * same property the platform console's e2e pins for `isPlatformAdmin`.
 */

const API_URL = process.env.PLAYWRIGHT_API_URL || 'http://localhost:4000';
const createdOrgIds: string[] = [];

type Member = { token: string; role: string };

async function seedMember(
  role: 'OWNER' | 'ADMIN' | 'AGENT' | 'VIEWER' | 'PROVIDER',
  providerFacility?: string,
): Promise<Member & { providerFacility?: string | null }> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { prisma } = require('@ace/database');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const jwt = require('jsonwebtoken');
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET must be set for the role interface e2e.');

  const tag = `e2erole-${randomBytes(3).toString('hex')}`;
  const org = await prisma.organization.create({
    data: { name: `${tag} Agency`, slug: tag, industry: 'GOVERNMENT' },
  });
  createdOrgIds.push(org.id);
  const user = await prisma.user.create({
    data: {
      organizationId: org.id,
      email: `${tag}@mda.test`,
      passwordHash: 'x',
      fullName: `${role} Member`,
      role,
      providerFacility: role === 'PROVIDER' ? (providerFacility || 'Focus Hospital (Jos North)') : null,
    },
  });
  // `userId`, not `sub`: JwtStrategy.validate refuses a payload without it,
  // and the dashboard treats that 401 as a dead session — so a token signed
  // the other way lands on the login page and then the dashboard, and every
  // assertion about a screen quietly tests the dashboard instead.
  const token = jwt.sign(
    {
      userId: user.id,
      email: user.email,
      fullName: user.fullName,
      organizationId: org.id,
      role,
      tokenVersion: user.tokenVersion ?? 0,
    },
    secret,
    { expiresIn: '1h' }
  );
  return { token, role, providerFacility: user.providerFacility ?? null };
}

test.afterAll(async () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { prisma } = require('@ace/database');
  for (const id of createdOrgIds) {
    await prisma.auditLog.deleteMany({ where: { organizationId: id } });
    await prisma.organization.delete({ where: { id } }).catch(() => {});
  }
  await prisma.$disconnect();
});

async function openAs(page: Page, member: Member & { providerFacility?: string | null }, path = '/') {
  await page.addInitScript(
    ([t, r, fac]) => {
      window.localStorage.setItem('ace_token', t as string);
      window.localStorage.setItem(
        'ace_user',
        JSON.stringify({
          fullName: 'E2E Member',
          email: 'e2e@mda.test',
          role: r,
          organizationName: 'E2E',
          providerFacility: fac || null,
        })
      );
    },
    [member.token, member.role, member.providerFacility ?? null]
  );
  await page.goto(path);
  await page.waitForLoadState('networkidle');
}

const OWNER_ONLY = ['Agent Provisioning', 'System Health'];
const ADMIN_ONLY = ['Enrollee Notices', ...OWNER_ONLY];

test('an owner still sees the whole dashboard including technical screens', async ({ page }) => {
  await openAs(page, await seedMember('OWNER'));
  const nav = page.locator('nav');
  for (const label of [...ADMIN_ONLY, 'Enrolment Appointments', 'Callbacks', 'Enrollees']) {
    await expect(nav.getByText(label, { exact: false }).first()).toBeVisible({ timeout: 15000 });
  }
});

test('an agency administrator sees operational screens without developer/infrastructure menus', async ({ page }) => {
  await openAs(page, await seedMember('ADMIN'));
  const nav = page.locator('nav');
  for (const label of ['Enrollee Notices', 'Enrolment Appointments', 'Callbacks', 'Enrollees', 'Settings']) {
    await expect(nav.getByText(label, { exact: false }).first()).toBeVisible({ timeout: 15000 });
  }
  for (const label of OWNER_ONLY) {
    await expect(nav.getByText(label, { exact: false })).toHaveCount(0);
  }

  await page.goto('/system-health');
  await page.waitForURL('**/', { timeout: 15000 });
});

test('a front-desk officer is not offered the agency administration or provider screens', async ({ page }) => {
  await openAs(page, await seedMember('AGENT'), '/agent-console');
  const nav = page.locator('nav');

  // Their own work is there.
  await expect(nav.getByText('Callbacks', { exact: false }).first()).toBeVisible({ timeout: 15000 });
  await expect(nav.getByText('Enrolment Appointments', { exact: false }).first()).toBeVisible();

  // The administration and provider surfaces are not.
  for (const label of [...ADMIN_ONLY, 'Provider Verification', 'Settings']) {
    await expect(nav.getByText(label, { exact: false })).toHaveCount(0);
  }
});

test('a read-only viewer sees reports read-only and is redirected from operational desks', async ({ page }) => {
  const viewer = await seedMember('VIEWER');
  await openAs(page, viewer, '/enrolments');
  await expect(page.getByText(/read-only for you/i)).toBeVisible({ timeout: 15000 });

  await page.goto('/callbacks');
  await page.waitForURL('**/analytics', { timeout: 15000 });
});

test('forcing an unauthorized admin URL redirects an agent to their own desk', async ({ page }) => {
  await openAs(page, await seedMember('AGENT'), '/broadcasts');
  await page.waitForURL('**/agent-console', { timeout: 15000 });
  await expect(page.getByRole('button', { name: /new broadcast/i })).toHaveCount(0);
});

test('a provider account is isolated to the card verification desk and locked to their facility', async ({ page }) => {
  const provider = await seedMember('PROVIDER', 'Focus Hospital (Jos North)');
  await openAs(page, provider, '/settings');
  await page.waitForURL('**/provider-portal', { timeout: 15000 });

  const nav = page.locator('nav');
  await expect(nav.getByText('Provider Verification', { exact: false }).first()).toBeVisible({ timeout: 15000 });
  await expect(nav.getByText('Callbacks', { exact: false })).toHaveCount(0);
  await expect(nav.getByText('Settings', { exact: false })).toHaveCount(0);
  await expect(page.locator('#provider-facility')).toHaveValue('Focus Hospital (Jos North)');
});
