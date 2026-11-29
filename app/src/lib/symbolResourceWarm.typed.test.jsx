// F6 (2026-11-29, trace 46274393172): typing CBLL passes C and CB, both real tickers, and each was told to this warmer
// as typed text. Their per-symbol reads (snapshot, delisted, single-stock ETFs) waited in the queue and went out AFTER
// Enter, beside the chart's own requests. A typed call now drops the queued asks of an earlier typed text.
import { it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mutate } from 'swr'
import {
  registerSymbolResource, warmSymbolResources, symbolResourceWarmStats, __resetSymbolResourceWarm, ACTIVE_MAX,
} from './symbolResourceWarm'
import { __resetDeskVisibility } from './deskVisibility'
import { REST_GATE_OFF_KEY, __resetRestGate } from './symbolPace'

const NEAR = { priority: true }
const TYPED = { priority: true, typed: true }
const flush = async (n = 12) => { for (let i = 0; i < n; i++) await Promise.resolve() }
let release

function held() {
  const calls = []
  const fn = vi.fn((key) => new Promise((resolve) => { calls.push({ key, resolve }) }))
  fn.calls = calls
  return fn
}

beforeEach(() => {
  __resetSymbolResourceWarm({ painted: true }); __resetDeskVisibility()
  try { localStorage.setItem(REST_GATE_OFF_KEY, '1') } catch { /* */ }   // the race gate is its own rail
})
afterEach(async () => {
  release?.(); release = null
  try { localStorage.removeItem(REST_GATE_OFF_KEY) } catch { /* */ }
  __resetRestGate()
  await mutate(() => true, undefined, { revalidate: false })
})

// The three request slots busy with rows ahead, so what is told next waits in the queue.
function busy(tag) {
  const f = held()
  release = registerSymbolResource((s) => `/api/t-${tag}/${s}`, f)
  const rows = Array.from({ length: ACTIVE_MAX }, (_, i) => `R${i}`)
  expect(warmSymbolResources(rows, 'D', NEAR)).toBe(ACTIVE_MAX)
  return f
}

it('a newer typed text drops the queued asks of the one before; the slot that frees goes to the newest', async () => {
  const f = busy('a')
  expect(warmSymbolResources(['C'], 'D', TYPED)).toBe(1)
  expect(symbolResourceWarmStats().queued).toBe(1)
  expect(warmSymbolResources(['CB'], 'D', TYPED)).toBe(1)
  expect(symbolResourceWarmStats().queued, 'C dropped, CB waits').toBe(1)
  f.calls[0].resolve({ ok: 1 })
  await flush()
  expect(f.calls.map((c) => c.key)).toEqual(['/api/t-a/R0', '/api/t-a/R1', '/api/t-a/R2', '/api/t-a/CB'])
})

it('CONTROL: the same typed text again keeps its ask, and a row ahead (not typed) drops nothing', async () => {
  busy('b')
  warmSymbolResources(['CB'], 'D', TYPED)
  warmSymbolResources(['CB'], 'D', TYPED)
  expect(symbolResourceWarmStats().queued).toBe(1)
  warmSymbolResources(['NX'], 'D', NEAR)
  expect(symbolResourceWarmStats().queued, 'CB and the row ahead').toBe(2)
})

it('CONTROL: an ask a row ahead also wants is not a typed one any more, so a newer typed text keeps it', async () => {
  const f = busy('c')
  warmSymbolResources(['CB'], 'D', TYPED)
  warmSymbolResources(['CB'], 'D', NEAR)       // a list row on CB asks too: it is now that row's ask
  warmSymbolResources(['CBLL'], 'D', TYPED)
  expect(symbolResourceWarmStats().queued).toBe(2)
  f.calls[0].resolve({ ok: 1 }); f.calls[1].resolve({ ok: 1 })
  await flush()
  expect(f.calls.map((c) => c.key).slice(3).sort()).toEqual(['/api/t-c/CB', '/api/t-c/CBLL'])
})

it('(review of #3265) an ask a row ahead queued FIRST keeps its row when a typed text asks for the same key, then moves on', async () => {
  const f = busy('d')
  warmSymbolResources(['CB'], 'D', NEAR)       // a row ahead on CB: queued untyped
  warmSymbolResources(['CB'], 'D', TYPED)      // the text reaches CB: the same ask, re-pushed
  warmSymbolResources(['CBLL'], 'D', TYPED)    // the text moves on
  expect(symbolResourceWarmStats().queued, "CB (the row's) and CBLL").toBe(2)
  f.calls[0].resolve({ ok: 1 }); f.calls[1].resolve({ ok: 1 })
  await flush()
  expect(f.calls.map((c) => c.key).slice(3).sort()).toEqual(['/api/t-d/CB', '/api/t-d/CBLL'])
})
