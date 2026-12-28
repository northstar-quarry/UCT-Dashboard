// (2026-12-28, press design B) which pieces a browser that set nothing gets, and who can change that. The three that move work
// PR #5868 moved (and lost arrows with) stay off until they are measured: turning one on for everyone is a decision, made here.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

const KEYS = {
  afterPaint: 'uct.press.afterPaint', tfOnePass: 'uct.press.tfOnePass', heldSpan: 'uct.press.heldSpan',
  headerInRender: 'uct.press.headerInRender', quietResets: 'uct.press.quietResets',
}
const load = async (killed = false) => {
  vi.resetModules()
  vi.doMock('../../lib/chartSpeed', () => ({ chartSpeedKilled: () => killed }))
  const m = await import('./pressSwitches')
  return Object.fromEntries(Object.keys(KEYS).map((n) => [n, m.pressOn(n)]))
}
beforeEach(() => { localStorage.clear() })
afterEach(() => { localStorage.clear(); vi.doUnmock('../../lib/chartSpeed'); vi.resetModules() })

describe('the press switches', () => {
  it('a browser that set nothing: the first two on, the three riskier ones off', async () => {
    expect(await load()).toEqual({ afterPaint: true, tfOnePass: true, heldSpan: false, headerInRender: false, quietResets: false })
  })
  it("a key turns its own piece on ('1') or off ('0') and no other", async () => {
    const base = await load()
    for (const [name, key] of Object.entries(KEYS)) {
      localStorage.clear()
      localStorage.setItem(key, base[name] ? '0' : '1')
      expect(await load(), key).toEqual({ ...base, [name]: !base[name] })
    }
  })
  it("the server's chart speed kill turns every piece off, over a browser's '1'", async () => {
    for (const key of Object.values(KEYS)) localStorage.setItem(key, '1')
    expect(Object.values(await load())).toEqual([true, true, true, true, true])
    expect(Object.values(await load(true))).toEqual([false, false, false, false, false])
  })
})
