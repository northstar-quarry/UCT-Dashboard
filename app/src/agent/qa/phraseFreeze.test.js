// PHRASE-READER FREEZE (owner 2026-11-28): "Establish an enforceable architectural boundary against unnecessary new
// phrase-specific routing rules. Allow narrowly justified safety fixes where needed, subject to AUDIT."
//
// RULE (grow-never, ratchet-down): every metric in phraseFreeze.baseline.json is a CEILING.
//   - a metric above its ceiling → FAIL, unless the baseline's `exceptions` hold an approved entry covering exactly that
//     increase ({ file, metric, delta, reason, approvedBy: "AUDIT" | "owner", pr, expires }; a malformed or EXPIRED entry
//     FAILS, never applies; deixis.js: the owner only, and no new exception — anti-creep R1–R3, see validateExceptions).
//   - a metric below its ceiling → PASS, with a reminder to ratchet the ceiling down.
// RATCHET (down only; refuses under CI and refuses while anything is over its ceiling):
//   (app/) node src/agent/qa/phraseFreezeRatchet.mjs
// This file: the rail's own unit tests + every STATIC metric (the reader buckets, the capability claims, routing.js's own
// GROUPS words, the v2 vocabulary) — no catalog import, ~1 s. phraseFreeze.routing.test.js holds the words a fully
// registered catalog arms on the groups. What is measured and why: docs/agent/PHRASE_FREEZE.md.
import { describe, it, expect } from 'vitest'
import {
  scanSource, claimMetrics, globToRegExp, isIgnoredPath, resolveBuckets, validateExceptions, DEIXIS_FILE, DEIXIS_GRANDFATHERED,
  HARD_MAX, hardMaxViolations, nextCeilings,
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
  // (anti-creep R2/R3: deixis.js takes no new exception, so the generic rule is shown on another reader file)
  const P = 'app/src/agent/capabilities/chartPhrases.js'
  const base = { 'app/src/agent/deixis.js': { lines: 100, literals: 40, alternatives: 90 }, [P]: { lines: 100, literals: 40, alternatives: 90 },
    'app/src/agent/capabilities/chart.js': { fast: 3, fastWhole: 2 } }
  const known = { 'app/src/agent/deixis.js': READER_METRICS, [P]: READER_METRICS, 'app/src/agent/capabilities/chart.js': CLAIM_METRICS }
  const TODAY = '2026-11-29'
  const good = { file: P, metric: 'alternatives', delta: 2, reason: 'safety: a negation the rail must read', approvedBy: 'AUDIT', pr: 3120, expires: '2026-12-21' }
  const v = (list) => validateExceptions(list, known, { today: TODAY })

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
    const { ok, errors } = v([good])
    expect(errors).toEqual([])
    const within = compareMetrics({ ...base, [P]: { lines: 100, literals: 40, alternatives: 92 } }, base, ok)
    expect(within.increases).toEqual([])
    expect(within.covered).toHaveLength(1)
    const over = compareMetrics({ ...base, [P]: { lines: 100, literals: 40, alternatives: 93 } }, base, ok)
    expect(over.increases).toHaveLength(1)
    // an exception for one metric never covers another
    const other = compareMetrics({ ...base, [P]: { lines: 100, literals: 41, alternatives: 90 } }, base, ok)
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
      [Object.fromEntries(Object.entries(good).filter(([k]) => k !== 'expires')), /missing "expires"/],
    ]
    for (const [e, why] of cases) {
      const { ok, errors } = v([e])
      expect(ok).toEqual([])
      expect(errors.join('\n')).toMatch(why)
    }
    expect(validateExceptions({}, known).errors).toEqual(['`exceptions` must be an array'])
    expect(v([{ ...good, pr: '#3120', approvedBy: 'owner', date: '2026-11-28' }]).errors).toEqual([])
  })

  it('the ratchet only ever lowers, keeps what an exception still covers, and refuses while anything is over', () => {
    const now = { 'app/src/agent/deixis.js': { lines: 100, literals: 40, alternatives: 90 }, [P]: { lines: 90, literals: 40, alternatives: 92 },
      'app/src/agent/capabilities/chart.js': { fast: 3, fastWhole: 1 } }
    const { ok } = v([good])
    expect(ratchetDown(now, base, ok)).toEqual({
      'app/src/agent/deixis.js': { lines: 100, literals: 40, alternatives: 90 },
      [P]: { lines: 90, literals: 40, alternatives: 90 },
      'app/src/agent/capabilities/chart.js': { fast: 3, fastWhole: 1 },
    })
    expect(() => ratchetDown({ ...now, [P]: { lines: 101, literals: 41, alternatives: 90 } }, base, ok)).toThrow(/only lowers/)
    // a tracked file that is gone drops out
    expect(Object.keys(ratchetDown({ 'app/src/agent/capabilities/chart.js': { fast: 1, fastWhole: 0 } }, base))).toEqual(['app/src/agent/capabilities/chart.js'])
  })
  // ── ANTI-CREEP (P0.2 freeze-debt record, AUDIT 11-29): R1 expires, R2 deixis.js needs the owner, R3 no new deixis.js exception
  it('R1: an exception past its `expires` date is REJECTED, so the grown metric turns the freeze RED', () => {
    const grown = { ...base, [P]: { lines: 100, literals: 40, alternatives: 92 } }
    expect(compareMetrics(grown, base, v([good]).ok).increases).toEqual([])                       // before it expires: covered
    const late = validateExceptions([good], known, { today: '2026-12-22' })
    expect(late.ok).toEqual([])
    expect(late.errors.join('\n')).toMatch(/expired on 2026-12-21/)
    expect(compareMetrics(grown, base, late.ok).increases.map(x => x.metric)).toEqual(['alternatives'])   // RED
    expect(validateExceptions([good], known, { today: '2026-12-21' }).errors).toEqual([])               // the last valid day
    for (const bad of ['2026-13-01', '2026-02-30', '21-12-2026', '', 20261221]) {
      expect(v([{ ...good, expires: bad }]).errors.join('\n')).toMatch(/expires must be a real date/)
    }
    // the default `today` is the real date: an entry that expired in the past never applies
    expect(validateExceptions([{ ...good, expires: '2000-01-01' }], known).ok).toEqual([])
  })
  it('R2: a deixis.js exception requires the OWNER — AUDIT alone is rejected', () => {
    const d = { ...good, file: DEIXIS_FILE, pr: 3303, expires: '2026-12-21' }
    expect(v([{ ...d, approvedBy: 'AUDIT' }]).errors.join('\n')).toMatch(/requires the owner/)
    expect(v([{ ...d, approvedBy: 'owner' }]).errors).toEqual([])
    expect(v([{ ...good, approvedBy: 'AUDIT' }]).errors).toEqual([])                               // other files: AUDIT is enough
  })
  it('HARD_MAX pin (AUDIT): deixis.js at its pre-#3303 ceilings, routing.js at its ratcheted master ceilings — exactly', () => {
    expect(HARD_MAX).toEqual({
      'app/src/agent/deixis.js': { lines: 1199, literals: 660, alternatives: 1515 },
      'app/src/agent/routing.js': { lines: 537, literals: 520, alternatives: 2176, groups: 56, words: 273, wordAlternatives: 2189,
        registeredWords: 567, registeredWordAlternatives: 18393 },
    })
    expect(Object.isFrozen(HARD_MAX) && Object.values(HARD_MAX).every(Object.isFrozen)).toBe(true)
  })

  it('HARD_MAX: an INIT (or re-init) that would raise deixis.js or routing.js above it is REFUSED; at or under it is written', () => {
    const base = { [DEIXIS_FILE]: { lines: 1199, literals: 660, alternatives: 1515 }, 'app/src/agent/x.js': { lines: 5, literals: 1, alternatives: 0 } }
    const over = { ...base, [DEIXIS_FILE]: { lines: 1440, literals: 950, alternatives: 1572 } }      // #3303's growth, re-initialised
    expect(() => nextCeilings({ baselineMetrics: base, measured: over, ceiling: {}, init: true })).toThrow(/HARD_MAX[\s\S]*deixis\.js lines: 1440 > 1199/)
    const routingOver = { 'app/src/agent/routing.js': { lines: 538, literals: 520, alternatives: 2176 } }
    expect(() => nextCeilings({ baselineMetrics: {}, measured: routingOver, ceiling: {}, init: true })).toThrow(/routing\.js lines: 538 > 537/)
    // at or under it: written; another file is not bounded by HARD_MAX
    const ok = { ...base, 'app/src/agent/x.js': { lines: 900, literals: 400, alternatives: 3 } }
    expect(nextCeilings({ baselineMetrics: base, measured: ok, ceiling: {}, init: true })[DEIXIS_FILE].lines).toBe(1199)
    expect(hardMaxViolations(ok)).toEqual([])
    // a ratchet only lowers, so it never trips it
    expect(nextCeilings({ baselineMetrics: base, measured: base, ceiling: base })[DEIXIS_FILE]).toEqual(base[DEIXIS_FILE])
  })

  it('HARD_MAX: an exception still applies on top of the ceiling (the cap bounds the CEILING, not an approved delta)', () => {
    const ceiling = { [DEIXIS_FILE]: { lines: 1199, literals: 660, alternatives: 1515 } }
    const measured = { [DEIXIS_FILE]: { lines: 1440, literals: 660, alternatives: 1515 } }
    const exc = [{ file: DEIXIS_FILE, metric: 'lines', delta: 241, reason: 'x', approvedBy: 'owner', pr: 3303, expires: '2026-12-21' }]
    expect(compareMetrics(measured, ceiling, exc).increases).toEqual([])
    expect(hardMaxViolations(ceiling)).toEqual([])
  })

  it('R3 pin (AUDIT): DEIXIS_GRANDFATHERED is exactly { 3303 } — a second PR number on the list fails this test', () => {
    expect(Object.keys(DEIXIS_GRANDFATHERED)).toEqual(['3303'])
    expect(DEIXIS_GRANDFATHERED[3303]).toBe('2026-12-21')
    expect(Object.isFrozen(DEIXIS_GRANDFATHERED)).toBe(true)
  })
  it('R3: no NEW deixis.js exception — only a grandfathered PR, expiring no later than its listed date', () => {
    expect(Object.isFrozen(DEIXIS_GRANDFATHERED)).toBe(true)
    expect(DEIXIS_GRANDFATHERED).toEqual({ 3303: '2026-12-21' })
    const d = { ...good, file: DEIXIS_FILE, approvedBy: 'owner', expires: '2026-12-21' }
    expect(v([{ ...d, pr: 3303 }]).errors).toEqual([])
    expect(v([{ ...d, pr: '#3303' }]).errors).toEqual([])
    expect(v([{ ...d, pr: 3400 }]).errors.join('\n')).toMatch(/no new deixis\.js exceptions: PR 3400/)
    expect(v([{ ...d, pr: 3303, expires: '2026-12-22' }]).errors.join('\n')).toMatch(/may not expire after 2026-12-21/)
    // a rejected entry never covers its delta
    const grown = { ...base, [DEIXIS_FILE]: { lines: 100, literals: 40, alternatives: 92 } }
    expect(compareMetrics(grown, base, v([{ ...d, pr: 3400 }]).ok).increases.map(x => x.metric)).toEqual(['alternatives'])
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
