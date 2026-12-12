#!/usr/bin/env node
/**
 * Read-only: can the on-call identity check read the enrollee register?
 *
 * The lost-card check (apps/api/src/enrolment/identity-match.ts) compares the
 * date of birth a caller says with the one PLASCHEMA's exports wrote, which
 * the importer stores as written. This counts, per scheme, how many dates the
 * matcher can read, and whether each export writes slash dates day first
 * (04/03/1985 = 4 March, as the matcher reads them) or month first.
 *
 * It also counts the identifiers the check looks a record up by: enrolment
 * number, an 11-digit NIN, an 11-digit local phone number.
 *
 * NEVER prints a date, name, number or any other value from a record: only
 * counts, and the SHAPE of unreadable dates (every digit shown as 9, every
 * letter as a: "31110" is printed as "99999").
 *
 * Usage: node scripts/check-enrollee-dates.js
 */

const path = require('path');
require(path.join(__dirname, '..', 'apps', 'api', 'dist', 'config', 'load-env.js'));
const { PrismaClient } = require('@prisma/client');
const { readDates, localPhone } = require(path.join(__dirname, '..', 'apps', 'api', 'dist', 'enrolment', 'identity-match.js'));

const prisma = new PrismaClient();
const BATCH = 5000;

const shape = (s) => s.replace(/[0-9]/g, '9').replace(/[A-Za-z]/g, 'a').slice(0, 24);

function blank() {
  return {
    records: 0,
    dobEmpty: 0,
    dobReadable: 0,
    dobUnreadable: 0,
    slashDayFirst: 0, // first part > 12: can only be a day
    slashMonthFirst: 0, // second part > 12: the export wrote the month first
    slashAmbiguous: 0, // both parts 1-12: read day first
    shapes: new Map(),
    withEnrolmentId: 0,
    withNin: 0,
    withPhone: 0,
    withNoIdentifier: 0,
  };
}

async function main() {
  const org = await prisma.organization.findFirst({ where: { slug: 'plaschema' }, select: { id: true } });
  if (!org) {
    console.error('No organization with slug "plaschema".');
    process.exit(1);
  }
  const by = new Map();
  let cursor = null;
  for (;;) {
    const rows = await prisma.enrolleeRecord.findMany({
      where: { organizationId: org.id },
      select: { id: true, scheme: true, dateOfBirth: true, enrollmentId: true, nin: true, phoneNumber: true },
      orderBy: { id: 'asc' },
      take: BATCH,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
    });
    if (!rows.length) break;
    for (const r of rows) {
      const k = r.scheme || '(none)';
      if (!by.has(k)) by.set(k, blank());
      const s = by.get(k);
      s.records++;
      const dob = String(r.dateOfBirth ?? '').trim();
      if (!dob) s.dobEmpty++;
      else if (readDates(dob).length) {
        s.dobReadable++;
        const m = /^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{2,4})$/.exec(dob);
        if (m) {
          const a = +m[1];
          const b = +m[2];
          if (a > 12) s.slashDayFirst++;
          else if (b > 12) s.slashMonthFirst++;
          else s.slashAmbiguous++;
        }
      } else {
        s.dobUnreadable++;
        const sh = shape(dob);
        s.shapes.set(sh, (s.shapes.get(sh) || 0) + 1);
      }
      const hasId = !!String(r.enrollmentId ?? '').trim();
      const hasNin = String(r.nin ?? '').replace(/\D/g, '').length === 11;
      const hasPhone = !!localPhone(r.phoneNumber);
      if (hasId) s.withEnrolmentId++;
      if (hasNin) s.withNin++;
      if (hasPhone) s.withPhone++;
      if (!hasId && !hasNin && !hasPhone) s.withNoIdentifier++;
    }
    cursor = rows[rows.length - 1].id;
  }

  if (!by.size) {
    console.log('No enrollee records for this organization.');
    return;
  }
  const pct = (n, d) => (d ? `${((100 * n) / d).toFixed(1)}%` : '-');
  let total = 0;
  for (const [scheme, s] of [...by.entries()].sort()) {
    total += s.records;
    console.log(`\n== ${scheme}: ${s.records} records`);
    console.log(`  date of birth readable  : ${s.dobReadable} (${pct(s.dobReadable, s.records)})`);
    console.log(`  date of birth empty     : ${s.dobEmpty} (${pct(s.dobEmpty, s.records)})`);
    console.log(`  date of birth unreadable: ${s.dobUnreadable} (${pct(s.dobUnreadable, s.records)})`);
    if (s.slashDayFirst + s.slashMonthFirst + s.slashAmbiguous) {
      console.log(`  slash dates             : day first ${s.slashDayFirst}, MONTH FIRST ${s.slashMonthFirst}, either ${s.slashAmbiguous} (read day first)`);
    }
    const top = [...s.shapes.entries()].sort((x, y) => y[1] - x[1]).slice(0, 8);
    if (top.length) console.log(`  unreadable shapes       : ${top.map(([k, v]) => `"${k}" x${v}`).join(', ')}`);
    console.log(`  can be looked up by     : enrolment no. ${pct(s.withEnrolmentId, s.records)}, NIN ${pct(s.withNin, s.records)}, phone ${pct(s.withPhone, s.records)}; none ${s.withNoIdentifier}`);
  }
  console.log(`\nTotal: ${total} records. Nothing was written.`);
}

main()
  .catch((e) => {
    console.error('Check failed:', e.message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
