// app/src/components/chart/engine/ast/symbolInstrumentType.test.js
//
// ENGINE NUMBER PENDING (syminfo-type): `syminfo.type` by the symbol's instrument class, from a capture-witnessed
// row only (`symbolScope.json::instrument_type`). Capture Q-RS4 (`docs/pine/evidence/2026-11-15-q-rs4/witnesses.json`,
// the probe's TYPE= label): 12 stocks print `stock`, 8 ETFs print `fund`. ⛔ An unwitnessed class (`ADR`) or no class
// leaves the field unsettled and refused by name; never our own class string, never a default.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import SCOPE from './symbolScope.json'
import { instrumentTypeTable, SYMBOL_INSTRUMENT_TYPE, symbolConstants, symbolConstantsWith } from './bind.js'
import { translatePine } from './pine.js'

const REPO = path.resolve(process.cwd(), '..')
const W = JSON.parse(fs.readFileSync(path.join(REPO, 'docs/pine/evidence/2026-11-15-q-rs4/witnesses.json'), 'utf8'))

describe('syminfo.type rows are the captures', () => {
  it('the served table is exactly Stock -> stock, ETF -> fund', () => {
    expect({ ...SYMBOL_INSTRUMENT_TYPE }).toEqual({ Stock: 'stock', ETF: 'fund' })
  })
  it('every witness a row names printed that row\'s value, and every capture file exists', () => {
    const byTicker = Object.fromEntries(W.rows.map((r) => [r.symbol, r]))
    for (const [cls, row] of Object.entries(SCOPE.instrument_type.by_class)) {
      expect(row.witnesses.length, cls).toBeGreaterThanOrEqual(8)
      for (const w of row.witnesses) expect(byTicker[w].tvType, `${cls} ${w}`).toBe(row.value)
      for (const c of row.captures) expect(fs.existsSync(path.join(REPO, c)), c).toBe(true)
    }
    // ⛔ NON-VACUITY: both values occur among the witnesses, so a row cannot be right by a constant
    expect(new Set(W.rows.map((r) => r.tvType))).toEqual(new Set(['stock', 'fund']))
  })
  it('a row missing any of value / witnesses / captures / captured / how serves nothing', () => {
    const full = SCOPE.instrument_type.by_class.ETF
    for (const k of ['value', 'witnesses', 'captures', 'captured', 'how']) {
      const { [k]: _drop, ...rest } = full
      expect(instrumentTypeTable({ by_class: { ETF: rest } }), k).toEqual({})
    }
  })
})

describe('the binding settles syminfo.type from the class, and only a witnessed one', () => {
  it('Stock -> "stock", ETF -> "fund"', () => {
    expect(symbolConstants({ ticker: 'RDDT', exchange: 'NYSE', securityType: 'Stock' })['syminfo.type']).toBe('stock')
    expect(symbolConstants({ ticker: 'SPY', exchange: 'NYSE Arca', securityType: 'ETF' })['syminfo.type']).toBe('fund')
  })
  it('CONTROL: ADR, an unknown class, or no class leave it unsettled', () => {
    for (const securityType of ['ADR', 'Crypto', '', undefined]) {
      expect(symbolConstants({ ticker: 'X', exchange: 'NYSE', securityType })).not.toHaveProperty('syminfo.type')
    }
    expect(symbolConstantsWith({}, { ticker: 'X', securityType: 'Stock' })).not.toHaveProperty('syminfo.type')
  })
  it('the translator holds syminfo.type as a symbol-scoped name (no longer a grammar refusal)', () => {
    const t = translatePine('//@version=6\nindicator("x")\nplot(syminfo.type == "stock" ? 1 : 0)\n', { strict: true })
    const r = t.ok ? (t.outputs || []).map((o) => o.refusal).find(Boolean) : t.refusal
    expect(r ? `${r.guard}: ${r.message}` : '').not.toMatch(/holds no VALUE/)
  })
})
