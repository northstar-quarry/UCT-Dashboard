// W9-T1 rails: pinning, the window, rule 11, the forming bar, the record, the opcode, the vocabulary.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'
import { OP, IMPLEMENTED } from '../program.js'
import { BROKER_RULE_IDS, BROKER_RULES, PRESENTATION_RULE_IDS, PRESENTATION_RULES, isLedgerRuleId } from '../brokerRules.js'
import RESOLVED from '../brokerPins.resolved.json'

const SYMBOL = { ticker: 'RDDT', exchange: 'NYSE' }
const barsOf = (rows) => rows.map(([o, h, l, c], i) => ({ t: 1700000000 + i * 86400, o, h, l, c, v: 1000 }))
const QUIET = barsOf(Array.from({ length: 30 }, (_, i) => [100 + i, 101.5 + i, 99 + i, 100.5 + i]))
const V5 = '//@version=5\nstrategy("t")\n'
const ALL = () => true

const attempt = (src, { bars = QUIET, pins, window = 5000, confirmed = true, listing = true } = {}) => {
  const built = buildRuntimeIr(src, { bars, inputs: {}, symbol: SYMBOL, strategyBroker: true })
  if (!built.ok) return { refused: built.refusal }
  const program = lowerIrProgram(built.ir, { historyFromListing: listing })
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((b) => b[k])))
  const ctx = { bars: bars.length, series, columns: program.columns, confirmed, barTimes: bars.map((b) => b.t) }
  if (window !== null) ctx.historyWindowBars = window
  try {
    const res = execute(program, ctx, undefined, pins === undefined ? undefined : { brokerPinned: pins })
    return { res }
  } catch (e) { return { err: e } }
}
const SCRIPT = `${V5}if bar_index == 3\n    strategy.entry("L", strategy.long)\nif bar_index == 10\n    strategy.close("L")\n`
  + 'plot(strategy.position_size)\nplot(strategy.netprofit)\n'

