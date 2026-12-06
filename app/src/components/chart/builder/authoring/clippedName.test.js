// (2026-12-06, value oracle IM069) a maths name that does not fit is no name: the assistant's own is kept
import { describe, it, expect } from 'vitest'
import { applyPatch } from './index'
import { derivedDefName, isClipped } from './derivedName'
import { parseFormula } from '../../engine/ast/parse'

const C = 'uct.authoring.patch/1'
const env = (rev, ops) => ({ contract: C, baseRevision: rev, ops, assumptions: [] })
const GATE = { tf: 'D', symbol: 'QQQ' }
const CREATE = {"op": "create", "name": "200 SMA Timing vs Buy & Hold", "placement": "pane", "primary": "strat", "outputs": [{"key": "strat", "label": "Strategy (long above 200 SMA)", "tree": {"type": "op", "name": "*", "args": [{"type": "call", "name": "exp", "args": [{"type": "call", "name": "cum", "args": [{"type": "call", "name": "nz", "args": [{"type": "op", "name": "?:", "args": [{"type": "offset", "value": 1, "args": [{"type": "op", "name": ">", "args": [{"type": "series", "name": "close"}, {"type": "call", "name": "sma", "args": [{"type": "series", "name": "close"}, {"type": "num", "value": 200}]}]}]}, {"type": "call", "name": "ln", "args": [{"type": "op", "name": "/", "args": [{"type": "series", "name": "close"}, {"type": "offset", "value": 1, "args": [{"type": "series", "name": "close"}]}]}]}, {"type": "num", "value": 0}]}, {"type": "num", "value": 0}]}]}]}, {"type": "num", "value": 100}]}}, {"key": "bh", "label": "Buy & hold", "tree": {"type": "op", "name": "*", "args": [{"type": "call", "name": "exp", "args": [{"type": "call", "name": "cum", "args": [{"type": "call", "name": "nz", "args": [{"type": "call", "name": "ln", "args": [{"type": "op", "name": "/", "args": [{"type": "series", "name": "close"}, {"type": "offset", "value": 1, "args": [{"type": "series", "name": "close"}]}]}]}, {"type": "num", "value": 0}]}]}]}, {"type": "num", "value": 100}]}}]}

describe('a clipped maths name never replaces the assistant name', () => {
  it('IM069 keeps "200 SMA Timing vs Buy & Hold" and "Strategy (long above 200 SMA)"', () => {
    const r = applyPatch(null, env(0, [CREATE]), { gateCtx: GATE })
    expect(r.status, JSON.stringify(r.errors)).toBe('applied')
    const d = r.definition
    expect(d.meta.name).toBe('200 SMA Timing vs Buy & Hold')
    expect(JSON.stringify(d.plots)).not.toMatch(/100 times/)
  })
  it('a short maths name still follows the maths', () => {
    const ast = parseFormula('ema(close, 21)').ast
    const r = applyPatch(null, env(0, [{ op: 'create', name: 'My line', placement: 'price', outputs: [{ key: 'v', label: 'Mine', tree: ast }] }]), { gateCtx: GATE })
    expect(r.status, JSON.stringify(r.errors)).toBe('applied')
    expect(r.definition.meta.name).toBe('EMA 21')
    expect(isClipped('EMA 21')).toBe(false)
  })
})
