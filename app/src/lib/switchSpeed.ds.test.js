// The switch report's `ds` rows (2026-12-08): the same samples once more, split by the device store's state for the
// group's finest chart (setSwitchEnv `ds`, read in the frame callback). The server's list is pinned equal by
// tests/test_perf_beacon_ds.py.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  SWITCH_DS, switchObserver, chartPainted, setSwitchEnv, takeSwitchCounts, __resetSwitchSpeedForTests, __setSwitchClockForTests,
} from './switchSpeed'

const G = 'charts:A'
let frames
let clock

beforeEach(() => {
  __resetSwitchSpeedForTests()
  frames = []
  clock = 0
  __setSwitchClockForTests(() => clock)
  vi.stubGlobal('requestAnimationFrame', (cb) => { frames.push(cb); return frames.length })
})
afterEach(() => { vi.unstubAllGlobals(); setSwitchEnv(); __resetSwitchSpeedForTests() })

const member = (tf) => ({ key: {}, tf: () => tf })
const group = (...members) => new Map(members.map((m, i) => [i + 1, m]))
function arrow(sym, members) {
  const ev = new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown' })
  document.body.addEventListener('keydown', () => switchObserver.press({}, G, sym, members), { once: true })
  document.body.dispatchEvent(ev)
  return ev.timeStamp
}
async function frame(at) {
  await Promise.resolve()
  await Promise.resolve()
  clock = at
  frames.splice(0).forEach((cb) => cb(at))
}
/** One switch of `members`, drawn `ms` after the press. */
async function switchOf(sym, ms, ...members) {
  const t0 = arrow(sym, group(...members))
  for (const m of members) chartPainted(m.key, sym, 300, 'full')
  await frame(t0 + ms)
}
const row = (tf, ds, bucket) => { const r = [tf, SWITCH_DS.indexOf(ds), ...Array(11).fill(0)]; r[2 + bucket] = 1; return r }

describe('the ds rows', () => {
  it('each sample is filed under the ds the page names for the FINEST chart, read once per sample', async () => {
    const asked = []
    setSwitchEnv({ store: true, ds: (tf) => { asked.push(tf); return tf === '1' ? 'gap' : 'ready' } })
    await switchOf('AAA', 21, member('D'), member('1'))     // a D + 1m pair: the 1m chart's state; 16-25
    await switchOf('BBB', 45, member('5'))                  // 40-50
    const got = takeSwitchCounts()
    expect(asked).toEqual(['1', '5'])
    expect(got.ds).toEqual([row(0, 'gap', 1), row(1, 'ready', 4)])
    // the same samples as the cells, split another way
    const sum = (rows, from) => rows.reduce((a, r) => a + r.slice(from).reduce((x, y) => x + y, 0), 0)
    expect(sum(got.ds, 2)).toBe(sum(got.cells, 5))
    expect(takeSwitchCounts()).toBeNull()                   // forgotten with the cells
  })

  it("a name the list does not hold, or a throw, is 'unknown'; no `ds` function: no `ds` rows at all", async () => {
    setSwitchEnv({ ds: () => 'off:who-knows' })
    await switchOf('AAA', 10, member('5'))
    setSwitchEnv({ ds: () => { throw new Error('x') } })
    await switchOf('BBB', 10, member('5'))
    expect(takeSwitchCounts().ds).toEqual([[1, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]])
    setSwitchEnv({})
    await switchOf('CCC', 10, member('5'))
    const got = takeSwitchCounts()
    expect(got.cells).toHaveLength(1)
    expect('ds' in got).toBe(false)
  })

  it('every name is one of the list, which starts with unknown (what a page that cannot name it files under)', () => {
    expect(SWITCH_DS[0]).toBe('unknown')
    expect(new Set(SWITCH_DS).size).toBe(SWITCH_DS.length)
    for (const n of ['off:media-width', 'no-opfs', 'no-quota', 'seeding', 'gap', 'ready']) expect(SWITCH_DS).toContain(n)
    expect(SWITCH_DS.slice(-2)).toEqual(['held:no-room', 'held:expired'])   // APPENDED (12-12, 12-29): the list is sent by index
  })
})