import PINS_SRC from '../brokerPins.json'
describe('W9-T1 pinned(): the committed ledger holds the rules the captures witness, by their fixture ids', () => {
  it('ONE AUTHORITY: brokerPins.resolved.json is the resolution of brokerPins.json (2)', () => {
    expect(PINS_SRC.rules).toEqual(RESOLVED.rules)
    expect(Object.keys(RESOLVED.rules).sort()).toEqual([
      'B-CANCEL', 'B-CLOSE', 'B-CLOSE-ENTER', 'B-COMM-CONTRACT', 'B-COMM-ORDER', 'B-COMM-PCT', 'B-DEFAULTS', 'B-DIR', 'B-ENTRY-ORDER', 'B-EXEC',
      'B-EXIT-BIND', 'B-EXIT-GAP-ORDER', 'B-EXIT-LEVELS', 'B-EXIT-LIFE', 'B-EXIT-NA', 'B-EXIT-QTY', 'B-EXIT-QTY-BASE', 'B-FIFO', 'B-FILL', 'B-FUNDS',
      'B-FUNDS-REVERSE', 'B-FUNDS-SHORT', 'B-GAP', 'B-IMMEDIATE', 'B-IMMEDIATE-MISS', 'B-LEVEL-TICK', 'B-MARGIN', 'B-MARGIN-CALL',
      'B-MARGIN-CALL-ALL', 'B-MARGIN-ZERO', 'B-MARKET', 'B-MODIFY', 'B-OCA', 'B-ORDER', 'B-PAST-AT-ENTRY', 'B-PATH', 'B-POC', 'B-POC-COST',
      'B-POC-PYR', 'B-PYR', 'B-QTY', 'B-QTY-COMM', 'B-QTY-LEVEL', 'B-QTY-OPEN', 'B-QTY-REVERSE', 'B-QTY-REVERSE-M0', 'B-QTY-SLIP', 'B-REVERSE',
      'B-RISK-ALLOW', 'B-RISK-DDOWN', 'B-ROUND', 'B-ROUND-ENTRY', 'B-ROUND-LEVEL', 'B-ROUND-LIMIT', 'B-ROUND-LONG', 'B-ROUND-MARK', 'B-ROUND-QTY',
      'B-ROUND-TRAIL', 'B-SIG', 'B-SLIP-PRICE', 'B-SLIPPAGE', 'B-START-DEEP', 'B-TICK-HIST', 'B-TICK-PRICES', 'B-TRAIL', 'B-TRAIL-PLACED',
      'B-TXT-CLOSE-ALL-ID', 'B-TXT-CLOSE-ID', 'B-TXT-ENTRY-CLOSE-ID', 'B-TXT-NO-COMMENT', 'B-V3', 'B-V4-MARGIN0', 'B-VAL', 'B-WHEN',
      // engine 128 (docs/pine/evidence/2026-12-22-size-checks)
      'B-CLOSE-PCT', 'B-ENTER-CLOSE', 'B-PART-COST', 'B-QTY-COST', 'B-QTY-PART', 'B-SAME-STOP',
      'B-ORDER-TURN', 'B-PLACED-ORDER', 'B-CLOSE-FIFO', 'B-FUNDS-TURN', 'B-MARGIN-CALL-ONE', 'B-MARGIN-CALL-LAST', 'B-MARGIN-CALL-LONG', // engine 150
      // engine 153 (docs/pine/evidence/2026-12-24-strategy-figures)
      'B-AVERAGES', 'B-EXIT-FIFO', 'B-EXTREMES', 'B-GAP-BESIDE-ENTRY', 'B-LIMIT-LEVEL', 'B-LIQUIDATION', 'B-NO-COMMENT', 'B-NO-TRADE', 'B-PAST-MID-BAR', 'B-TRADE-OPEN',
      'B-TXT-ENTRY-CLOSE-COMMENT',
      'B-ENTRY-NAME', // engine 155
      // engine 158 (hist-check-689 to -884): how TradingView fills, sizes and lists strategies
      'B-CARRIED', 'B-CLOSE-ANY', 'B-CLOSE-GAP-EXIT', 'B-CLOSE-QTY', 'B-COMM-ORDER-SHARE', 'B-ENTRIES-EXITS', 'B-EXIT-NA-CANCEL', 'B-EXIT-OWN', 'B-EXIT-PART-TICKS',
      'B-EXIT-PLACED', 'B-EXIT-REVERSAL', 'B-EXIT-SAME-ID', 'B-FEE-ANY-ORDER', 'B-FILLS', 'B-FILLS-CALL', 'B-FILLS-LAST', 'B-FILLS-LEVELS', 'B-FILLS-REENTER',
      'B-FILLS-SIZE', 'B-FUNDS-CALL', 'B-GAP-AFTER-MARKET', 'B-GAP-AGAIN', 'B-GAP-EXIT-ENTRY', 'B-GAP-EXIT-TURN', 'B-IMMEDIATELY', 'B-LEVEL-EXIT-ENTRY',
      'B-LIMIT-ENTRY', 'B-LIMIT-TICKS', 'B-MARGIN-CALL-CLOSE', 'B-MARGIN-CALL-MANY', 'B-MARGIN-CALL-PARTS', 'B-PART-EACH', 'B-POC-FILLS', 'B-POC-PRICE',
      'B-PYR-CALL', 'B-QTY-FEE', 'B-QTY-MARGIN0', 'B-QTY-NONE', 'B-REVERSE-DROPS-EXITS', 'B-RISK-DAY-LOSS', 'B-RISK-DAY-ORDERS', 'B-RISK-DDOWN-HALT', 'B-RISK-LOSS-DAYS',
      'B-RISK-MAX-SIZE', 'B-SAME-LIMIT', 'B-STOP-LIMIT', 'B-STOP-TRAIL', 'B-TRAIL-AT-ENTRY', 'B-TRAIL-CHANGED', 'B-TRAIL-HALF', 'B-TRAIL-PART-TICKS',
      // ⭐ MK-LOOK (engine 105): the presentation rule, pinned by w9-mk1-markers-rddt-1d-2026-12-10 (41 markers equal)
      'MK-LOOK',
    ].sort())
  })
  it('with the real ledger a run that exercises only pinned rules completes; an unpinned rule stops it by name', () => {
    // SCRIPT exercises B-VAL, B-FILL, B-MARKET, B-CLOSE, B-DEFAULTS, B-DIR, B-FIFO, B-MARGIN, B-QTY, B-SIG, all pinned
    const { err, res } = attempt(SCRIPT) // no brokerPinned: the committed ledger
    expect(err).toBeUndefined()
    expect(res.broker.record.rulesUsed).toEqual(expect.arrayContaining(['B-VAL', 'B-FILL', 'B-MARKET']))
    // a script that exercises an UNPINNED rule (here B-CLOSE-QTY, a close of part of the position, taken out of the ledger) stops
    const PART = '//@version=5\nstrategy("t")\nif bar_index == 3\n    strategy.entry("L", strategy.long, qty = 4)\n'
      + 'if bar_index == 6\n    strategy.close("L", qty = 1)\nplot(strategy.position_size)\n'
    expect(attempt(PART).err).toBeUndefined()
    const r = attempt(PART, { pins: (id) => id !== 'B-CLOSE-QTY' })
    expect(r.err && r.err.guard).toBe('runtime:strategy-unpinned')
    expect(r.err.rule).toBe('B-CLOSE-QTY')
  })
  it('every rule the run used, taken out of the pin set one at a time, stops the run naming THAT rule', () => {
    const full = attempt(SCRIPT, { pins: ALL })
    expect(full.err).toBeUndefined()
    const used = full.res.broker.record.rulesUsed
    expect(used.length).toBeGreaterThanOrEqual(6)
    for (const rule of used) {
      const { err } = attempt(SCRIPT, { pins: (id) => id !== rule })
      expect(err && err.guard, rule).toBe('runtime:strategy-unpinned')
      expect(err.rule).toBe(rule)
    }
  })
  it('the price-order and reversal rules are pin-gated too', () => {
    const src = '//@version=5\nstrategy("t", pyramiding = 2)\nif bar_index == 2\n    strategy.entry("L", strategy.long, qty = 2)\n'
      + '    strategy.exit("x", "L", limit = 140, stop = 90)\nif bar_index == 6\n    strategy.entry("S", strategy.short, qty = 3)\n'
      + 'if bar_index == 7\n    strategy.entry("S", strategy.short, qty = 3)\nplot(strategy.position_size)\n'
    const full = attempt(src, { pins: ALL })
    expect(full.err).toBeUndefined()
    for (const rule of full.res.broker.record.rulesUsed) {
      const { err } = attempt(src, { pins: (id) => id !== rule })
      expect(err && err.rule, rule).toBe(rule)
    }
    expect(full.res.broker.record.rulesUsed).toEqual(expect.arrayContaining(['B-REVERSE', 'B-PYR', 'B-EXIT-BIND']))
  })
  it('a rule with no queued capture is refused saying so', () => {
    const { err } = attempt(`${V5}if bar_index == 3\n    strategy.cancel_all()\nplot(strategy.opentrades)\n`, { pins: (id) => id !== 'B-CANCEL' })
    expect(err.rule).toBe('B-CANCEL')
    // W9-T5 r1: B-CANCEL's row is W9-X5 (queued on origin/fix/pine-capture-queue-hygiene d1a6cb9fb3)
    expect(err.message).toMatch(/capture row W9-X5/)
  })
  it('the rule tables are the only vocabulary: the ledger can name nothing outside them', () => {
    // W9-T12: an emulator rule (BROKER_RULE_IDS) or a presentation rule (PRESENTATION_RULE_IDS)
    for (const r of Object.keys(RESOLVED.rules)) expect(isLedgerRuleId(r), r).toBe(true)
    // CONTROL: the check can fail -- an unknown id, a prototype key and a non-string are refused
    expect(isLedgerRuleId('NO-SUCH-RULE')).toBe(false)
    expect(isLedgerRuleId('toString')).toBe(false)
    expect(isLedgerRuleId(undefined)).toBe(false)
    expect(isLedgerRuleId('B-PATH')).toBe(true)
    expect(isLedgerRuleId('MK-LOOK')).toBe(true)
    expect(PRESENTATION_RULE_IDS).toEqual(['MK-LOOK'])
    expect(PRESENTATION_RULES['MK-LOOK'].capture).toBe('W9-MK1')
    // a presentation rule is never an emulator rule
    for (const id of PRESENTATION_RULE_IDS) expect(BROKER_RULE_IDS).not.toContain(id)
    for (const id of BROKER_RULE_IDS) expect(BROKER_RULES[id].what.length).toBeGreaterThan(5)
  })
  it('RAIL: the test-only pin predicate is named in vm.js only (broker.js takes it as data.isPinned)', () => {
    const root = path.resolve(__dirname, '../../..')
    const hits = []
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const f = path.join(d, e.name)
        if (e.isDirectory()) { if (e.name !== '__tests__' && e.name !== 'node_modules') walk(f); continue }
        if (!/\.jsx?$/.test(e.name) || /\.test\./.test(e.name)) continue
        if (/\bbrokerPinned\b/.test(fs.readFileSync(f, 'utf8'))) hits.push(e.name)
      }
    }
    walk(root)
    expect(hits.sort()).toEqual(['vm.js'])
  })
})

