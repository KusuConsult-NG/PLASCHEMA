#!/usr/bin/env node
/**
 * Streaming, Idempotent PLASCHEMA Enrollee Registry Importer.
 *
 * Imports Formal, BHCPF, Equity, and Informal CSV exports into the indexed
 * `enrollee_records` table (330k+ rows in ~20-30s) with full normalization of
 * statuses, genders, Nigerian phone numbers, and all 17 Plateau State LGAs.
 *
 * NEVER prints enrollee PII to stdout.
 *
 * Usage:
 *   DATABASE_URL=... node scripts/import-plaschema-enrollees.js \
 *     --formal "/path/formal.csv" \
 *     --bhcpf "/path/bhcpf.csv" \
 *     --equity "/path/equity.csv" \
 *     --informal "/path/informal.csv" \
 *     [--sync-facilities]
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');
const { PrismaClient } = require('@prisma/client');

const CANONICAL_LGAS = {
  'barkin ladi': 'Barkin Ladi',
  'barkin-ladi': 'Barkin Ladi',
  'barakin ladi': 'Barkin Ladi',
  'bassa': 'Bassa',
  'bokkos': 'Bokkos',
  'jos east': 'Jos East',
  'jos-east': 'Jos East',
  'jos north': 'Jos North',
  'jos-north': 'Jos North',
  'jos south': 'Jos South',
  'jos-south': 'Jos South',
  'kanam': 'Kanam',
  'kanke': 'Kanke',
  'langtang north': 'Langtang North',
  'langtang south': 'Langtang South',
  'mangu': 'Mangu',
  'mikang': 'Mikang',
  'pankshin': 'Pankshin',
  "qua'an pan": "Qua'an Pan",
  "qua'an-pan": "Qua'an Pan",
  "qua'an-pam": "Qua'an Pan",
  'quaan pan': "Qua'an Pan",
  'quaan-pan': "Qua'an Pan",
  'quaanpan': "Qua'an Pan",
  'riyom': 'Riyom',
  'shendam': 'Shendam',
  'wase': 'Wase',
};

function cleanStr(v) {
  if (v === undefined || v === null) return null;
  const s = String(v).replace(/\s+/g, ' ').trim();
  if (!s || /^(nil|nill|null|undefined|n\/a|none|-+)$/i.test(s)) return null;
  return s;
}

function normLga(v) {
  const s = cleanStr(v);
  if (!s || /^new_rec$/i.test(s)) return null;
  const key = s.toLowerCase().replace(/[’`]/g, "'").replace(/\s+/g, ' ').trim();
  return CANONICAL_LGAS[key] || null;
}

function normGender(v) {
  const s = cleanStr(v);
  if (!s) return null;
  const low = s.toLowerCase();
  if (low === 'f' || low === 'female') return 'Female';
  if (low === 'm' || low === 'male') return 'Male';
  return null;
}

function normStatus(v) {
  const s = cleanStr(v);
  if (!s) return 'PENDING';
  const low = s.toLowerCase();
  if (low === 'approved' || low === 'active' || low === 'approved/active') return 'ACTIVE';
  if (low === 'pending') return 'PENDING';
  if (low === 'inactive' || low === 'expired') return 'INACTIVE';
  if (low === 'not_enrolled' || low === 'not enrolled') return 'NOT_ENROLLED';
  if (low === 'declined' || low === 'disapproved' || low === 'rejected') return 'DECLINED';
  if (low === 'retired') return 'RETIRED';
  return 'PENDING';
}

function normPhone(v) {
  const s = cleanStr(v);
  if (!s) return null;
  const digits = s.replace(/\D/g, '');
  if (digits.length === 10 && /^[789]/.test(digits)) return '0' + digits;
  if (digits.length === 13 && digits.startsWith('234')) return '0' + digits.slice(3);
  if (digits.length >= 10 && digits.length <= 15) return digits;
  return null;
}

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function parseArgs(argv) {
  const args = { files: [], syncFacilities: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--formal' && argv[i + 1]) args.files.push({ scheme: 'FORMAL', file: argv[++i] });
    else if (a === '--bhcpf' && argv[i + 1]) args.files.push({ scheme: 'BHCPF', file: argv[++i] });
    else if (a === '--equity' && argv[i + 1]) args.files.push({ scheme: 'EQUITY', file: argv[++i] });
    else if (a === '--informal' && argv[i + 1]) args.files.push({ scheme: 'INFORMAL', file: argv[++i] });
    else if (a === '--sync-facilities') args.syncFacilities = true;
  }
  return args;
}

function loadFacilityLgaSeed() {
  const map = new Map();
  const seedPath = path.resolve(__dirname, '../data/plaschema-facilities.json');
  if (fs.existsSync(seedPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(seedPath, 'utf8'));
      for (const f of parsed.facilities || []) {
        if (f.name && f.lga) map.set(f.name.trim().toLowerCase(), f.lga);
      }
    } catch {
      /* ignore */
    }
  }
  return map;
}

