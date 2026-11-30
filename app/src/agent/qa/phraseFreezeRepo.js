// PHRASE-READER FREEZE — the repo half: walk app/src/agent, measure, enforce, ratchet. Used by the two test files that
// hold the baseline (phraseFreeze.test.js: everything static, fast; phraseFreeze.routing.test.js: the routing words a
// fully registered catalog arms). Test-only (node:fs); nothing in the product imports it.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  readerMetrics, claimMetrics, resolveBuckets, validateExceptions, compareMetrics, filterMetrics,
  nextCeilings, hardMaxViolations, HARD_MAX, FREEZE_RULE, READER_METRICS, CLAIM_METRICS, ROUTING_METRICS, REGISTERED_METRICS, VOCAB_METRICS,
} from './phraseFreeze'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ENV = globalThis.process?.env || {}
export const BASELINE = path.join(HERE, 'phraseFreeze.baseline.json')
export const REPO = path.join(HERE, '..', '..', '..', '..')
export const ROUTING_FILE = 'app/src/agent/routing.js'
export const VOCAB_FILE = 'app/src/agent/nlm1/vocabulary.json'

export const pipes = (t) => { let c = 0; for (let j = 0; j < t.length; j++) if (t[j] === '|' && t[j - 1] !== '\\') c++; return c }

/** Every repo-relative path under app/src/agent (forward slashes, sorted). */
export function agentPaths() {
  const out = []
  const walk = (abs, rel) => {
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      if (e.name === 'node_modules') continue
      if (e.isDirectory()) walk(path.join(abs, e.name), `${rel}/${e.name}`)
      else out.push(`${rel}/${e.name}`)
    }
  }
  walk(path.join(REPO, 'app', 'src', 'agent'), 'app/src/agent')
  return out.sort()
}

/** Word regexes across GROUPS (each group's `words` and `vocab`): { words, wordAlternatives }. */
export function groupWords(groups) {
  let words = 0
  let wordAlternatives = 0
  for (const g of groups) for (const re of [...(g.words || []), ...(g.vocab || [])]) { words++; wordAlternatives += pipes(re.source) }
  return { words, wordAlternatives }
}

/** Static measurement of the buckets and claims: { metrics, known, missing }. */
export function measureSources(baseline) {
  const { files, missing } = resolveBuckets(baseline, agentPaths())
  const metrics = {}
  const known = {}
  for (const [file, kind] of files) {
    const src = fs.readFileSync(path.join(REPO, file), 'utf8')
    const m = {}
    if (kind.includes('reader')) Object.assign(m, readerMetrics(src))
    if (kind.includes('claims')) {
      const c = claimMetrics(src)
      // a capability file with no claim is not written down (absent = 0), so the map stays small
      if (kind.includes('reader') || c.fast || c.fastWhole) Object.assign(m, c)
      known[file] = [...(kind.includes('reader') ? READER_METRICS : []), ...CLAIM_METRICS]
    } else known[file] = [...READER_METRICS]
    if (Object.keys(m).length) metrics[file] = m
  }
  // the routing metrics are known whichever test file measures them, so an exception for one validates in both
  known[ROUTING_FILE] = [...(known[ROUTING_FILE] || []), ...ROUTING_METRICS, ...REGISTERED_METRICS]
  known[VOCAB_FILE] = [...VOCAB_METRICS]
  return { metrics, known, missing }
}

export function bucketTotals(baseline, metrics) {
  const rows = []
  for (const b of baseline.buckets) {
    const res = resolveBuckets({ buckets: [b] }, Object.keys(metrics))
    const sum = { lines: 0, literals: 0, alternatives: 0 }
    for (const f of res.files.keys()) for (const k of Object.keys(sum)) sum[k] += metrics[f]?.[k] || 0
    rows.push(`${b.id}: ${sum.lines} lines · ${sum.literals} literals · ${sum.alternatives} alternatives (${res.files.size} files)`)
  }
  let fast = 0
  let fastWhole = 0
  for (const m of Object.values(metrics)) { fast += m.fast || 0; fastWhole += m.fastWhole || 0 }
  rows.push(`capability claims: fast ${fast} · fastWhole ${fastWhole}`)
  const r = metrics[ROUTING_FILE] || {}
  if ('groups' in r) rows.push(`routing (v1 source): ${r.groups} groups · ${r.words} words · ${r.wordAlternatives} word alternatives`)
  if ('registeredWords' in r) rows.push(`routing (whole catalog registered): ${r.registeredWords} words · ${r.registeredWordAlternatives} word alternatives`)
  if (metrics[VOCAB_FILE]) rows.push(`routing v2 vocabulary: ${metrics[VOCAB_FILE].terms} terms`)
  return rows
}

/**
 * The enforcing tests (or, with UPDATE_PHRASE_FREEZE=1, the ratchet) for the metrics `owns(metric)` accepts.
 * `measure()` → { metrics, known, missing }; `known` must name every tracked file's metrics (exceptions validate on it).
 */
