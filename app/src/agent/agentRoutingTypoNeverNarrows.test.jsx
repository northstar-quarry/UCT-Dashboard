// BACKLOG #3 (2026-12-06): A TYPO CORRECTION NEVER NARROWS ROUTING. The corrector (nl/lexicon.js correctTypos) rewrites
// real words it does not know ("drag" → "draw", "review" → "preview", "stale" → "scale"), and useAgent hands its readings
// to routing (useAgent.js `correct`). Measured on master: 323 real words, alone or in a plain sentence, matched NO group as
// typed — so every group was a candidate — and their corrected reading cut the request to the corrected word's group.
// Now a correction only ADDS: matched as typed → its groups join (as before); nothing matched → every group stays a
// candidate and the corrected readings' groups are packed FIRST. Model-directed: the model reads the real words.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { registerCatalog } from './qa/capabilityRegression/testing/registry'
import { correctTypos, lexiconFor } from './nl/lexicon'
import { selectGroups, routeManifest, groupOfAction, GROUPS } from './routing'
import { manifestFor, MANIFEST_CONTRACT } from './capabilities'

await registerCatalog()
const lex = lexiconFor(null)
const correct = (t) => (correctTypos(t, lex) || []).map(v => v.text)
const TEMPLATES = ['{w}', 'please {w} this for me', '{w} the second one']
const ALL = JSON.parse(readFileSync(resolve(__dirname, '../../../tests/fixtures/agent_typo_narrowings.json'), 'utf8')).words
// one or two per group the measurement found narrowed into (word → the group its corrected reading names)
const SAMPLE = {
  stale: 'charts', handle: 'charts', kill: 'workspace', bright: 'workspace', fallback: 'data', learning: 'data',
  review: 'indicators', drift: 'indicators', pine: 'indicatorSetup', drag: 'drawings', found: 'settings', round: 'settings',
  file: 'chartGrid', sans: 'screener', lost: 'lists', duplicated: 'boardEdit', replays: 'chartSetup', break: 'alerts',
  picked: 'watchlistShow', cost: 'cot', advances: 'breadth',
}
const sameOrWider = (msg) => {
  const typed = selectGroups(msg, {})
  const both = selectGroups(msg, { correct })
  return { typed, both, missing: typed.selected.filter(g => !both.selected.includes(g)) }
}

describe('a correction never narrows routing', () => {
  it('the sample is still corrected (the pins are live): each word has a corrected reading', () => {
    for (const w of Object.keys(SAMPLE)) expect(correct(w).length, w).toBeGreaterThan(0)
  })

  for (const [w, group] of Object.entries(SAMPLE)) {
    it(`"${w}" (read as a ${group} word): every group stays a candidate; the corrected group packs first`, () => {
      for (const t of TEMPLATES) {
        const msg = t.replace('{w}', w)
        const { typed, both, missing } = sameOrWider(msg)
        expect(typed.matched, msg).toBe(false)                      // nothing matched as typed
        expect(both.matched, msg).toBe(false)                       // ...and the correction does not make it "recognised"
        expect(missing, msg).toEqual([])                            // never narrower
        expect(both.selected, msg).toContain(group)
        expect(both.soft, msg).toContain(group)                     // packed first (routeManifest packs soft first)
      }
    })
  }

  it(`data-driven: none of the ${ALL.length} measured narrowings narrows any more`, () => {
    const bad = []
    for (const w of ALL) for (const t of TEMPLATES) {
      const msg = t.replace('{w}', w)
      const { both, missing } = sameOrWider(msg)
      if (missing.length || both.matched) bad.push(`${msg}: lost ${missing.join(',')}`)
    }
    expect(bad).toEqual([])
  })

  it('a misspelling only a NICHE (words-only) group reads keeps that group a candidate (it is never a filler otherwise)', () => {
    const niche = new Set(GROUPS.filter(g => g.wordsOnly).map(g => g.id))
    const found = []
    for (const w of [...lex.words].filter(x => x.length >= 6).sort()) {
      const typo = w.slice(0, 2) + w[3] + w[2] + w.slice(4)                     // one transposition
      if (typo === w || lex.words.has(typo)) continue
      const typed = selectGroups(typo, {})
      if (typed.matched) continue
      const both = selectGroups(typo, { correct })
      const g = both.soft.find(id => niche.has(id))
      if (!g || typed.selected.includes(g)) continue
      found.push([typo, g])
      expect(both.selected, typo).toContain(g)
      if (found.length >= 5) break
    }
    expect(found.length).toBeGreaterThan(0)                                     // the pin is live
  })

  it('control: a real typo in a message that matched as typed still adds its group ("chnage timeframe")', () => {
    expect(correct('chnage the timeframe to weekly').some(t => /change/.test(t))).toBe(true)
    const g = selectGroups('chnage the timeframe to weekly', { correct })
    expect(g.matched).toBe(true)
    expect(g.selected).toContain('charts')
    // a misspelling that IS the only signal still reaches its group (packed first), as before the change
    const e = selectGroups('opne the swng board', { correct })
    expect(e.selected.length).toBeGreaterThan(2)
  })

  it('control: an all-groups request packs like any unrecognised one, inside the per-request limit, its corrected group sent', () => {
    const full = manifestFor({ surface: 'charts', manageIndicators: true })
    const opts = { correct, limit: MANIFEST_CONTRACT.limits.maxCapabilities, budget: MANIFEST_CONTRACT.routingThreshold }
    const neutral = routeManifest(full, 'hello there', opts)
    for (const [w, group] of Object.entries(SAMPLE)) {
      const r = routeManifest(full, w, opts)
      expect(r.manifest.length, w).toBeLessThanOrEqual(opts.limit)
      expect(r.manifest.length, w).toBeLessThanOrEqual(Math.max(neutral.manifest.length, opts.budget))
      if (full.some(c => groupOfAction(c.name) === group)) expect(r.manifest.some(c => groupOfAction(c.name) === group), w).toBe(true)
    }
  })
})

