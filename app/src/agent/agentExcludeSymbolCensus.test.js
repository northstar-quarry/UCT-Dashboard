// EXCLUDE-SYMBOL CENSUS — every registered capability whose args CAN carry a symbol is covered by the gate (symbolExclusion.js).
// Walked from the registry, never listed:
//   (1) BEHAVIOUR: for every writing capability with a lookup step (`prepare`), every arg that takes a string or a list of strings is
//       given a probe ticker (other args filled from their schema, each enum tried in turn); an arg UCT LOOKS UP as a ticker
//       (/api/ticker-search) carries a symbol → symbolArgsOf must cover it. A new op whose ticker arg the gate misses fails here.
//   (2) NAMES: every arg named symbol / symbols / ticker / tickers on a writing capability is covered.
//   (3) THE GATE ITSELF over every covered (capability, arg): "…but not ZQD" drops ZQD from it (a `keeps` arg — the op keeps exactly
//       those — is never touched); no exclusion words → the plan is returned as is; "chart ZQD" (no negation) is never touched.
// Pure (no panel). Evidence: LOCAL / SIMULATED.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { registerBuiltins, registerServerGatedBuiltins } from './builtins'
import { allCapabilityNames, getCapability, SYMBOLS } from './capabilities'
import { loadAgentConfig, _resetAgentConfig, _resetKnownTickers } from './agentClient'
import { symbolArgsOf, excludedSymbolPlan, writtenSymbols } from './symbolExclusion'

registerBuiltins()
const PROBE = 'ZQPRB'
let lookedUp = new Set()
const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })

const types = (s) => (Array.isArray(s?.type) ? s.type : [s?.type])
const takesString = (s) => !!s && types(s).includes('string')
const takesStrings = (s) => !!s && types(s).includes('array') && takesString(s.items)
const branches = (s) => [s, ...(s?.anyOf || []), ...(s?.oneOf || [])]
const carries = (s) => branches(s).some(b => takesString(b) || takesStrings(b))
const probeValue = (s) => (branches(s).some(takesStrings) ? [PROBE] : PROBE)
function fill(s) {
  if (!s) return null
  if (Array.isArray(s.enum)) return s.enum.find(x => x !== null) ?? null
  const t = types(s)
  if (t.includes('null')) return null
  if (t.includes('string')) return 'x'
  if (t.includes('boolean')) return false
  if (t.includes('integer') || t.includes('number')) return 1
  if (t.includes('array')) return []
  if (t.includes('object')) return {}
  if (s.anyOf) return fill(s.anyOf[0])
  return null
}
// the arg sets to try: every arg from its schema, then each enum arg at each of its values in turn
function variants(props, k) {
  const base = Object.fromEntries(Object.entries(props).map(([n, s]) => [n, n === k ? probeValue(s) : fill(s)]))
  const out = [base]
  for (const [n, s] of Object.entries(props)) if (n !== k && Array.isArray(s?.enum)) for (const v of s.enum) out.push({ ...base, [n]: v })
  return out
}
const writers = () => allCapabilityNames().map(n => getCapability(n)).filter(c => c && !c.query)

