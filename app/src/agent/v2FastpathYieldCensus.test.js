// V2 FAST-PATH YIELD census (v2FastpathYield.js), in the style of ledger/__census__: structural pins over the REAL useAgent.js.
// Every language reader the legacy instant path calls has a declared row, every 'yield' row is gated at its call site through
// the table, nothing gates on the raw `v2Owns` but the table, and a reader with no row YIELDS (a new reader defaults to the
// model). The mutation cases below prove each check can fail.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { V2_YIELD_READERS, V2_YIELD_SAFE_KINDS, READER_MODULES, v2Yields, v2KeepsKind } from './v2FastpathYield'

const HERE = path.dirname(fileURLToPath(import.meta.url))
// (CRLF-proof, as census.test.js)
const USE_AGENT = fs.readFileSync(path.join(HERE, 'useAgent.js'), 'utf8').replace(/\r\n/g, '\n')

function region(src) {
  const lines = src.split('\n')
  const a = lines.findIndex(l => l.includes('const v2Owns ='))
  const b = lines.findIndex(l => l.includes('end of the legacy instant path'))
  if (a < 0 || b <= a) return null
  return lines.slice(a, b).map(l => l.replace(/\/\/.*$/, '')).join('\n')     // comments never count
}

function readerImports(src) {
  const out = new Map()
  for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*'([^']+)'/g)) {
    if (!READER_MODULES.includes(m[2])) continue
    for (const n of m[1].split(',').map(x => x.trim().split(/\s+as\s+/).pop()).filter(Boolean)) out.set(n, m[2])
  }
  return out
}

/** The census: [] when the source keeps every rule; otherwise one line per violation. */
export function yieldCensus(src, table = V2_YIELD_READERS) {
  const code = region(src)
  if (!code) return ['the legacy instant path (const v2Owns … end of the legacy instant path) was not found']
  const out = []
  const imports = readerImports(src)
  const called = [...new Set([...code.matchAll(/\b([A-Za-z_]\w*)\(/g)].map(m => m[1]))].filter(n => imports.has(n))
  if (called.length < 20) out.push(`only ${called.length} reader calls found (non-vacuity)`)
  for (const n of called) if (!(n in table)) out.push(`${n}: a reader from ${imports.get(n)} with no V2_YIELD_READERS row`)
  for (const [n, c] of Object.entries(table)) {
    if (!['yield', 'safe', 'kind-filtered', 'downstream'].includes(c)) out.push(`${n}: unknown category ${c}`)
    if (c === 'yield' && !code.includes(`v2Yields('${n}', v2Owns)`)) out.push(`${n}: a 'yield' row whose call site is not gated by v2Yields('${n}', v2Owns)`)
  }
  for (const l of code.split('\n')) {
    const bare = l.replace(/v2Yields\('\w+', v2Owns\)|v2KeepsKind\([^)]*v2Owns\)/g, '')
    if (/\bv2Owns\b/.test(bare) && !/^\s*(const v2Owns =|if \(v2Owns\) mark\()/.test(l)) out.push(`a raw v2Owns gate outside the table: ${l.trim().slice(0, 80)}`)
  }
  return out
}

describe('the v2 yield census over the real useAgent.js', () => {
  it('passes', () => expect(yieldCensus(USE_AGENT)).toEqual([]))

  it("has 'yield' rows for every interpreting branch", () => {
    expect(Object.entries(V2_YIELD_READERS).filter(([, c]) => c === 'yield').map(([n]) => n).sort()).toEqual(
      ['confirmAlternate', 'multiChartPlan', 'nlm1Rewrite', 'planCompound', 'rescopeOrdinal', 'resolveFollowUp', 'resolveFollowUpOps',
        'retargetCorrection', 'saveReferent'])
  })

  it('a new reader call with no row fails', () => {
    // a reader imported from ./deixis that the instant path does not call today
    const m = USE_AGENT.replace("      const guideDo = ", "      const sneak = lowerTickerCandidates(text, host)\n      const guideDo = ")
    expect(m).not.toBe(USE_AGENT)
    expect(yieldCensus(m)).toEqual([expect.stringMatching(/^lowerTickerCandidates: a reader from \.\/deixis with no V2_YIELD_READERS row/)])
    // and a row removed from the table
    const t = { ...V2_YIELD_READERS }; delete t.resolveDeictic
    expect(yieldCensus(USE_AGENT, t)).toEqual([expect.stringMatching(/^resolveDeictic: a reader from \.\/deixis with no V2_YIELD_READERS row/)])
  })

  it("a 'yield' row whose call site lost its gate fails", () => {
    const m = USE_AGENT.replace("const moveTo = v2Yields('retargetCorrection', v2Owns) || answering", 'const moveTo = answering')
    expect(m).not.toBe(USE_AGENT)
    expect(yieldCensus(m)).toEqual([expect.stringMatching(/^retargetCorrection: a 'yield' row whose call site is not gated/)])
  })

  it('a raw v2Owns gate (outside the table) fails', () => {
    const m = USE_AGENT.replace("const ref = v2Yields('saveReferent', v2Owns) || answering", "const ref = (v2Owns && false) || v2Yields('saveReferent', v2Owns) || answering")
    expect(m).not.toBe(USE_AGENT)
    expect(yieldCensus(m)).toEqual([expect.stringMatching(/^a raw v2Owns gate outside the table/)])
  })
})

describe('the declared table', () => {
  it('a reader with NO row yields (a new reader defaults to the model); flag off nothing yields', () => {
    expect(v2Yields('aReaderAddedLater', true)).toBe(true)
    expect(v2Yields('aReaderAddedLater', false)).toBe(false)
    for (const n of Object.keys(V2_YIELD_READERS)) expect(v2Yields(n, false)).toBe(false)
    for (const [n, c] of Object.entries(V2_YIELD_READERS)) expect(v2Yields(n, true)).toBe(c === 'yield')
  })

  it('the SAFE kinds are exactly the four control kinds', () => {
    expect([...V2_YIELD_SAFE_KINDS].sort()).toEqual(['confirm', 'dismiss', 'subset', 'undo'])
    for (const k of V2_YIELD_SAFE_KINDS) expect(v2KeepsKind(k, true)).toBe(true)
    for (const k of ['ops', 'say', 'ask', 'askTarget', undefined]) {
      expect(v2KeepsKind(k, true)).toBe(false)
      expect(v2KeepsKind(k, false)).toBe(true)
    }
  })
})