async function streamCsv(filePath, onRow) {
  const rl = readline.createInterface({
    input: fs.createReadStream(filePath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });
  let headers = null;
  let rowIdx = 0;
  for await (const rawLine of rl) {
    const line = rowIdx === 0 ? rawLine.replace(/^\uFEFF/, '') : rawLine;
    if (!line.trim()) continue;
    const cols = parseCsvLine(line);
    if (!headers) {
      headers = cols.map((h) => h.trim());
      continue;
    }
    const obj = {};
    for (let i = 0; i < headers.length; i++) {
      obj[headers[i]] = cols[i] ?? '';
    }
    rowIdx++;
    await onRow(obj, rowIdx);
  }
  return rowIdx;
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.files.length === 0) {
    console.error('Usage: node scripts/import-plaschema-enrollees.js --formal <csv> --bhcpf <csv> --equity <csv> --informal <csv> [--sync-facilities]');
    process.exit(1);
  }

  // Import BHCPF and EQUITY first so their LGA columns populate the facility -> LGA map
  // before FORMAL and INFORMAL (whose LGA columns are blank) are processed.
  const order = { BHCPF: 1, EQUITY: 2, INFORMAL: 3, FORMAL: 4 };
  args.files.sort((a, b) => (order[a.scheme] || 9) - (order[b.scheme] || 9));

  const prisma = new PrismaClient();
  const org =
    (await prisma.organization.findFirst({ where: { name: { contains: 'PLASCHEMA', mode: 'insensitive' } } })) ||
    (await prisma.organization.findFirst({ orderBy: { createdAt: 'asc' } }));
  if (!org) throw new Error('No organization found in database.');

  const facilityToLga = loadFacilityLgaSeed();
  const discoveredFacilities = new Map(); // lowerName -> { name, lga }
  const BATCH_SIZE = 2500;
  const startedAll = Date.now();
  let grandTotal = 0;

  for (const { scheme, file } of args.files) {
    const started = Date.now();
    let batch = [];
    let inserted = 0;
    const seenKeys = new Map();

    const flush = async () => {
      if (batch.length === 0) return;
      const res = await prisma.enrolleeRecord.createMany({
        data: batch,
        skipDuplicates: true,
      });
      inserted += res.count;
      batch = [];
    };

    const rowCount = await streamCsv(file, async (r, idx) => {
      const enrollmentId = cleanStr(r['Enrollment ID'] || r['Enrolment ID'] || r['Entity ID']);
      const fullName =
        cleanStr(r['Full Name']) ||
        [cleanStr(r['First Name']), cleanStr(r['Middle Name']), cleanStr(r['Last Name'])].filter(Boolean).join(' ') ||
        'Unnamed Enrollee';
      const entityType = cleanStr(r['Entity Type']);
      const facilityName = cleanStr(r['Facility of Choice'] || r['Facility Name']);
      let lga = normLga(r['LGA of Residence']);

      if (facilityName) {
        const key = facilityName.toLowerCase();
        if (lga && !facilityToLga.has(key)) facilityToLga.set(key, lga);
        if (!lga && facilityToLga.has(key)) lga = facilityToLga.get(key);
        if (!discoveredFacilities.has(key)) {
          discoveredFacilities.set(key, { name: facilityName, lga: lga || null });
        } else if (lga && !discoveredFacilities.get(key).lga) {
          discoveredFacilities.get(key).lga = lga;
        }
      }

      const phoneNumber = normPhone(r['Phone Number'] || r['Phone']);
      const dob = cleanStr(r['Date of Birth']);
      const rawStatus = cleanStr(r['Status']);
      const status = normStatus(rawStatus);

      // Deterministic key: unique even for Formal dependents sharing Entity ID
      const baseSig = `${scheme}|${enrollmentId || ''}|${entityType || ''}|${fullName.toLowerCase()}|${phoneNumber || ''}|${dob || ''}`;
      const occ = (seenKeys.get(baseSig) || 0) + 1;
      seenKeys.set(baseSig, occ);
      const externalKey = `${scheme}:${crypto.createHash('sha1').update(`${baseSig}|#${occ}`).digest('hex').slice(0, 20)}`;

      batch.push({
        organizationId: org.id,
        externalKey,
        enrollmentId,
        scheme,
        entityType,
        category: cleanStr(r['Category']),
        sectorName: cleanStr(r['Sector Name']),
        subSectorName: cleanStr(r['Sub Sector Name'] || r['Sub-sector Name']),
        title: cleanStr(r['Title']),
        fullName,
        gender: normGender(r['Gender']),
        maritalStatus: cleanStr(r['Marital Status']),
        dateOfBirth: dob,
        phoneNumber,
        nin: cleanStr(r['NIN']),
        bloodGroup: cleanStr(r['Blood Group']),
        genotype: cleanStr(r['Genotype']),
        address: cleanStr(r['Address']),
        ward: cleanStr(r['Ward']),
        lga,
        facilityName,
        hmo: cleanStr(r['HMO'] || r['HMO Name']) || 'PLASCHEMA',
        status,
        rawStatus,
        enrolledAt: cleanStr(r['Created At']),
      });

      if (batch.length >= BATCH_SIZE) {
        await flush();
      }
    });

    await flush();
    grandTotal += inserted;
    const secs = ((Date.now() - started) / 1000).toFixed(1);
    console.log(`[${scheme}] processed=${rowCount.toLocaleString()} inserted=${inserted.toLocaleString()} time=${secs}s`);
  }

  let syncedFacilities = 0;
  if (args.syncFacilities) {
    const existing = await prisma.serviceLocation.findMany({
      where: { organizationId: org.id },
      select: { name: true },
    });
    const existingSet = new Set(existing.map((e) => e.name.trim().toLowerCase()));
    const toCreate = [];
    for (const [key, fac] of discoveredFacilities.entries()) {
      if (!existingSet.has(key) && fac.lga) {
        toCreate.push({
          organizationId: org.id,
          name: fac.name,
          lga: fac.lga,
          kind: /^PHC\b/i.test(fac.name) ? 'PRIMARY HEALTHCARE CENTRE' : 'ACCREDITED FACILITY',
          isActive: true,
        });
      }
    }
    if (toCreate.length > 0) {
      const res = await prisma.serviceLocation.createMany({ data: toCreate, skipDuplicates: true });
      syncedFacilities = res.count;
    }
  }

  const totalInDb = await prisma.enrolleeRecord.count({ where: { organizationId: org.id } });
  const totalSecs = ((Date.now() - startedAll) / 1000).toFixed(1);
  console.log(`\nDONE org=${org.name} newlyInserted=${grandTotal.toLocaleString()} totalInRegistry=${totalInDb.toLocaleString()} syncedFacilities=${syncedFacilities} elapsed=${totalSecs}s`);
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('Import failed:', err.message);
  process.exit(1);
});