describe('exclude-symbol census — every op that can write a symbol is covered by the gate', () => {
  let looked = []
  beforeAll(async () => {
    globalThis.fetch = vi.fn(async (url) => {
      const q = /ticker-search\?q=([^&]+)/.exec(String(url))
      if (q) { lookedUp.add(decodeURIComponent(q[1]).toUpperCase()); return json({ results: [] }) }
      if (url === '/api/agent/config') return json({ stream: false, data: true, data_kinds: [], planner: 'v1', study: true })
      return json({})
    })
    _resetAgentConfig(); await loadAgentConfig(); registerServerGatedBuiltins()
    // an op LOOKS UP the probe as a ticker (its own prepare, or the prepare of an op its macro expands into)
    const looksUp = async (op, depth = 0) => {
      const cap = getCapability(op.action)
      if (!cap || depth > 2) return false
      if (typeof cap.prepare === 'function') {
        lookedUp = new Set(); _resetKnownTickers()
        try { await Promise.race([cap.prepare([op], {}), new Promise(r => setTimeout(r, 300))]) } catch { /* a lookup step that needs a live host */ }
        if (lookedUp.has(PROBE)) return true
      }
      if (typeof cap.expand === 'function') {
        let r = null
        try { r = cap.expand(op.args || {}, { key: 1, asked: {}, target: op.target }) } catch { r = null }
        for (const o of r?.ops || []) if (JSON.stringify(o.args || {}).includes(PROBE) && await looksUp(o, depth + 1)) return true
      }
      return false
    }
    for (const cap of writers()) {
      if (typeof cap.prepare !== 'function' && typeof cap.expand !== 'function') continue
      const props = cap.args?.properties || {}
      for (const [k, s] of Object.entries(props)) {
        if (!carries(s)) continue
        let hit = false
        for (const args of variants(props, k)) if (await looksUp({ action: cap.name, target: 'x', args })) { hit = true; break }
        if (hit) looked.push({ name: cap.name, arg: k })
      }
    }
  }, 60000)

  it('the behaviour walk finds the known ticker args (a dead walk would pass vacuously)', () => {
    const got = looked.map(x => `${x.name}.${x.arg}`)
    for (const k of ['chart.setSymbol.symbol', 'chart.compare.add', 'widget.addCharts.symbols', 'watchlist.add.symbols', 'chartGrid.set.symbols']) expect(got).toContain(k)
  })
  it('(1) every arg UCT looks a ticker up for is covered by the gate', () => {
    const missing = looked.filter(x => !symbolArgsOf(getCapability(x.name))[x.arg]).map(x => `${x.name}.${x.arg}`)
    expect(missing).toEqual([])
  })
  it('(2) every arg NAMED as a symbol on a writing capability is covered', () => {
    const missing = []
    for (const cap of writers()) for (const [k, s] of Object.entries(cap.args?.properties || {})) {
      if (/^(?:symbols?|tickers?)$/.test(k) && carries(s) && !symbolArgsOf(cap)[k]) missing.push(`${cap.name}.${k}`)
    }
    expect(missing).toEqual([])
  })
  it('a query is never gated (it writes nothing)', () => {
    for (const n of allCapabilityNames()) { const c = getCapability(n); if (c?.query) expect(symbolArgsOf(c)).toEqual({}) }
  })

  // (3) the gate over every covered (capability, arg)
  const covered = () => writers().flatMap(cap => Object.entries(symbolArgsOf(cap)).map(([arg, role]) => ({ cap, arg, role })))
  const opOf = ({ cap, arg }, syms) => {
    const s = cap.args?.properties?.[arg]
    const v = !s || branches(s).some(takesStrings) || Array.isArray(cap.inputs?.[arg]) || cap.inputs?.[arg] ? syms : syms[syms.length - 1]
    return { action: cap.name, target: 'x', args: { ...Object.fromEntries(Object.entries(cap.args?.properties || {}).map(([n, sc]) => [n, fill(sc)])), [arg]: v } }
  }
  it('the covered set spans every symbol-writing family (charts, compare, lists, grids, alerts …)', () => {
    const fams = new Set(covered().map(c => c.cap.name.split('.')[0]))
    for (const f of ['chart', 'widget', 'watchlist', 'chartGrid', 'alert']) expect([...fams]).toContain(f)
  })
  it('(3) "…but not ZQD" drops ZQD from every covered arg that writes; a `keeps` arg is never touched', () => {
    for (const c of covered()) {
      const op = opOf(c, ['ZQC', 'ZQD'])
      const r = excludedSymbolPlan([op], ['do that, but not ZQD'])
      if (c.role === 'keeps') { expect(r.ops, c.cap.name).toEqual([op]); expect(r.dropped).toEqual([]); continue }
      expect(r.dropped, `${c.cap.name}.${c.arg}`).toEqual(['ZQD'])
      expect(writtenSymbols(r.ops), `${c.cap.name}.${c.arg}`).not.toContain('ZQD')
    }
  })
  // (AUDIT-1 E3: the roles above come FROM symbolArgsOf — pinned here independently, so reading `keeps` as `writes` fails)
  it('the `keeps` role set, pinned independently: only watchlist.keepOnly.symbols keeps', () => {
    expect(covered().filter(c => c.role === 'keeps').map(c => `${c.cap.name}.${c.arg}`)).toEqual(['watchlist.keepOnly.symbols'])
  })
  it('a keepOnly op whose KEEP list holds the excluded name comes back untouched, nothing dropped', () => {
    const cap = getCapability('watchlist.keepOnly')
    const op = { action: cap.name, target: 'x', args: { ...Object.fromEntries(Object.entries(cap.args?.properties || {}).map(([n, sc]) => [n, fill(sc)])), symbols: ['ZQC', 'ZQD'] } }
    const r = excludedSymbolPlan([op], ['keep only those, but not ZQD'])
    expect(r.ops).toEqual([op]); expect(r.ops[0].args.symbols).toEqual(['ZQC', 'ZQD']); expect(r.dropped).toEqual([])
  })
  // (AUDIT-1 E1: the inputs:SYMBOLS path, for a future capability whose symbol arg is not named as one)
  it('an arg declared as SYMBOLS input is covered as `writes`, whatever its schema type', () => {
    expect(symbolArgsOf({ inputs: { refs: SYMBOLS }, args: { properties: { refs: { type: 'object' } } } })).toEqual({ refs: 'writes' })
  })
  it('(3) no exclusion words → every covered plan is returned as is; "chart ZQD" (no negation) is never touched', () => {
    for (const c of covered()) {
      const op = opOf(c, ['ZQC', 'ZQD'])
      for (const words of [[], ['chart ZQD'], ['add ZQC and ZQD'], [null, 'make it ZQD']]) {
        const r = excludedSymbolPlan([op], words)
        expect(r.ops[0], `${c.cap.name} · ${words}`).toBe(op)
        expect(r.dropped).toEqual([]); expect(r.unread).toEqual([])
      }
    }
  })
})
