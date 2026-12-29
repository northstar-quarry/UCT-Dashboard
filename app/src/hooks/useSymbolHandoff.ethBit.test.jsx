// The switches report's extended-hours bit, through the handoff's own line (2026-12-29).
//
// useSymbolHandoff hands the page's facts to the instrument AT MODULE LOAD (setSwitchEnv). The page's ethSwitchOn()
// fixes its answer for the whole page load at its FIRST call, so that line must hand the function over and never
// call it: a call there would decide the member's answer before the app's own sign-in answer has. The instrument
// asks only as a report is built, after a press.
//
// Real: useSymbolHandoff's module body, lib/switchSpeed. Stubbed: the page's ethSwitchOn (counted), the bar store.
import { describe, it, expect, vi, afterEach } from 'vitest'

vi.mock('../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../data/barStore/prefetch', () => ({
  peekDisplayable: () => true, lakePending: () => false, deepPending: () => false, holdsBars: () => true, heldRows: () => 0,
  prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}), prefetchBarsToIDB: () => {},
}))
vi.mock('../utils/prefetchBars', () => ({ prefetchBarsToIDB: () => {}, prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}) }))
vi.mock('../utils/barsMemCache', () => ({ memPeek: () => null }))
vi.mock('../components/chart/engine/serverCompute', () => ({ columnsReadyFor: () => true, whenColumnsReady: () => new Promise(() => {}), warmColumnsFor: () => {} }))
const asked = vi.hoisted(() => (globalThis.__ethAsked ??= { n: 0, answer: true }))      // (one count, whoever imports this file)
vi.mock('../data/deviceStore/ethSwitch', async (original) => ({ ...(await original()), ethSwitchOn: () => { asked.n += 1; return asked.answer } }))

import { switchObserver, chartPainted, peekSwitchCounts, takeSwitchCounts, __resetSwitchSpeedForTests, __setSwitchClockForTests } from '../lib/switchSpeed'

afterEach(() => { vi.unstubAllGlobals(); __resetSwitchSpeedForTests() })

/** `load` evaluates the handoff's module; then one switch is pressed and drawn, and a report is built. */
export async function handsTheQuestionOver(load) {
  __resetSwitchSpeedForTests()
  asked.n = 0
  asked.answer = true
  await load()
  expect(asked.n, 'evaluating the module asks nobody').toBe(0)
  expect(peekSwitchCounts(), 'nothing counted: no report, nobody asked').toBeNull()
  let frames = []
  let clock = 0
  __setSwitchClockForTests(() => clock)
  vi.stubGlobal('requestAnimationFrame', (cb) => { frames.push(cb); return frames.length })
  const press = async (sym) => {
    const member = { key: {}, tf: () => '5' }
    const ev = new MouseEvent('click', { bubbles: true })
    document.body.addEventListener('click', () => switchObserver.press({}, 'charts:A', sym, new Map([[1, member]])), { once: true })
    document.body.dispatchEvent(ev)
    chartPainted(member.key, sym, 300, 'full')
    await Promise.resolve()
    await Promise.resolve()
    clock = ev.timeStamp + 21
    frames.splice(0).forEach((cb) => cb(clock))
  }
  await press('AAA')
  expect(asked.n, 'a press and its frame ask nobody').toBe(0)
  expect(peekSwitchCounts().eth, 'the report says what the page answered').toBe(1)
  expect(asked.n).toBe(1)
  asked.answer = false                       // (the real one is fixed for the page load; the instrument keeps no copy of it)
  expect(takeSwitchCounts().eth).toBe(0)
  expect(asked.n).toBe(2)
}

describe('the handoff hands the extended-hours question to the instrument and never asks it itself', () => {
  it('module load asks nobody; a press asks nobody; the report built after a press carries the answer', async () => {
    await handsTheQuestionOver(() => import('./useSymbolHandoff'))
  })
})
