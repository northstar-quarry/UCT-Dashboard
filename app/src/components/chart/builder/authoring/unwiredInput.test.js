// ⭐⭐ (2026-11-29, hidden set H05 / H26) a setting the patch adds must be read by a formula, or the patch is refused.
import { describe, it, expect } from 'vitest'
import { applyPatch } from './applyPatch'

const env = (ops) => ({ contract: 'uct.authoring.patch/1', baseRevision: 0, assumptions: [], ops })
const atr = (len) => ({ type: 'call', name: 'atr', args: [{ type: 'series', name: 'high' }, { type: 'series', name: 'low' },
  { type: 'series', name: 'close' }, len] })
const lenInput = { key: 'len', label: 'ATR length', default: 14, min: 1, max: 200 }

describe('a declared setting must be read', () => {
  it('⛔ a setting beside a formula that keeps the number fixed is refused by name, with how to wire it', () => {
    const r = applyPatch(null, env([{ op: 'create', name: 'ATR', placement: 'pane', inputs: [lenInput],
      outputs: [{ key: 'a', label: 'ATR', tree: atr({ type: 'num', value: 14 }) }] }]), { gateCtx: { tf: 'D', symbol: 'AAPL' } })
    expect(r.status).toBe('refused')
    const e = r.errors.find((x) => x.code === 'input:unwired')
    expect(e.message).toContain('"len"')
    expect(e.message).toContain('A LENGTH or a window is never a declared setting')
  })
  it('⭐ a multiple the formula reads by name applies (a length stays a literal, itself a setting)', () => {
    const mult = { key: 'mult', label: 'ATR multiple', default: 2, min: 0.1, max: 10 }
    const tree = { type: 'op', name: '*', args: [atr({ type: 'num', value: 14 }), { type: 'series', name: 'mult' }] }
    const r = applyPatch(null, env([{ op: 'create', name: 'ATR', placement: 'pane', inputs: [mult],
      outputs: [{ key: 'a', label: 'ATR x', tree }] }]), { gateCtx: { tf: 'D', symbol: 'AAPL' } })
    expect(r.status, JSON.stringify(r.errors)).toBe('applied')
  })
})
