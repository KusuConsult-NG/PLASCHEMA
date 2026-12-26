/**
 * scripts/check-live-facts.js: npm run facts:live
 *
 * Does the running server tell callers what this release says? Compares the
 * greeting, the persona, the FAQs, the knowledge documents and the search index
 * with what `setup-plaschema.js --apply` would write. Reads only. The deploy
 * workflow's setup-report prints the same list; a deploy itself writes none of it.
 */
const fs = require('fs');
const path = require('path');

const KB_DIR = path.join(__dirname, 'plaschema-knowledge-base');

/** The knowledge documents this release carries. */
function wantedDocuments() {
  return fs.readdirSync(KB_DIR).filter((f) => f.endsWith('.md')).sort().map((file) => ({
    file,
    title: file.replace(/^\d+-/, '').replace(/-/g, ' ').replace('.md', '').replace(/\b\w/g, (c) => c.toUpperCase()),
    content: fs.readFileSync(path.join(KB_DIR, file), 'utf8'),
  }));
}

/**
 * A document cut at its own headings and questions, nothing left out or added: joined again, the sections are the
 * document. Each is one passage of the search index. A whole document as one passage matched no short question
 * well: practice callers (24 Dec 2026) were told "I don't have that information" about answers written in it.
 */
function sections(content) {
  const out = [''];
  for (const line of content.split(/(?<=\n)/)) {
    const starts = /^## /.test(line) || /^\*\*Q:/.test(line);
    // A heading with nothing under it yet stays with what follows it.
    if (starts && out[out.length - 1].replace(/^#.*$|^-+$/gm, '').trim()) out.push('');
    out[out.length - 1] += line;
  }
  return out;
}

const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
const some = (list) => `${list.slice(0, 3).join('; ')}${list.length > 3 ? `; and ${list.length - 3} more` : ''}`;
const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

/**
 * What the server holds that this release does not say.
 * live: { aiPersonaPrompt, welcomeMessage, faqs: [{question, answer, isActive}],
 *         documents: [{title, chunks}], search: [text] or null }
 */
function differences(live) {
  const { FAQS, PERSONA_PROMPT, WELCOME_MESSAGE } = require('./setup-plaschema');
  const { checkText, loadRecords } = require('./official-facts');
  const out = [];
  if (live.welcomeMessage !== WELCOME_MESSAGE) out.push("The greeting is not this release's.");
  if (live.aiPersonaPrompt !== PERSONA_PROMPT) out.push("The assistant's instructions are not this release's.");

  const faqs = FAQS.filter((f) => !live.faqs.some((h) => h.isActive !== false && same(h.question, f.q) && h.answer === f.a));
  if (faqs.length) out.push(`${count(faqs.length, 'FAQ answer')} missing or old: ${some(faqs.map((f) => f.q))}`);

  const wanted = wantedDocuments();
  const docs = wanted.filter((d) => !live.documents.some((h) => h.title === d.title && h.chunks.join('') === d.content));
  if (docs.length) out.push(`${count(docs.length, 'document')} missing or old: ${some(docs.map((d) => d.title))}.`);

  // What staff wrote is theirs to word, but not to give a price or a number the record does not have.
  const records = loadRecords();
  for (const f of live.faqs) {
    if (f.isActive === false || FAQS.some((o) => same(o.q, f.question))) continue;
    out.push(...checkText(`Correct on the FAQ page: "${f.question}"`, f.answer, records));
  }

  if (!live.search) out.push('The search index could not be read, so it was not checked.');
  else {
    const missing = wanted.filter((d) => !sections(d.content).every((s) => live.search.includes(s)));
    if (missing.length) out.push(`The search index does not hold ${count(missing.length, 'document')} as this release has them: ${some(missing.map((d) => d.title))}.`);
  }
  return out;
}

/** Every passage in the organisation's search index, or null when it cannot be read. */
async function searchPassages(orgId) {
  const url = process.env.QDRANT_URL || 'http://localhost:6333';
  const headers = { 'content-type': 'application/json', ...(process.env.QDRANT_API_KEY ? { 'api-key': process.env.QDRANT_API_KEY } : {}) };
  const out = [];
  try {
    for (let offset = null; ; ) {
      const res = await fetch(`${url}/collections/org_${orgId}/points/scroll`, {
        method: 'POST', headers, signal: AbortSignal.timeout(15_000),
        body: JSON.stringify({ limit: 256, with_payload: ['content'], with_vector: false, ...(offset ? { offset } : {}) }),
      });
      if (!res.ok) return null;
      const { result } = await res.json();
      out.push(...result.points.map((p) => p.payload?.content ?? ''));
      offset = result.next_page_offset;
      if (!offset) return out;
    }
  } catch {
    return null;
  }
}

/** The differences on the server `prisma` is connected to. */
async function liveDifferences(prisma, orgId) {
  const org = await prisma.organization.findUnique({ where: { id: orgId }, select: { welcomeMessage: true, aiPersonaPrompt: true } });
  const documents = await prisma.knowledgeDocument.findMany({
    where: { organizationId: orgId },
    select: { title: true, chunks: { select: { content: true }, orderBy: { chunkIndex: 'asc' } } },
  });
  return differences({
    ...org,
    faqs: await prisma.faqEntry.findMany({ where: { organizationId: orgId }, select: { question: true, answer: true, isActive: true } }),
    documents: documents.map((d) => ({ title: d.title, chunks: d.chunks.map((c) => c.content) })),
    search: await searchPassages(orgId),
  });
}

module.exports = { differences, liveDifferences, sections, wantedDocuments };

if (require.main === module) {
  (async () => {
    require(path.join(__dirname, '..', 'apps', 'api', 'dist', 'config', 'load-env.js'));
    const { PrismaClient } = require('@prisma/client');
    const prisma = new PrismaClient();
    try {
      const org = await prisma.organization.findFirst({ where: { slug: 'plaschema' }, select: { id: true } });
      if (!org) throw new Error('No organization with slug "plaschema".');
      const found = await liveDifferences(prisma, org.id);
      for (const f of found) console.log(`✘ ${f}`);
      console.log(found.length ? '\nRun the setup with --apply to bring them up to date.' : "✓ The server says what this release's records say.");
      if (found.length) process.exitCode = 1;
    } finally {
      await prisma.$disconnect();
    }
  })().catch((err) => {
    console.error(`Could not check: ${err.message}`);
    process.exitCode = 1;
  });
}
