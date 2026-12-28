// The chart of a host that builds it at a click (ReadyChartPane.jsx). What the dark pool does with it: pages/DarkPool.ahead.test.jsx (A2, A10, A11).
//   P1 the code for a click that has not come yet is fetched first and run in an idle moment after that, never where the last file arrives
//   P2 a click in between runs it at once, and the idle moment runs nothing
//   P3 a click before the code is here: the stand-in, then the chart when it lands, on React's own clock: not 300 ms after the stand-in
//   P3 CONTROL `plain`, React's own lazy: the stand-in is still there when the code has long landed
// Mutation proof: the idle moment not waited for -> P1 red; run before its files are in -> P1 red; each asker's own fetch -> P2 red; the landed code left
// to React's `lazy` -> P3 red.
import { Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const st = vi.hoisted(() => ({ ran: 0, files: 0, landed: null, idle: [] }))
let M
beforeEach(async () => {
  vi.resetModules()
  let land; st.landed = new Promise((r) => { land = r }); st.land = land
  st.ran = 0; st.files = 0; st.idle = []
  window.requestIdleCallback = (fn) => { st.idle.push(fn); return 1 }
  vi.doMock('../../../lib/fetchOnly', () => ({ fetchOnly: () => { st.files += 1; return st.landed } }))
  vi.doMock('./ChartPane', () => { st.ran += 1; return { default: ({ sym }) => <b data-testid="pane">{sym}</b> } })
  M = await import('./ReadyChartPane')
})
afterEach(() => { delete window.requestIdleCallback })
const soon = () => new Promise((r) => setTimeout(r, 20))
const idle = async () => { for (const fn of st.idle.splice(0)) fn(); await soon() }

describe('the code, ahead of the click', () => {
  it('P1 its files first, and run only when the browser is idle after that', async () => {
    const ready = M.prepareChartPane()
    await idle()
    expect([st.files, st.ran], 'its files are on their way').toEqual([1, 0])
    st.land(); await soon()
    expect([st.ran, st.idle.length, M.chartPaneHere()], 'they are here: it waits for an idle moment').toEqual([0, 1, false])
    await idle(); await ready
    expect([st.ran, M.chartPaneHere()]).toEqual([1, true])
  })
  it('P2 a click in between runs it, once', async () => {
    const ready = M.prepareChartPane()
    st.land(); await soon()
    await M.loadChartPane()
    expect(st.ran).toBe(1)
    const again = vi.fn(); vi.doMock('./ChartPane', () => { again(); return { default: () => null } })
    await idle(); await ready
    await M.prepareChartPane()
    expect([again.mock.calls.length, st.files], 'nothing asked for again').toEqual([0, 1])
  })
})

describe('a click before the code is here', () => {
  // (React keeps no hold inside `act`, so these run on React's own clock)
  const standInFor = async (plain) => {
    const env = globalThis.IS_REACT_ACT_ENVIRONMENT, box = document.body.appendChild(document.createElement('div')), root = createRoot(box)
    globalThis.IS_REACT_ACT_ENVIRONMENT = false
    const Pane = M.default, until = (what) => vi.waitFor(() => { if (!box.querySelector(what)) throw new Error(`no ${what} yet`) }, { interval: 2, timeout: 3000 })
    try {
      root.render(<Suspense fallback={<i>wait</i>}><Pane plain={plain} standIn={<i>wait</i>} sym="AMD" /></Suspense>)
      await until('i')
      const t0 = performance.now()
      await until('b')
      return performance.now() - t0
    } finally { root.unmount(); await soon(); box.remove(); globalThis.IS_REACT_ACT_ENVIRONMENT = env }
  }
  it('P3 the chart takes its place when it lands', async () => { expect(await standInFor(false)).toBeLessThan(250) })
  it('P3 CONTROL React holds it back for 300 ms', async () => { expect(await standInFor(true)).toBeGreaterThan(280) })
})