describe('W9-T1 the history window and the forming bar', () => {
  it('a run told no window, or holding more bars than it, is refused runtime:strategy-start', () => {
    expect(attempt(SCRIPT, { pins: ALL, window: null }).err.guard).toBe('runtime:strategy-start')
    const e = attempt(SCRIPT, { pins: ALL, window: 10 }).err
    expect(e.guard).toBe('runtime:strategy-start')
    expect(e.message).toMatch(/most recent 10 bars/)
    expect(attempt(SCRIPT, { pins: ALL, window: 30 }).err).toBeUndefined()
  })
  it('the forming bar is not executed (outputs na) and B-EXEC is pin-gated', () => {
    const { res } = attempt(SCRIPT, { pins: ALL, confirmed: false })
    expect(Number.isNaN(res.outputs[0][29])).toBe(true)
    expect(Number.isNaN(res.outputs[0][28])).toBe(false)
    expect(attempt(SCRIPT, { pins: (id) => id !== 'B-EXEC', confirmed: false }).err.rule).toBe('B-EXEC')
    expect(attempt(SCRIPT, { pins: (id) => id !== 'B-EXEC', confirmed: true }).err).toBeUndefined()
    // ⭐⭐ (2026-11-18) THE BROKER ASKS IT, so a run that left the forming bar out RECORDS the rule (`rulesUsed`: what a
    // capture may pin), dated on the forming bar (ruling D11), and a run of closed bars never asks it.
    // ⚰️ The vm asked it outside the broker's ledger: no run reported B-EXEC, so no capture could pin it.
    expect(res.broker.record.rulesUsed).toContain('B-EXEC')
    expect(res.broker.ruleFirstBars['B-EXEC']).toBe(29)
    expect(attempt(SCRIPT, { pins: ALL, confirmed: true }).res.broker.record.rulesUsed).not.toContain('B-EXEC')
  })
  it('a run off the listing still stops by name', () => {
    expect(attempt(SCRIPT, { pins: ALL, listing: false }).err.message).toMatch(/Q-S1n/)
  })
})

