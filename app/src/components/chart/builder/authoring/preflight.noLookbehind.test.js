// (2026-12-22, the iOS 16.0 floor) Four shared rules in preflightRules.json were written with a lookbehind, and one of
// them was compiled when preflight.js loads: Safari before 16.4 throws on a lookbehind, so the chunk never loaded on
// iOS 16.0 to 16.3. They are written without one now. This holds each EQUAL to the pattern it replaced, on a corpus
// that walks the boundary cases, and holds the rules file free of the construct. (The originals are built from pieces
// so this file carries no lookbehind literal either; it runs in Node, which has them.)
import { describe, it, expect } from 'vitest'
import RULES from './preflightRules.json'

const NOT_BEHIND = '(?' + '<!'
const BEHIND = '(?' + '<='
const ORIGINAL = {
  tickerToken: NOT_BEHIND + '[A-Za-z0-9$.])\\$?([A-Z]{2,5})(?![A-Za-z0-9])',
  possessiveTicker: NOT_BEHIND + "[A-Za-z0-9$.])\\$?([A-Z]{2,5})['’]s\\b",
  adjacentTicker: NOT_BEHIND + "[A-Za-z0-9$.'’])\\$?([A-Z]{2,5})\\s+([A-Za-z]+)\\b",
}
const CLAUSE_SPLIT_ORIGINAL = new RegExp(BEHIND + '[.!?;])\\s+|\\n+', 'i')

const WORDS = ['AAPL', '$AAPL', 'x$AAPL', 'aAAPL', '.AAPL', "SPY's", 'SPY’s', "$QQQ's", 'SPY RSI', 'QQQ  close', 'NVDA', 'AB', 'ABCDEF', 'A',
  'rsi', 'CAN SLIM', "it's", "'SPY RSI", '’QQQ volume', 'MSFT.', 'BRK.B', 'TSLA,', '(AMD)', 'AAPL/MSFT', 'AAPL-MSFT', '9AMD', 'AMD9']
const SEPS = [' ', '  ', ', ', '.', ' and ', '\n', '/', '']
function corpus() {
  const out = []
  for (const a of WORDS) for (const sep of SEPS) for (const b of WORDS) out.push(`${a}${sep}${b}`, `compare ${a}${sep}${b} above 50`)
  return out
}
const groups = (src, s) => [...s.matchAll(new RegExp(src, 'g'))].map((m) => [m[1], m[2] ?? null])

describe('preflight rules without a lookbehind', () => {
  it.each(Object.keys(ORIGINAL))('%s finds the same tickers (and the same word after them) as the pattern it replaced', (key) => {
    const differ = []
    const sentences = corpus()
    let found = 0
    for (const s of sentences) {
      const was = groups(ORIGINAL[key], s)
      const now = groups(RULES[key], s)
      found += was.length
      if (JSON.stringify(was) !== JSON.stringify(now)) differ.push(s)
    }
    expect(sentences.length).toBeGreaterThan(10000)
    expect(found, 'the corpus never exercises this rule').toBeGreaterThan(500)
    expect(differ.slice(0, 5), `${differ.length} sentences differ`).toEqual([])
  })

  it('the clause split cuts where the one pattern cut', () => {
    const end = new RegExp(RULES.questionShape.clauseEnd, 'g')
    const cut = new RegExp(RULES.questionShape.clauseSplit, 'i')
    const parts = ['Add RSI', 'is it good?', 'ok; then', 'e.g. this', 'A!', '', 'two\n\nlines', ' lead', 'tail ', 'a.b', 'x?!']
    const joins = [' ', '  ', '\n', '. ', '.  ', '.\n', '? ', '; ', '! \n ', '.', '\t']
    const differ = []
    let n = 0
    for (const a of parts) for (const j of joins) for (const b of parts) for (const j2 of joins) {
      const s = `${a}${j}${b}${j2}${a}`
      n++
      const was = s.split(CLAUSE_SPLIT_ORIGINAL)
      const now = s.replace(end, '$1\n').split(cut)
      if (JSON.stringify(was) !== JSON.stringify(now)) differ.push(s)
    }
    expect(n).toBeGreaterThan(10000)
    expect(differ.slice(0, 5), `${differ.length} texts differ`).toEqual([])
  })

  it('⛔ no rule in the file carries a lookbehind (every string, at any depth)', () => {
    const hits = []
    const walk = (v, at) => {
      if (typeof v === 'string') { if (v.includes(NOT_BEHIND) || v.includes(BEHIND)) hits.push(at) } else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, `${at}.${k}`)
    }
    walk(RULES, 'rules')
    expect(hits).toEqual([])
  })
})
