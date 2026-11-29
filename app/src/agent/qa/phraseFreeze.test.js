// PHRASE-READER FREEZE (owner 2026-11-28): "Establish an enforceable architectural boundary against unnecessary new
// phrase-specific routing rules. Allow narrowly justified safety fixes where needed, subject to AUDIT."
//
// RULE (grow-never, ratchet-down): every metric in phraseFreeze.baseline.json is a CEILING.
//   - a metric above its ceiling → FAIL, unless the baseline's `exceptions` hold an approved entry covering exactly that
//     increase ({ file, metric, delta, reason, approvedBy: "AUDIT" | "owner", pr }; a malformed entry FAILS, never applies).
//   - a metric below its ceiling → PASS, with a reminder to ratchet the ceiling down.
// RATCHET (down only; refuses under CI and refuses while anything is over its ceiling):
//   (app/) node src/agent/qa/phraseFreezeRatchet.mjs
// This file: the rail's own unit tests + every STATIC metric (the reader buckets, the capability claims, routing.js's own
// GROUPS words, the v2 vocabulary) — no catalog import, ~1 s. phraseFreeze.routing.test.js holds the words a fully
// registered catalog arms on the groups. What is measured and why: docs/agent/PHRASE_FREEZE.md.
import { describe, it, expect } from 'vitest'
import {
  scanSource, claimMetrics, globToRegExp, isIgnoredPath, resolveBuckets, validateExceptions,
  compareMetrics, ratchetDown, filterMetrics, mergeMetrics, READER_METRICS, CLAIM_METRICS, REGISTERED_METRICS,
} from './phraseFreeze'
import { freezeSuite, measureSources, groupWords, ROUTING_FILE, VOCAB_FILE } from './phraseFreezeRepo'
import { GROUPS } from '../routing'
import vocabulary from '../nlm1/vocabulary.json'

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe('phrase freeze: the measurement', () => {
  it('ignores comments, blank lines and whitespace; counts code lines, literals and alternatives', () => {
    const a = scanSource('// a comment with "quotes" and /x|y/\nconst A = /\\b(?:one|two)\\b/  /* also | a comment */\n\n\nconst B = [\'x\', "y|z"]\n')
    expect([a.lines, a.literals, a.alternatives]).toEqual([2, 3, 2])
    // re-indenting, re-wrapping comments and blank lines move nothing
    const b = scanSource('/** a\n * block\n */\n    const A = /\\b(?:one|two)\\b/\n\n          const B = [\'x\',\n "y|z"]')
    expect([b.literals, b.alternatives]).toEqual([3, 2])
    expect(b.lines).toBe(3)                                          // the array re-wrapped onto two lines: lines only
  })

  it('tells a regex from a division, and reads template literals with nested expressions', () => {
    const s = scanSource('const r = a / b / c\nconst t = `x|${f(`in|${g}`) / 2}y`\nif (/a|b/.test(s)) return /c/\n')
    expect(s.literals).toBe(4)                                       // two templates, two regexes; no regex in a / b / c
    expect(s.alternatives).toBe(3)
    expect(s.lines).toBe(3)
  })

  it('a `|` escaped in a regex is not an alternative; a regex class may hold a slash', () => {
    expect(scanSource('const r = /a\\|b[/|]c/').alternatives).toBe(1)
  })

  it('an action id listed in a routing group is a reference, not a phrase literal', () => {
    expect(scanSource('const A = [\'stock.edgarFeed\', "chart.setSetting", \'pull up\', \'x.y z\']').literals).toBe(2)
  })

  it('counts instant-path claims from code only — never a comment or a string', () => {
    const c = claimMetrics('// fast: (t) => x\nexport default { fast: (t) => 1, fastWhole: true, note: "fast: no", fast(t) { return 2 } }\n/* fastWhole: true */')
    expect(c).toEqual({ fast: 2, fastWhole: 1 })
    expect(claimMetrics('const o = { fastWhole: false, breakfast: 1, fastCorrect: () => 0 }')).toEqual({ fast: 0, fastWhole: 0 })
  })

  it('globs: ** spans directories, * stays in one segment; tests and fixtures never count', () => {
    const re = globToRegExp('app/src/agent/**/*Phrases*.js')
    expect(re.test('app/src/agent/capabilities/alertPhrases.js')).toBe(true)
    expect(re.test('app/src/agent/newPhrases.js')).toBe(true)
    expect(re.test('app/src/agent/capabilities/alertPhrases.jsx')).toBe(false)
    expect(isIgnoredPath('app/src/agent/qa/f16Phrases.test.jsx')).toBe(true)
    expect(isIgnoredPath('app/src/agent/capabilities/__fixtures__/x.js')).toBe(true)
    const r = resolveBuckets({ buckets: [{ id: 'x', include: ['app/src/agent/**/*Phrases*.js', 'app/src/agent/gone.js'] }] },
      ['app/src/agent/aPhrases.js', 'app/src/agent/aPhrases.test.js'])
    expect([...r.files.keys()]).toEqual(['app/src/agent/aPhrases.js'])
    expect(r.missing).toEqual(['app/src/agent/gone.js (bucket x)'])
  })
})