describe('a message that matched as typed routes exactly as before', () => {
  // tests/fixtures/agent_routing_matched_golden.json: selectGroups (with the production `correct`) of every corpus phrasing
  // that matches a group as typed, recorded on master 6c8d4b82cd9 BEFORE this change (keyed by the phrasing's sha256 prefix:
  // no phrasing text in the fixture). The same groups, the same priority order, the same soft list, the same `matched`.
  const GOLDEN = JSON.parse(readFileSync(resolve(__dirname, '../../../tests/fixtures/agent_routing_matched_golden.json'), 'utf8'))
  const corpus = JSON.parse(readFileSync(resolve(__dirname, 'qa/capabilityRegression/baseline/corpus.json'), 'utf8'))
  it(`every corpus phrasing matched as typed (${Object.keys(GOLDEN).length}) routes identically to master`, () => {
    const diff = []
    const seen = new Set()
    for (const i of corpus.intents) for (const p of i.phrasings || []) {
      const msg = typeof p === 'string' ? p : p.text
      const key = msg && createHash('sha256').update(msg).digest('hex').slice(0, 16)
      if (!key || !GOLDEN[key]) continue
      if (seen.has(key)) continue
      seen.add(key)
      const g = selectGroups(msg, { correct })
      const now = { selected: g.selected, priority: g.priority, soft: g.soft, matched: g.matched }
      if (JSON.stringify(now) !== JSON.stringify(GOLDEN[key])) diff.push(`${i.id}: ${JSON.stringify(GOLDEN[key].priority)} -> ${JSON.stringify(g.priority)}`)
    }
    expect(seen.size).toBe(Object.keys(GOLDEN).length)
    expect(diff).toEqual([])
  })

  it('a corrected reading still ADDS a group when the typed words already matched one', () => {
    const msg = 'set the timeframe to weekly and show my wachlist'
    const typed = selectGroups(msg, {})
    const both = selectGroups(msg, { correct })
    expect(typed.matched).toBe(true)
    const added = both.selected.filter(g => !typed.selected.includes(g))
    expect(correct(msg).some(t => /watchlist/.test(t))).toBe(true)
    expect(added.length).toBeGreaterThan(0)                                    // the misspelled word's group joins
    expect(both.selected).toEqual(expect.arrayContaining(typed.selected))       // and nothing typed is lost
  })
})
