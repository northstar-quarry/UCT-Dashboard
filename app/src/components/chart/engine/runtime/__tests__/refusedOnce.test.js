// app/src/components/chart/engine/runtime/__tests__/refusedOnce.test.js
//
// ─── A NAME WHOSE OWN LINE IS REFUSED IS REFUSED ONCE ───────────────────────────────────────────────────────────────
//
// In a request's helper each name that keeps history is worked out on its own line. Where the lowest of a tower of them is refused, every
// name above asked again, in each way it knows: twenty averages of averages (a published money-flow script) never ended.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { closeDoor, openDoor, paste } from './memberDoorRun.js'

vi.setConfig({ testTimeout: 240000 })
beforeEach(openDoor)
afterEach(closeDoor)

const tower = (n) => `//@version=5
indicator("t")
h(series float x, series int len, on) =>
    float r = na
    a0 = ta.linreg(x, 5, len)
${Array.from({ length: n }, (_, i) => `    a${i + 1} = ta.ema(a${i}, 3)`).join('\n')}
    if on
        r := a${n}
    r
plot(request.security(syminfo.tickerid, "W", h(close, close > open ? 3 : 9, close > 10)))
var seen = array.new_float()
seen.push(close)
plot(seen.sum())
`
const spent = (n) => {
  const t0 = performance.now()
  const r = paste(tower(n))
  return { ms: performance.now() - t0, r }
}

it('the work grows with the script, not by doubling', () => {
  spent(2)
  const small = spent(4)
  const tall = spent(12)
  expect(small.r.ok).toBe(false)
  expect(tall.r.ok).toBe(false)
  // (engine 159: a length that varies is worked out; how far AHEAD the line is read still is not, where it varies)
  expect(tall.r.reason).toMatch(/`len` is declared `series` in `h`/)
  expect(tall.ms, `${Math.round(small.ms)} ms for 4 names, ${Math.round(tall.ms)} ms for 12`).toBeLessThan(small.ms * 6 + 2000)
})
