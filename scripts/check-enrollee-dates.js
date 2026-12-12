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

const THIS_YEAR = new Date().getUTCFullYear();
const daysIn = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

function yearFirst(s, dob, readable) {
  const m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(dob);
  if (!m) return;
  const y = +m[1];
  const a = +m[2];
  const b = +m[3];
  if (y < 1900) s.years.before1900++;
  else if (y < 1940) s.years.y1900to1939++;
  else if (y < 2010) s.years.y1940to2009++;
  else if (y <= THIS_YEAR) s.years.y2010toNow++;
  else s.years.future++;
  if (b > 12 && a <= 12) s.isoLastOver12++;
  else if (a > 12 && b <= 12) s.isoMiddleOver12++;
  else if (a <= 12 && b <= 12) s.isoBothUpTo12++;
  if (readable) return;
  const r = s.rejected;
  if (y < 1900) r.yearBefore1900++;
  else if (y > 2100 || y > THIS_YEAR) r.yearInFuture++;
  else if (a === 0 || b === 0) r.monthOrDayZero++;
  else if (a > 12) r.middleOver12++;
  else if (b > daysIn(y, a)) r.dayTooLargeForMonth++;
  else r.other++;
}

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
    // Year-first dates (1985-03-04): which slot holds the day? A value over 12
    // in the last slot proves year-month-day; one in the middle slot proves
    // year-day-month.
    isoLastOver12: 0,
    isoMiddleOver12: 0,
    isoBothUpTo12: 0,
    // Why a year-first date is rejected (each date counted once, first reason).
    rejected: { yearBefore1900: 0, yearInFuture: 0, monthOrDayZero: 0, middleOver12: 0, dayTooLargeForMonth: 0, other: 0 },
    // Years of every year-first date, readable or not.
    years: { before1900: 0, y1900to1939: 0, y1940to2009: 0, y2010toNow: 0, future: 0 },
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
        yearFirst(s, dob, true);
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
        yearFirst(s, dob, false);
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
    const iso = s.isoLastOver12 + s.isoMiddleOver12 + s.isoBothUpTo12;
    if (iso) {
      console.log(`  year-first dates        : day in LAST slot ${s.isoLastOver12} (year-month-day), day in MIDDLE slot ${s.isoMiddleOver12} (year-day-month), either ${s.isoBothUpTo12}`);
      const y = s.years;
      console.log(`  years                   : before 1900 ${y.before1900}, 1900-1939 ${y.y1900to1939}, 1940-2009 ${y.y1940to2009}, 2010-${THIS_YEAR} ${y.y2010toNow}, future ${y.future}`);
    }
    const rj = Object.entries(s.rejected).filter(([, v]) => v);
    if (rj.length) console.log(`  why rejected            : ${rj.map(([k, v]) => `${k} ${v}`).join(', ')}`);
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