describe('W9-T1 rule 11: what a run cannot say the same of twice refuses broker mode by name', () => {
  const read = 'plot(strategy.position_size)\n'
  const src = (head, body) => `//@version=5\nstrategy("t"${head})\n${body}if bar_index == 3\n    strategy.entry("L", strategy.long)\n${read}`
  // engine 150: read on TradingView, every trade equal (hist-check-419 to -424), so they build. The requests of a higher timeframe are
  // supplied by the caller, so what is asked here is only that nothing refuses them by name
  it.each([
    ['security with lookahead_on', 'x = request.security(syminfo.tickerid, "W", close, lookahead = barmerge.lookahead_on)\n'],
    ['security (higher timeframe)', 'x = request.security(syminfo.tickerid, "W", close)\n'],
    ['timenow', 'x = timenow\n'],
    ['barstate.islast', 'x = barstate.islast ? 1 : 0\n'],
    ['varip', 'varip int x = 0\nx += 1\n'],
  ])('%s is served (engine 150)', (_n, body) => {
    expect(attempt(src('', body), { pins: ALL }).refused).toBeUndefined()
  })
  it.each(['barstate.isrealtime', 'barstate.isconfirmed'])('%s: a chart that does not say whether its newest bar is finished keeps its own refusal', (name) => {
    expect(attempt(src('', `x = ${name} ? 1 : 0\n`), { pins: ALL }).refused.guard).toBe('runtime:realtime-untold')
  })
  it.each(['calc_on_order_fills', 'calc_on_every_tick'])('varip in a strategy that runs again on a bar (%s) refuses', (flag) => {
    expect(attempt(src(`, ${flag} = true`, 'varip int x = 0\nx += 1\n'), { pins: ALL }).refused).toBeDefined()
    // the control: that setting written `false` is the once-a-bar strategy
    expect(attempt(src(`, ${flag} = false`, 'varip int x = 0\nx += 1\n'), { pins: ALL }).refused).toBeUndefined()
  })
  it('a construct only in a comment or a string does not refuse', () => {
    const r = attempt(`${V5}// timenow barstate.islast\nplot(strategy.position_size, title = "varip timenow")\n`, { pins: ALL })
    expect(r.refused).toBeUndefined()
  })
  it('a strategy with none builds', () => {
    expect(attempt(SCRIPT, { pins: ALL }).err).toBeUndefined()
  })
})

