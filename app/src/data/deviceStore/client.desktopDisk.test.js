// @vitest-environment node
// THE PC'S FREE DISK RIDES ON THE INGEST ASK, WHERE THE HOST CAN TELL (client.js DISK_ASK_MS, engine.js M5b). The desktop
// app's bridge ('disk-space') answers {free, total}; the ask then carries `disk`, which the leader's engine keeps a floor
// of. A browser (no bridge), an old app (no capability), a null answer or one later than DISK_ASK_MS: the ask goes out
// without `disk` = unknown = every pack, as before.
import { describe, it, expect, vi } from 'vitest'
import { createDeviceClient, DISK_ASK_MS } from './client'

const URL_ = 'https://x.test/seed/latest.json'
const GiB = 1024 ** 3
const ops = (w, op) => w.posted.filter((m) => m.op === op)
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }

function harness(extra = {}) {
  const w = { posted: [], onmessage: null, onerror: null, terminate: vi.fn() }
  w.postMessage = (m) => { w.posted.push(m) }
  const env = { idles: [], ticks: [], timers: [] }
  const clock = { t: 1_800_000_000_000 }
  const c = createDeviceClient({
    makeWorker: () => w, afterPaint: (fn) => fn(), idle: (fn) => { env.idles.push(fn) },
    manifestUrl: () => URL_, now: () => clock.t, visible: () => true, onVisibilityChange: () => {},
    setIntervalFn: (fn) => { env.ticks.push(fn); return 7 }, clearIntervalFn: () => {},
    setTimer: (fn, ms) => { const h = { fn, ms, on: true }; env.timers.push(h); return h }, clearTimer: (h) => { if (h) h.on = false },
    firstSeedNow: () => true, killed: () => false, keyNow: () => 'on',
    ...extra,
  })
  const idleNow = () => { for (const fn of env.idles.splice(0)) fn() }
  const tick = () => { for (const fn of env.ticks) fn() }
  const fire = (ms) => { for (const h of env.timers) if (h.on && h.ms === ms) { h.on = false; h.fn() } }
  return { w, c, env, clock, idleNow, tick, fire }
}

describe('the ingest ask carries the PC free disk where the desktop app can tell', () => {
  it('a browser (the default: no bridge): the ask goes out at once, with no disk, exactly as before', () => {
    const h = harness({ diskSpace: undefined })   // the real default reads lib/desktopBridge: no window here
    h.c.start(); h.idleNow()
    expect(ops(h.w, 'ingest')).toHaveLength(1)
    expect(ops(h.w, 'ingest')[0]).not.toHaveProperty('disk')
  })

  it('an old app or no answer (null): the ask goes out at once without disk', () => {
    const h = harness({ diskSpace: () => null })
    h.c.start(); h.idleNow()
    expect(ops(h.w, 'ingest')).toHaveLength(1)
    expect(ops(h.w, 'ingest')[0]).not.toHaveProperty('disk')
  })

  it("the desktop app: the first ask and the 30-minute re-check carry {free, total}, re-measured each time", async () => {
    let free = 4 * GiB
    let at = 111
    const asked = []
    const h = harness({ diskSpace: () => { asked.push(free); return Promise.resolve({ free, total: 256 * GiB, at }) } })
    h.c.start(); h.idleNow()
    await flush()
    expect(ops(h.w, 'ingest')).toHaveLength(1)
    expect(ops(h.w, 'ingest')[0]).toMatchObject({ manifestUrl: URL_ })
    expect(ops(h.w, 'ingest')[0].disk).toEqual({ free: 4 * GiB, total: 256 * GiB, at: 111 })   // `at`: the shell's statfs time
    expect(h.env.timers.filter((t) => t.on)).toHaveLength(0)       // the DISK_ASK_MS guard is cleared
    free = 1 * GiB
    at = 222
    h.clock.t += 31 * 60_000
    h.tick(); h.idleNow()
    await flush()
    expect(ops(h.w, 'ingest')).toHaveLength(2)
    expect(ops(h.w, 'ingest')[1]).toMatchObject({ recheck: true })
    expect(ops(h.w, 'ingest')[1].disk).toEqual({ free: 1 * GiB, total: 256 * GiB, at: 222 })
    expect(asked).toEqual([4 * GiB, 1 * GiB])
  })

  it('a shell that does not answer within DISK_ASK_MS: the ask goes without disk, and a late answer adds nothing', async () => {
    let answer
    const h = harness({ diskSpace: () => new Promise((r) => { answer = r }) })
    h.c.start(); h.idleNow()
    await flush()
    expect(ops(h.w, 'ingest')).toHaveLength(0)                    // waiting for the shell, at most DISK_ASK_MS
    h.fire(DISK_ASK_MS)
    await flush()
    expect(ops(h.w, 'ingest')).toHaveLength(1)
    expect(ops(h.w, 'ingest')[0]).not.toHaveProperty('disk')
    answer({ free: GiB, total: 2 * GiB })
    await flush()
    expect(ops(h.w, 'ingest')).toHaveLength(1)
  })

  // ⛔ the engine reads a `disk` it cannot use as a FULL disk (review of #4332): the field is sent only with finite,
  // non-negative free and a positive total, and is otherwise ABSENT (never null, 0 or '')
  it('an unknown or failed statfs (the shell answers null), a rejected, throwing or malformed answer: NO disk field, never a lost ask', async () => {
    for (const diskSpace of [() => Promise.resolve(null), () => Promise.resolve(undefined), () => Promise.reject(new Error('gone')), () => { throw new Error('gone') },
      () => Promise.resolve({ free: null, total: 256 * GiB }), () => Promise.resolve({ free: 4 * GiB, total: null }), () => Promise.resolve({ free: '', total: '' }),
      () => Promise.resolve({ free: 'x', total: 1 }), () => Promise.resolve({ free: -1, total: 1 }), () => Promise.resolve({ free: 1, total: 0 }), () => Promise.resolve({ free: NaN, total: 2 })]) {
      const h = harness({ diskSpace })
      h.c.start(); h.idleNow()
      await flush()
      expect(ops(h.w, 'ingest')).toHaveLength(1)
      expect(ops(h.w, 'ingest')[0]).not.toHaveProperty('disk')
    }
  })

  it('an answer without a usable `at` (not a finite number) sends free and total only: never at null, NaN or a string', async () => {
    for (const at of [undefined, null, NaN, '5']) {
      const h = harness({ diskSpace: () => Promise.resolve({ free: GiB, total: 2 * GiB, at }) })
      h.c.start(); h.idleNow()
      await flush()
      expect(ops(h.w, 'ingest')[0].disk).toEqual({ free: GiB, total: 2 * GiB })
    }
  })

  it('a client stopped while the shell answers sends nothing', async () => {
    let answer
    const h = harness({ diskSpace: () => new Promise((r) => { answer = r }) })
    h.c.start(); h.idleNow()
    h.c.shutdown()
    answer({ free: GiB, total: 2 * GiB })
    await flush()
    expect(ops(h.w, 'ingest')).toHaveLength(0)
  })
})