describe('phrase freeze: the rule', () => {
  const base = { 'app/src/agent/deixis.js': { lines: 100, literals: 40, alternatives: 90 }, 'app/src/agent/capabilities/chart.js': { fast: 3, fastWhole: 2 } }
  const known = { 'app/src/agent/deixis.js': READER_METRICS, 'app/src/agent/capabilities/chart.js': CLAIM_METRICS }
  const good = { file: 'app/src/agent/deixis.js', metric: 'alternatives', delta: 2, reason: 'safety: a negation the rail must read', approvedBy: 'AUDIT', pr: 3120 }

  it('an increase FAILS', () => {
    const r = compareMetrics({ ...base, 'app/src/agent/deixis.js': { lines: 100, literals: 40, alternatives: 91 } }, base)
    expect(r.increases).toEqual([{ file: 'app/src/agent/deixis.js', metric: 'alternatives', baseline: 90, measured: 91, delta: 1, allowed: 0 }])
  })

  it('a new file matched by a bucket starts from 0, so any reader code in it FAILS', () => {
    const r = compareMetrics({ ...base, 'app/src/agent/capabilities/newPhrases.js': { lines: 5, literals: 2, alternatives: 1 } }, base)
    expect(r.increases.map(x => x.metric)).toEqual(['alternatives', 'lines', 'literals'])
  })

  it('a decrease PASSES (and is reported for the ratchet)', () => {
    const r = compareMetrics({ ...base, 'app/src/agent/capabilities/chart.js': { fast: 2, fastWhole: 2 } }, base)
    expect(r.increases).toEqual([])
    expect(r.decreases).toEqual([{ file: 'app/src/agent/capabilities/chart.js', metric: 'fast', baseline: 3, measured: 2 }])
  })

  it('a code re-wrap that adds lines but no literal or alternative is formatting, not a failure', () => {
    const r = compareMetrics({ ...base, 'app/src/agent/deixis.js': { lines: 104, literals: 40, alternatives: 90 } }, base)
    expect(r.increases).toEqual([])
    expect(r.formatting.map(x => x.metric)).toEqual(['lines'])
    const grew = compareMetrics({ ...base, 'app/src/agent/deixis.js': { lines: 104, literals: 41, alternatives: 90 } }, base)
    expect(grew.increases.map(x => x.metric)).toEqual(['lines', 'literals'])
  })

  it('an approved exception covers exactly its delta — no more', () => {
    const { ok, errors } = validateExceptions([good], known)
    expect(errors).toEqual([])
    const within = compareMetrics({ ...base, 'app/src/agent/deixis.js': { lines: 100, literals: 40, alternatives: 92 } }, base, ok)
    expect(within.increases).toEqual([])
    expect(within.covered).toHaveLength(1)
    const over = compareMetrics({ ...base, 'app/src/agent/deixis.js': { lines: 100, literals: 40, alternatives: 93 } }, base, ok)
    expect(over.increases).toHaveLength(1)
    // an exception for one metric never covers another
    const other = compareMetrics({ ...base, 'app/src/agent/deixis.js': { lines: 100, literals: 41, alternatives: 90 } }, base, ok)
    expect(other.increases.map(x => x.metric)).toEqual(['literals'])
  })

  it('a malformed exception is REJECTED (and so never applies)', () => {
    const cases = [
      [{ ...good, approvedBy: '' }, /approvedBy/],
      [{ ...good, approvedBy: 'pl' }, /approvedBy/],
      [Object.fromEntries(Object.entries(good).filter(([k]) => k !== 'approvedBy')), /missing "approvedBy"/],
      [{ ...good, reason: 'needed' }, /reason/],
      [{ ...good, delta: 0 }, /delta/],
      [{ ...good, delta: 2.5 }, /delta/],
      [{ ...good, pr: 'soon' }, /pr must/],
      [{ ...good, file: 'app/src/agent/notTracked.js' }, /not tracked/],
      [{ ...good, metric: 'fast' }, /metric "fast"/],
      [{ ...good, approvedBy: 'AUDIT', extra: 1 }, /unknown key "extra"/],
      ['not an object', /not an object/],
    ]
    for (const [e, why] of cases) {
      const { ok, errors } = validateExceptions([e], known)
      expect(ok).toEqual([])
      expect(errors.join('\n')).toMatch(why)
    }
    expect(validateExceptions({}, known).errors).toEqual(['`exceptions` must be an array'])
    expect(validateExceptions([{ ...good, pr: '#3120', approvedBy: 'owner', date: '2026-11-28' }], known).errors).toEqual([])
  })

  it('the ratchet only ever lowers, keeps what an exception still covers, and refuses while anything is over', () => {
    const now = { 'app/src/agent/deixis.js': { lines: 90, literals: 40, alternatives: 92 }, 'app/src/agent/capabilities/chart.js': { fast: 3, fastWhole: 1 } }
    const { ok } = validateExceptions([good], known)
    expect(ratchetDown(now, base, ok)).toEqual({
      'app/src/agent/deixis.js': { lines: 90, literals: 40, alternatives: 90 },
      'app/src/agent/capabilities/chart.js': { fast: 3, fastWhole: 1 },
    })
    expect(() => ratchetDown({ ...now, 'app/src/agent/deixis.js': { lines: 101, literals: 41, alternatives: 90 } }, base, ok)).toThrow(/only lowers/)
    // a tracked file that is gone drops out
    expect(Object.keys(ratchetDown({ 'app/src/agent/capabilities/chart.js': { fast: 1, fastWhole: 0 } }, base))).toEqual(['app/src/agent/capabilities/chart.js'])
  })
})