describe('W9-T1 the record skeleton, keyed by bar time', () => {
  it('every trade carries entry/exit TIMES and the rule each fill rested on', () => {
    const { res } = attempt(SCRIPT, { pins: ALL })
    const rec = res.broker.record
    expect(rec.schema).toBe('uct.strategy-record/v0')
    expect(rec.trades).toHaveLength(1)
    expect(rec.trades[0].entry).toEqual({ time: QUIET[4].t, price: 104, rule: 'B-MARKET' })
    expect(rec.trades[0].exit).toEqual({ time: QUIET[11].t, price: 111, rule: 'B-CLOSE' })
    expect(JSON.stringify(rec)).not.toMatch(/bar_index|"bar":/)
  })
})

describe('W9-T1 the opcode and an order inside an if', () => {
  it('OP.BROKER sits after OBJ_DELETE, shares no number, and is implemented', () => {
    expect(OP.BROKER).toBe(100)
    expect(OP.BROKER).toBeGreaterThan(OP.OBJ_DELETE)
    expect(new Set(Object.values(OP)).size).toBe(Object.values(OP).length)
    expect(IMPLEMENTED.has(OP.BROKER)).toBe(true)
  })
  it('F10: an `if` reading a broker value around an order is lowered, not skipped', () => {
    const src = `${V5}if bar_index == 2\n    strategy.entry("L", strategy.long)\n`
      + 'if strategy.position_size > 0\n    strategy.exit("x", "L", limit = 400, stop = 90)\n'
      + 'if strategy.position_size > 0 and bar_index == 8\n    strategy.close("L")\nplot(strategy.position_size)\n'
    const { res, err } = attempt(src, { pins: ALL })
    expect(err).toBeUndefined()
    expect(Array.from(res.outputs[0].slice(2, 12))).toEqual([0, 1, 1, 1, 1, 1, 1, 0, 0, 0])
  })
})

describe('W9-T1 the gate is dark by default', () => {
  it('with no build option and no VITE flag, a broker value refuses pine:strategy-call exactly as before', () => {
    const b = buildRuntimeIr(SCRIPT, { bars: QUIET, inputs: {}, symbol: SYMBOL })
    expect(b.ok).toBe(false)
    expect(b.refusal.guard).toBe('pine:strategy-call')
  })
})
