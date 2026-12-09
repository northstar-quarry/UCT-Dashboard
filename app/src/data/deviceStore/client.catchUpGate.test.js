// @vitest-environment node
// ⭐ THE FEED'S CATCH-UP WAITS FOR A QUIET PAGE (2026-11-23, the live-session read of the device store, item 1b). The leader's
// minute feed starts on this page's first visibility report ('live'), and a feed that starts, or comes back after the app
// was hidden (liveFeed.visible -> consumer.syncNow), catches up at once: mid-session that is today.bin, the whole day so
// far, downloaded and replayed. ONE gate already holds the seed ingest: the first chart paint, then an idle period
// (client.js start(): afterPaint -> idle). The page-load report rides the same callback (G1 pins it). A member coming back
// to the app reported visible inside the visibility event itself, which is exactly when a member starts switching again:
// now that report waits for the same idle (G2), a hidden report still goes at once (the leader's feed keeps polling until
// 90 s after the last visible report: liveFeed VISIBLE_FRESH_MS; a hidden report changes nothing there), and a page
// hidden again before its idle reports nothing visible (G3). No new gate: the client's own `idle`.
// ⭐ (2026-12-08, workerCore FEED_AT_OPEN) ...PLUS ONE ASK AT OPEN. start() also asks the leader once, at once and only while
// visible, marked `atOpen` (the leader starts a feed whose seed serves then); the gate's reports above are unchanged (G1-G3
// count them without it). G4: the at-open ask; G5: none while hidden, none with this browser's '0'; G6: urgent reads say so.
import { describe, it, expect, vi } from 'vitest'
import { createDeviceClient } from './client'

function fakeWorker() {
  const w = { posted: [], onmessage: null, onerror: null, terminate: vi.fn() }
  w.postMessage = (m) => { w.posted.push(m) }
  return w
}
const lives = (w) => w.posted.filter((m) => m.op === 'live' && !m.atOpen).map((m) => m.visible)
const atOpens = (w) => w.posted.filter((m) => m.op === 'live' && m.atOpen === true)
const ingests = (w) => w.posted.filter((m) => m.op === 'ingest').length

function client({ vis, extra = {} }) {
  const w = fakeWorker()
  const painted = []
  const idles = []
  let onChange = null
  const c = createDeviceClient({
    makeWorker: () => w, manifestUrl: () => 'https://x.test/m.json',
    afterPaint: (fn) => { painted.push(fn) }, idle: (fn) => { idles.push(fn) },
    visible: () => vis.v, onVisibilityChange: (cb) => { onChange = cb }, setIntervalFn: () => 1, clearIntervalFn: () => {},
    storage: null, noteFiles: () => {}, killed: () => false, ...extra,
  })
  const runIdle = () => { const q = idles.splice(0); q.forEach((fn) => fn()) }
  return { w, c, painted, idles, runIdle, change: () => onChange?.() }
}

describe("the feed's catch-up waits for a quiet page", () => {
  it('G1 the page-load start: the feed is asked only after the first chart paint AND an idle period, with the seed ingest', () => {
    const vis = { v: true }
    const t = client({ vis })
    t.c.start()
    expect(lives(t.w)).toEqual([])
    t.painted.forEach((fn) => fn())                        // the first chart paint
    expect(lives(t.w)).toEqual([])                         // ...not yet: the page has not been idle
    expect(ingests(t.w)).toBe(0)
    t.runIdle()
    expect(ingests(t.w)).toBe(1)
    expect(lives(t.w)).toEqual([true])
    // the ingest is asked first, the feed after it (the leader starts the feed once the ingest in flight settles)
    expect(t.w.posted.findIndex((m) => m.op === 'ingest')).toBeLessThan(t.w.posted.findIndex((m) => m.op === 'live' && !m.atOpen))
  })

  it('G2 back from hidden: the visible report waits for the next idle; a hidden report goes at once', () => {
    const vis = { v: true }
    const t = client({ vis })
    t.c.start()
    t.painted.forEach((fn) => fn())
    t.runIdle()
    expect(lives(t.w)).toEqual([true])
    vis.v = false; t.change()
    expect(lives(t.w)).toEqual([true, false])              // hidden: at once (the leader's 90 s freshness, not this, stops the feed)
    vis.v = true; t.change()
    expect(lives(t.w)).toEqual([true, false])              // visible again: NOT inside the visibility event
    t.runIdle()
    expect(lives(t.w)).toEqual([true, false, true])        // ...at the next idle
  })

  it('G3 hidden again before that idle: nothing visible is reported', () => {
    const vis = { v: true }
    const t = client({ vis })
    t.c.start()
    t.painted.forEach((fn) => fn())
    t.runIdle()
    vis.v = false; t.change()
    vis.v = true; t.change()
    vis.v = false; t.change()
    t.runIdle()
    expect(lives(t.w)).toEqual([true, false, false])
  })

  it('G4 at open, while visible: ONE ask marked atOpen, before the paint, with the navigation start of the page', () => {
    const vis = { v: true }
    const t = client({ vis, extra: { openedAt: () => 1765200000000 } })
    t.c.start()
    expect(atOpens(t.w)).toEqual([expect.objectContaining({ op: 'live', visible: true, atOpen: true, openedAt: 1765200000000 })])
    expect(ingests(t.w)).toBe(0)                           // the seed ingest still waits for paint + idle
    t.painted.forEach((fn) => fn())
    t.runIdle()
    t.c.start()                                            // a second start asks nothing more
    expect(atOpens(t.w)).toHaveLength(1)
    expect(lives(t.w)).toEqual([true])                     // the gate's own report, as before
  })

  it('G5 no at-open ask while hidden, nor in a browser that set the key to 0', () => {
    const h = client({ vis: { v: false } })
    h.c.start()
    expect(atOpens(h.w)).toEqual([])
    const off = client({ vis: { v: true }, extra: { feedAtOpen: () => false } })
    off.c.start()
    expect(atOpens(off.w)).toEqual([])
  })

  it('G6 an urgent read is marked urgent; a background read is not', async () => {
    const t = client({ vis: { v: true } })
    t.c.start()
    t.c.getBars('AAA', '5', { urgent: true })
    t.c.getBars('BBB', '5')
    const reads = t.w.posted.filter((m) => m.op === 'read')
    expect(reads.find((m) => m.sym === 'AAA')?.urgent).toBe(true)
    expect(reads.find((m) => m.sym === 'BBB')?.urgent).toBeUndefined()
  })
})