export function freezeSuite({ it, expect, label, owns, measure }) {
  const baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8'))
  const t0 = Date.now()
  const { metrics: all, known, missing } = measure(baseline)
  const ms = Date.now() - t0
  const measured = filterMetrics(all, owns)
  const ceiling = filterMetrics(baseline.metrics, owns)

  if (ENV.UPDATE_PHRASE_FREEZE === '1') {
    it(`RATCHET the ${label} ceilings down (local only)`, () => {
      if (ENV.CI) throw new Error('UPDATE_PHRASE_FREEZE is refused under CI: the baseline is only ever lowered by hand, in a reviewed PR')
      const { ok, errors } = validateExceptions(baseline.exceptions, known)
      if (errors.length) throw new Error(`fix the malformed exceptions first:\n  ${errors.join('\n  ')}`)
      const init = !Object.keys(ceiling).length
      if (init && ENV.PHRASE_FREEZE_INIT !== '1') throw new Error(`the baseline has no ${label} metrics; the first ones are written with PHRASE_FREEZE_INIT=1 (once, reviewed by AUDIT)`)
      // (HARD_MAX) an INIT / re-init can never write deixis.js or routing.js above their hard maximum: nextCeilings refuses
      const next = { ...baseline, metrics: nextCeilings({ baselineMetrics: baseline.metrics, measured, ceiling, exceptions: ok, init, keep: owns }) }
      // a bucket entry naming a file that is gone is dropped (downward: it measures 0)
      next.buckets = baseline.buckets.map(b => ({ ...b, include: b.include.filter(p => p.includes('*') || fs.existsSync(path.join(REPO, p))) }))
      fs.writeFileSync(BASELINE, JSON.stringify(next, null, 1) + '\n')
      console.log(`[phrase freeze] ${label} ceilings written:\n  ${bucketTotals(next, next.metrics).join('\n  ')}`)
    })
    return
  }

  it(`${label}: the baseline names its buckets, and every file it names exists`, () => {
    expect(Array.isArray(baseline.buckets) && baseline.buckets.length > 0).toBe(true)
    if (missing.length) {
      throw new Error(`[phrase freeze] a reader file the baseline names is gone: ${missing.join(', ')}. If it was deleted, run the ratchet ` +
        '((app/) node src/agent/qa/phraseFreezeRatchet.mjs) to drop it. If it was RENAMED or split, put the new path in its bucket: moving reader ' +
        'code out of a bucket does not take it out of the freeze.')
    }
  })

  it(`${label}: every exception is well-formed and unexpired (approvedBy "AUDIT" or "owner" — the owner for deixis.js, a reason, an exact delta, the PR, an expires date; no new deixis.js exception)`, () => {
    const { errors } = validateExceptions(baseline.exceptions, known)
    if (errors.length) throw new Error(`[phrase freeze] malformed exception(s); none of them applies:\n  ${errors.join('\n  ')}\n\n${FREEZE_RULE}`)
  })

  it(`${label}: no ceiling in the baseline is above HARD_MAX (deixis.js, routing.js)`, () => {
    const over = hardMaxViolations(filterMetrics(baseline.metrics, owns), HARD_MAX)
    if (over.length) {
      throw new Error(`[phrase freeze] a ceiling is above its HARD_MAX (a hand-edited or re-initialised baseline cannot raise it):\n  ${
        over.map(r => `${r.file} ${r.metric}: ${r.ceiling} > ${r.max}`).join('\n  ')}`)
    }
  })

  it(`${label}: no metric is above its ceiling`, () => {
    if (!Object.keys(ceiling).length) throw new Error(`[phrase freeze] the baseline holds no ${label} metrics`)
    const { ok } = validateExceptions(baseline.exceptions, known)
    const cmp = compareMetrics(measured, ceiling, ok)
    console.log(`[phrase freeze] ${label} measured in ${ms} ms:\n  ${bucketTotals(baseline, measured).join('\n  ')}`)
    if (cmp.covered.length) console.log(`[phrase freeze] increases covered by approved exceptions:\n  ${cmp.covered.map(r => `${r.file} ${r.metric}: ${r.baseline} → ${r.measured} (exception +${r.allowed})`).join('\n  ')}`)
    if (cmp.formatting.length) console.log(`[phrase freeze] lines rose with no new literal or alternative (re-wrapped code or listed action ids, not a failure):\n  ${cmp.formatting.map(r => `${r.file}: ${r.baseline} → ${r.measured}`).join('\n  ')}`)
    if (cmp.decreases.length) {
      console.log(`[phrase freeze] ${cmp.decreases.length} metric(s) went DOWN; ratchet the ceiling in this PR: (app/) node src/agent/qa/phraseFreezeRatchet.mjs\n  ` +
        cmp.decreases.map(r => `${r.file} ${r.metric}: ${r.baseline} → ${r.measured}`).join('\n  '))
    }
    if (cmp.increases.length) {
      const over = (r) => r.measured - r.baseline - r.allowed
      const rows = cmp.increases.map(r => `${r.file} ${r.metric}: ceiling ${r.baseline}${r.allowed ? ` (+${r.allowed} approved)` : ''} → now ${r.measured} (+${over(r)})`)
      const example = cmp.increases.map(r => JSON.stringify({ file: r.file, metric: r.metric, delta: over(r), reason: '<the safety defect this fixes, and why the model path cannot>', approvedBy: r.file === 'app/src/agent/deixis.js' ? 'owner' : 'AUDIT', pr: 0, expires: '<YYYY-MM-DD: when it must be retired>' }))
      throw new Error(`[phrase freeze] ${cmp.increases.length} metric(s) GREW:\n  ${rows.join('\n  ')}\n\n${FREEZE_RULE}\n\n` +
        `If this is a narrowly justified safety fix, add to "exceptions" in app/src/agent/qa/phraseFreeze.baseline.json (AUDIT verifies it):\n  ${example.join(',\n  ')}`)
    }
  })
}
