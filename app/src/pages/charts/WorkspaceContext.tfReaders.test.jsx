// app/src/pages/charts/WorkspaceContext.tfReaders.test.jsx
//
// ─── THE GROUPS' TIMEFRAMES REACH THEIR READERS IN AN IDLE SLOT, WITHIN A BOUND, NEVER AS A TRANSITION (2026-12-03) ──
//
// Rig 47003790504 (owner board, 4x CPU): the after-paint timer of a timeframe press cost 72 ms a press. The board's
// timeframe store tells its readers in that timer, and a useSyncExternalStore update is SyncLane: every reader (the
// embedded Watchlists and theme tracker pages, through their scoped sym contexts) and their warm effects rendered inside
// it, with the board's layout write batched in. No reader draws the timeframe, so they take it in the press's idle slot
// (tfIdle.js) now, as an ordinary update: never a transition, which would join the double buffer's re-target.
//
// Under React's own scheduler (no act(): act() flushes every lane at its end and would hide the lane):
//   R1 (red first) a store change renders no reader in the task that made it (nor in that task's microtasks); the reader
//      takes the value in a later task
//   R2 a stream of updates every 4 ms (ticks) cannot keep a reader off the new value past TF_IDLE_MAX_WAIT_MS (plus a
//      render)
//   R3 (control) a component whose render reads no timeframe is not re-rendered for one
//   R4 (red first against a transition) the change starts no transition: React renders every pending transition lane
//      together, so one would hold the double buffer's re-target commit (useDoubleBuffer startRet) until it rendered too
import { createElement as h, useState, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { vi, test, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { WorkspaceContext, useWorkspace } from './WorkspaceContext'
import { createGroupTfStore } from './groupTfStore'
import { TF_IDLE_MAX_WAIT_MS } from './tfIdle'

const TX = vi.hoisted(() => ({ calls: 0 }))
vi.mock('react', async (importOriginal) => {
  const orig = await importOriginal()
  const startTransition = (fn) => { TX.calls++; return orig.startTransition(fn) }
  return { ...orig, startTransition, default: { ...orig, startTransition } }
})

let prevAct
beforeAll(() => { prevAct = globalThis.IS_REACT_ACT_ENVIRONMENT; globalThis.IS_REACT_ACT_ENVIRONMENT = false })
afterAll(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = prevAct })

const roots = []
afterEach(() => { for (const r of roots.splice(0)) r.unmount() })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const microtasks = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }
const busy = (ms) => { const end = performance.now() + ms; while (performance.now() < end) { /* a long render */ } }

function setup({ readerCost = 0, readers = 1, ticker = false } = {}) {
  const store = createGroupTfStore({ defer: (fn) => { fn(); return () => false } })
  const value = { groupTfStore: store, get groupTfs() { return store.get().tfs }, get groupTfSets() { return store.get().sets } }
  const seen = []   // [performance.now(), tf] per reader render
  let nonReader = 0
  function Reader({ i }) {
    const { groupTfs } = useWorkspace()
    busy(readerCost)
    if (i === 0) seen.push([performance.now(), groupTfs.A])
    return h('i', null, groupTfs.A)
  }
  function NonReader() {
    const ws = useWorkspace()
    nonReader++
    return h('b', null, typeof ws.setGroupTf)
  }
  const tick = { stop: null }
  function Ticker() {
    const [n, setN] = useState(0)
    useEffect(() => {
      if (!ticker) return undefined
      const id = setInterval(() => setN((x) => x + 1), 4)
      tick.stop = () => clearInterval(id)
      return () => clearInterval(id)
    }, [])
    return h('s', null, n)
  }
  const el = document.createElement('div')
  const root = createRoot(el)
  roots.push(root)
  const kids = [h(Ticker, { key: 't' }), h(NonReader, { key: 'n' })]
  for (let i = 0; i < readers; i++) kids.push(h(Reader, { key: `r${i}`, i }))
  flushSync(() => { root.render(h(WorkspaceContext.Provider, { value }, ...kids)) })
  return { store, seen, nonReaders: () => nonReader, tick }
}

test('R1 a store change renders no reader in the task that made it; the reader takes it in a later task', async () => {
  const s = setup()
  await sleep(30)   // (mount, its effects and its subscriptions)
  const before = s.seen.length
  const nonBefore = s.nonReaders()
  const tx0 = TX.calls
  s.store.setTf('A', 'W')
  await microtasks()
  expect(s.seen.length - before, 'a reader rendered inside the task that changed the timeframe (a SyncLane update)').toBe(0)
  await sleep(50)
  expect(s.seen.at(-1)?.[1], 'NON-VACUITY: the reader never took the new timeframe').toBe('W')
  // R3 (control) in the same scene
  expect(s.nonReaders() - nonBefore, 'a component that reads no timeframe re-rendered for one').toBe(0)
  // R4 in the same scene
  expect(TX.calls - tx0, 'the timeframe reached its readers as a transition (it would join the double buffer\'s re-target)').toBe(0)
})

test('R2 a stream of urgent updates cannot keep a reader off the new timeframe past the bound', async () => {
  // two readers of 12 ms each, and the ticker's update every 4 ms: no idle period is ever long
  const s = setup({ readerCost: 12, readers: 2, ticker: true })
  await sleep(60)
  const t0 = performance.now()
  s.store.setTf('A', 'W')
  let at = null
  while (performance.now() - t0 < 3000) {
    const hit = s.seen.find(([t, tf]) => t >= t0 && tf === 'W')
    if (hit) { at = hit[0]; break }
    await sleep(10)
  }
  s.tick.stop?.()
  expect(at, 'the reader never took the new timeframe within 3 s (a starved transition)').not.toBeNull()
  expect(at - t0, `the reader took the new timeframe ${Math.round(at - t0)} ms after it changed`).toBeLessThan(TF_IDLE_MAX_WAIT_MS + 400)
}, 10000)
