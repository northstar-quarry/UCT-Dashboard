// A7: THE CLAUSE-SPLIT ERROR RATE of requestClauses (owner directive 2026-12-05; AUDIT-2 A7). Fulfilment accounting is only as
// honest as its split, so the split is MEASURED:
//   primary    the bench worker's INDEPENDENT hand-labelled clause-span corpus (CLAUSE_CORPUS=<path>; never authored here)
//   secondary  the bench public set's `clauses` COUNTS (one per action per target) against a counted proxy of the split
//   local      a small fixture used only to build this scorer (it is not evidence)
// A labelled clause matches a split clause when their normalised texts overlap by ≥ half of the longer one. Errors per turn:
// DROPPED (a label no split clause matches), MERGED (one split clause matches 2+ labels), INVENTED (a split clause no label
// matches). The rate = turns with any error / turns. With A7_REPORT=<path> the counts are written there (counts only).
/* global process */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import { requestClauses } from './requestClauses'
import { vocabFromCatalogRows } from './requestClauses'
import { catalogRows } from '../components/chart/indicatorCatalog'
import * as reg from '../components/chart/engine/nativeRegistry'
import LOCAL from './__fixtures__/clauseSplit.local.json'

const VOCAB = vocabFromCatalogRows(catalogRows(reg))
const norm = (s) => String(s || '').toLowerCase().replace(/[“”"'.,;!?]/g, '').replace(/\s+/g, ' ').trim()
const labelText = (c) => (typeof c === 'string' ? c : c?.span ?? c?.text ?? '')

function overlap(a, b) {
  const x = norm(a), y = norm(b)
  if (!x || !y) return 0
  if (x === y) return 1
  // longest common substring, by characters
  let best = 0
  const dp = new Array(y.length + 1).fill(0)
  for (let i = 1; i <= x.length; i++) {
    let prev = 0
    for (let j = 1; j <= y.length; j++) {
      const tmp = dp[j]
      dp[j] = x[i - 1] === y[j - 1] ? prev + 1 : 0
      if (dp[j] > best) best = dp[j]
      prev = tmp
    }
  }
  return best / Math.max(x.length, y.length)
}

/** One turn → { dropped, merged, invented } counts. */
export function scoreTurn(text, labels, vocab = VOCAB) {
  const got = requestClauses(text, vocab).map(c => c.text)
  const want = (labels || []).map(labelText).filter(Boolean)
  const hit = (g, w) => overlap(g, w) >= 0.5
  let dropped = 0, merged = 0, invented = 0
  for (const w of want) if (!got.some(g => hit(g, w))) dropped++
  for (const g of got) {
    const n = want.filter(w => hit(g, w)).length
    if (n === 0) invented++
    if (n >= 2) merged++
  }
  return { dropped, merged, invented, got: got.length, want: want.length }
}

export function scoreCorpus(turns) {
  const t = { turns: 0, withError: 0, dropped: 0, merged: 0, invented: 0, labelled: 0 }
  for (const turn of turns) {
    const s = scoreTurn(turn.text ?? turn.say, turn.clauses)
    t.turns++; t.labelled += s.want
    t.dropped += s.dropped; t.merged += s.merged; t.invented += s.invented
    if (s.dropped || s.merged || s.invented) t.withError++
  }
  return { ...t, rate: t.turns ? t.withError / t.turns : null }
}

/** Secondary: the bench's per-action-per-target COUNT against the split's counted proxy (a clause's symbols, or its position count). */
const COUNT = { one: 1, two: 2, three: 3, four: 4, both: 2 }
export function proxyCount(text) {
  return requestClauses(text, VOCAB).reduce((n, c) => {
    const syms = c.words.filter(w => w.kind === 'symbol').length
    if (!syms && !c.words.some(w => w.type === 'object')) return n      // positions only ("leave the top two as they are"): never checked
    const pos = /\b(?:the\s+)?(?:top|bottom|left|right|first|last|upper|lower)\s+(one|two|three|four|\d)\b|\bboth\b/i.exec(c.text)
    const k = pos ? (COUNT[(pos[1] || 'both').toLowerCase()] || Number(pos[1]) || 1) : 1
    return n + Math.max(1, syms, k)
  }, 0)
}
function benchTurns(path) {
  const out = []
  const walk = (o) => {
    if (Array.isArray(o)) { o.forEach(walk); return }
    if (!o || typeof o !== 'object') return
    if (typeof o.say === 'string' && Number.isInteger(o.clauses)) out.push({ say: o.say, clauses: o.clauses })
    Object.values(o).forEach(walk)
  }
  walk(JSON.parse(fs.readFileSync(path, 'utf8')))
  return out
}

describe('A7 clause-split measurement', () => {
  it('local fixture (builds the scorer; not evidence)', () => {
    const r = scoreCorpus(LOCAL.turns)
    expect(r.turns).toBe(LOCAL.turns.length)
    expect(r.withError).toBe(0)
  })

  it('report: independent corpus (primary) + bench counts (secondary), when given', () => {
    const report = {}
    const corpus = process.env.CLAUSE_CORPUS
    if (corpus && fs.existsSync(corpus)) {
      const raw = JSON.parse(fs.readFileSync(corpus, 'utf8'))
      report.corpus = scoreCorpus(Array.isArray(raw) ? raw : (raw.turns || raw.items || []))
    }
    const benches = (process.env.A7_BENCH || 'C:/w/AGENT-BENCH-PUBLIC/public-v1.json;C:/w/AGENT-BENCH-PUBLIC/public-dry-v2.json').split(';')
    const turns = benches.filter(p => fs.existsSync(p)).flatMap(benchTurns)
    if (turns.length) {
      let exact = 0, fewer = 0, more = 0
      for (const t of turns) { const n = proxyCount(t.say); if (n === t.clauses) exact++; else if (n < t.clauses) fewer++; else more++ }
      report.countProxy = { turns: turns.length, exact, fewer, more, rate: (fewer + more) / turns.length }
    }
    if (process.env.A7_REPORT) fs.writeFileSync(process.env.A7_REPORT, JSON.stringify(report, null, 1))
    expect(true).toBe(true)
  })
})