describe('phrase freeze: two test files own disjoint metrics of one baseline', () => {
  const keep = (k) => REGISTERED_METRICS.includes(k)
  const base = { 'app/src/agent/routing.js': { lines: 5, groups: 56, registeredWords: 10 }, 'app/src/agent/deixis.js': { lines: 3 } }
  it('filter keeps only the owned metrics; merge replaces only them', () => {
    expect(filterMetrics(base, keep)).toEqual({ 'app/src/agent/routing.js': { registeredWords: 10 } })
    expect(mergeMetrics(base, { 'app/src/agent/routing.js': { registeredWords: 9 } }, keep)).toEqual({
      'app/src/agent/deixis.js': { lines: 3 }, 'app/src/agent/routing.js': { lines: 5, groups: 56, registeredWords: 9 },
    })
  })
})

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// The repo: every static metric at or under its ceiling. (routing.js imported here is the BARE module: no capability has
// armed its own words, so `words` is routing.js's own GROUPS vocabulary.)
describe('phrase freeze: the repo is at or under its baseline (static metrics)', () => {
  freezeSuite({
    it, expect, label: 'static',
    owns: (k) => !REGISTERED_METRICS.includes(k),
    measure: (baseline) => {
      const r = measureSources(baseline)
      r.metrics[ROUTING_FILE] = { ...(r.metrics[ROUTING_FILE] || {}), groups: GROUPS.length, ...groupWords(GROUPS) }
      r.metrics[VOCAB_FILE] = { terms: Object.keys(vocabulary.terms || {}).length + Object.keys(vocabulary.entities || {}).length }
      return r
    },
  })
})
