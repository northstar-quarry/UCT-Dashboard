// @vitest-environment node
// A PUBLISHER HOLE PATCHED SYMBOL BY SYMBOL (2026-12-21; consumer.js header "...AND ITS PATCHES", deviceStore/live.js
// "A PUBLISHER HOLE IS LIFTED SYMBOL BY SYMBOL", api/services/minute_frame_publisher.py "...AND PUBLISHES IT AS IT PROVES
// IT"). 12-21 10:21 ET: a stream-ingest deploy left one minute never published, and every intraday copy of every symbol
// was refused until the whole repair landed ~20 minutes later. The publisher now publishes each proven batch as a patch.
//   Q1 end to end (feed, rollup, overlay): a patched symbol reads again, every regular-session timeframe EXACTLY what a
//      device that never had the hole holds (a symbol proven quiet in a minute included); one not patched yet still
//      refuses 'gap'; the next patch lifts it; D and the extended reads stay refused (no patch carries their minutes)
//   Q2 a patch that is not there (an edge without the route) is asked PATCH_MISSES_OFF times in all, then never today
//   Q3 a patch that is not the one named, or whose row is outside its minutes / symbols, is never applied
//   Q4 an INCOMPLETE gap is never patched (its frame's partial rows are on the device); tailOnly never reads a patch
//   Q6 the hole's minute had an EARLY file applied here before the hole: a patch row REPLACES its row exactly (the copy is
//      a whole device's); a symbol it gave a bar the patch says did not trade is NOT taken (it keeps the gap)
//   Q7 (review of #5720) TWO holes, a patch for one: the symbol still refuses until the other is proven too; then exact
//   Q8 an INCOMPLETE gap beside a patched one: the symbol still refuses (only the whole repair replaces partial rows)
//   Q9 a device gap WIDER than the patch's minutes: the symbol still refuses (a minute no patch proved)
//   Q10 a patch read resets the 404 count: PATCH_MISSES_OFF counts misses IN A ROW
//   Q5 while the head says `patching`, or for PATCH_EAGER_MS after the gap, it is read every PATCH_CHECK_MS, else every
//      repairCheckMs
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import { crc32, hhmmOfSeq, decodeFrame, FLAG_INCOMPLETE, KIND_ONTIME } from './codec'
import { createMinuteFrameConsumer, DEFAULT_BASE, PATCH_MISSES_OFF, PATCH_CHECK_MS, PATCH_EAGER_MS, REPAIR_CHECK_MS, parsePatch } from './consumer'
import { createMemorySink } from './memorySink'
import { createLiveFeed } from '../../data/deviceStore/liveFeed'
import { createLiveOverlay, prevSessionISO } from '../../data/deviceStore/live'
import { writeFrame } from './testing/frameWriter'

const DAY = '2026-11-18'
const PREV = prevSessionISO(DAY)
const raw = new Uint8Array(fs.readFileSync(new URL('../../../../tests/fixtures/minute_frames/day_regular.today.bin', import.meta.url)))
const u32 = (b, p) => (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16)) + b[p + 3] * 16777216
const putU32 = (b, p, v) => { b[p] = v & 255; b[p + 1] = (v >>> 8) & 255; b[p + 2] = (v >>> 16) & 255; b[p + 3] = (v >>> 24) & 255 }
const FRAMES = (() => {
  const out = []
  let pos = 16
  while (pos < raw.length - 12) { const len = u32(raw, pos); out.push(raw.slice(pos + 4, pos + 4 + len)); pos += 4 + len }
  return out
})()
function rewrite(frame, { prevSeq, incomplete } = {}) {
  const f = frame.slice()
  if (prevSeq != null) putU32(f, 16, prevSeq)
  if (incomplete) f[5] |= FLAG_INCOMPLETE
  putU32(f, f.length - 4, crc32(f, 0, f.length - 4))
  return f
}
function todayOf(frames) {
  const body = frames.reduce((n, f) => n + 4 + f.length, 0)
  const out = new Uint8Array(16 + body + 12)
  out.set(raw.subarray(0, 16))
  let pos = 16
  for (const f of frames) { putU32(out, pos, f.length); out.set(f, pos + 4); pos += 4 + f.length }
  putU32(out, pos, frames.length)
  putU32(out, pos + 4, decodeFrame(frames[frames.length - 1]).seq)
  putU32(out, pos + 8, crc32(out, 0, pos + 8))
  return out
}
const at = (hh, mm, ss = 0) => Date.UTC(2026, 10, 18, hh + 5, mm, ss)
/** The publisher's hole: 595-596 (13:55-13:56 ET) never published, 597 links past them. */
const HOLED = (() => { const f = FRAMES.slice(); f[597] = rewrite(FRAMES[597], { prevSeq: 594 }); return f })()
const M595 = decodeFrame(FRAMES[595]).minute
const M596 = M595 + 1
/** The vendor's rows of `sym` in the hole, as the publisher's patch carries them: [minute, o, h, l, c, v]. */
function holeRows(sym) {
  const out = {}
  for (const s of [595, 596]) {
    const f = decodeFrame(FRAMES[s])
    for (const b of f.blocks) {
      if (b.kind !== KIND_ONTIME) continue
      for (let r = b.start; r < b.end; r++) if (f.symbols[f.sym[r]] === sym) out[String(b.minute)] = [f.o[r], f.h[r], f.l[r], f.c[r], f.v[r]]
    }
  }
  return out
}
const JOB = 1_796_830_000_000
/** `holeRows` for any seqs: { minute: { sym: row } } of `syms`. */
function rowsAt(syms, seqs) {
  const rows = {}
  for (const s of seqs) {
    const f = decodeFrame(FRAMES[s])
    for (const b of f.blocks) {
      if (b.kind !== KIND_ONTIME || b.minute !== f.minute) continue
      for (let r = b.start; r < b.end; r++) { const sym = f.symbols[f.sym[r]]; if (syms.includes(sym)) (rows[String(b.minute)] ??= {})[sym] = [f.o[r], f.h[r], f.l[r], f.c[r], f.v[r]] }
    }
  }
  return rows
}
const minuteOfSeq = (s) => decodeFrame(FRAMES[s]).minute
function patchOf(k, symbols, extra = {}) {
  const rows = {}
  for (const sym of symbols) for (const [m, r] of Object.entries(holeRows(sym))) (rows[m] ??= {})[sym] = r
  return { v: 1, day: 20261118, id: JOB, k, minutes: [[M595, M596]], symbols, rows, ...extra }
}

function edge(st) {
  const asked = []
  const fetchImpl = async (url) => {
    asked.push(url)
    const file = url.slice(DEFAULT_BASE.length + 1).split('/')[1]
    const no = () => new Response('{}', { status: 404 })
    if (file === 'head.json') return st.head ? new Response(JSON.stringify(st.head)) : no()
    if (file === 'today.bin') return st.today ? new Response(todayOf(st.today)) : no()
    if (file.endsWith('.early.bin')) return st.early?.[file] ? new Response(st.early[file]) : no()
    if (file.startsWith('patch-')) { const p = st.patches?.[file]; return p ? new Response(JSON.stringify(p)) : no() }
    const seq = FRAMES.findIndex((_, s) => `${hhmmOfSeq(s)}.bin` === file)
    return st.files[seq] ? new Response(st.files[seq]) : no()
  }
  return { fetchImpl, asked }
}
const filesOf = (frames, through, missing = []) =>
  Object.fromEntries(frames.slice(0, through + 1).map((f, s) => [s, f]).filter(([s]) => !missing.includes(Number(s))))
const flush = () => new Promise((r) => setTimeout(r, 0))
/** today.bin as the publisher holds it after the hole: every frame through `through` but 595-596. */
const todayHoled = (through) => [...FRAMES.slice(0, 595), ...HOLED.slice(597, through + 1)]

function rig(st, consumerOpts = {}) {
  const clock = { ms: at(14, 0, 8) }
  const timers = []
  const e = edge(st)
  const overlay = createLiveOverlay()
  const feed = createLiveFeed({
    overlay, now: () => clock.ms,
    consumerOpts: { fetchImpl: e.fetchImpl, setTimer: (fn) => { timers.push(fn); return timers.length },
      clearTimer: () => {}, random: () => 0, repairCheckMs: 0, ...consumerOpts },
  })
  const round = async () => { for (const fn of timers.splice(0)) { await fn(); await flush() } }
  return { clock, overlay, feed, round, e }
}
const TFS = ['1', '5', '15', '30', '60']
const cols = (c) => (c ? Array.from(c.t, (t, i) => [t, c.o[i], c.h[i], c.l[i], c.c[i], c.v[i]]) : null)
const view = (o, sym) => Object.fromEntries(TFS.map((tf) => { const r = o.read(sym, tf, PREV); return [tf, r && { through: r.through, forming: r.forming ?? null, cols: cols(r.cols) }] }))

async function reference(through = 599) {
  const ref = rig({ head: { day: 20261118, seq: through, today_seq: through }, today: FRAMES.slice(0, through + 1), files: {} })
  ref.clock.ms = at(4 + Math.floor((through + 1) / 60), (through + 1) % 60, 8)
  ref.feed.visible(true)
  await ref.feed.start()
  await ref.round()
  return ref
}

describe('a publisher hole patched symbol by symbol', () => {
  it('Q1 a patched symbol reads again, exactly a whole device\'s copy; the rest wait for theirs', async () => {
    expect(holeRows('DENSE')[String(M595)]).toBeTruthy()
    expect(holeRows('THIN')[String(M595)]).toBeUndefined()          // THIN: proven QUIET at 13:55, traded at 13:56
    expect(holeRows('THIN')[String(M596)]).toBeTruthy()
    expect(holeRows('RTHONLY')[String(M595)]).toBeTruthy()
    const st = {
      head: { day: 20261118, seq: 599, today_seq: 594, unproven: [[595, 596]], repaired_at_ms: null,
        patches: [{ id: JOB, n: 1, minutes: [[M595, M596]] }], patching: true },
      today: FRAMES.slice(0, 595), files: filesOf(HOLED, 599, [595, 596]),
      patches: { [`patch-${JOB}-0.json`]: patchOf(0, ['DENSE', 'THIN']) },
    }
    const r = rig(st)
    r.feed.visible(true)
    await r.feed.start()
    await r.round()
    const ref = await reference()
    expect(r.feed.status().consumer.gaps.map((g) => g.reason)).toEqual(['not-published'])
    expect(r.feed.status().consumer.patches).toMatchObject({ fetched: 1, applied: 1, symbols: 2, off: false, patching: true })
    for (const sym of ['DENSE', 'THIN']) {
      const got = view(r.overlay, sym)
      expect(got).toEqual(view(ref.overlay, sym))
      expect(got['5'].cols.length).toBeGreaterThan(0)
    }
    expect(r.overlay.why('RTHONLY', '5', PREV)).toBe('gap')           // not proven yet: as before
    // D's minute rollup and the extended reads: no patch carries the day's volume or an extended minute
    expect(r.overlay.why('DENSE', 'D', PREV)).toBe('gap')
    expect(r.overlay.state()).toMatchObject({ gapRth: true, provenSymbols: 2 })

    // the next batch: RTHONLY (the device reads the head again, takes patch 1 only)
    st.head = { ...st.head, seq: 600, patches: [{ id: JOB, n: 2, minutes: [[M595, M596]] }] }
    st.patches[`patch-${JOB}-1.json`] = patchOf(1, ['RTHONLY'])
    st.files[600] = FRAMES[600]
    r.clock.ms = at(14, 1, 8)
    r.feed.visible(true)
    const before = r.e.asked.filter((u) => u.includes('/patch-')).length
    await r.round()
    expect(r.e.asked.filter((u) => u.includes('/patch-')).length - before).toBe(1)
    const ref2 = rig({ head: { day: 20261118, seq: 600, today_seq: 600 }, today: FRAMES.slice(0, 601), files: {} })
    ref2.clock.ms = at(14, 1, 8)
    ref2.feed.visible(true)
    await ref2.feed.start()
    await ref2.round()
    for (const sym of ['DENSE', 'THIN', 'RTHONLY']) expect(view(r.overlay, sym)).toEqual(view(ref2.overlay, sym))
    expect(r.feed.status().resyncs.reasons).toEqual([])               // no re-sync: the whole repair is not declared
  })

  it('Q1b a patch that lands long after the hole (the buckets around it no longer held by the rollup): rebuilt exactly', async () => {
    const st = {
      head: { day: 20261118, seq: 619, today_seq: 610, patches: [{ id: JOB, n: 1, minutes: [[M595, M596]] }], patching: true },
      today: todayHoled(610), files: filesOf(HOLED, 619, [595, 596]),
      patches: { [`patch-${JOB}-0.json`]: patchOf(0, ['DENSE', 'THIN']) },
    }
    const r = rig(st)
    r.clock.ms = at(14, 20, 8)
    r.feed.visible(true)
    await r.feed.start()
    await r.round()
    expect(r.feed.status().consumer.gaps.map((g) => g.reason)).toEqual(['not-published'])
    expect(r.feed.status().consumer.patches.symbols).toBe(2)
    const ref = await reference(619)
    for (const sym of ['DENSE', 'THIN']) expect(view(r.overlay, sym)).toEqual(view(ref.overlay, sym))
    expect(r.overlay.why('RTHONLY', '15', PREV)).toBe('gap')
  })

  it('Q2 a patch that is not there is asked PATCH_MISSES_OFF times in all, then never again today', async () => {
    const st = {
      head: { day: 20261118, seq: 599, today_seq: 594, patches: [{ id: JOB, n: 3, minutes: [[M595, M596]] }], patching: true },
      today: FRAMES.slice(0, 595), files: filesOf(HOLED, 599, [595, 596]), patches: {},
    }
    const r = rig(st)
    r.feed.visible(true)
    await r.feed.start()
    await r.round()
    for (let i = 1; i <= 6; i++) { st.files[599 + i] = FRAMES[599 + i]; r.clock.ms = at(14, i, 8); r.feed.visible(true); await r.round() }
    expect(r.e.asked.filter((u) => u.includes('/patch-')).length).toBe(PATCH_MISSES_OFF)
    expect(r.feed.status().consumer.patches.off).toBe(true)
    expect(r.overlay.why('DENSE', '5', PREV)).toBe('gap')
  })

  it('Q3 a patch that is not the one named, or with a row outside its minutes or symbols, is never applied', async () => {
    const good = patchOf(0, ['DENSE'])
    const enc = (o) => new TextEncoder().encode(JSON.stringify(o))
    expect(parsePatch(enc(good), JOB, 0).bySym.get('DENSE').length).toBe(2)
    for (const bad of [{ ...good, id: JOB + 1 }, { ...good, k: 1 }, { ...good, v: 2 },
      { ...good, rows: { ...good.rows, [String(M596 + 1)]: { DENSE: [1, 1, 1, 1, 1] } } },
      { ...good, rows: { [String(M595)]: { RTHONLY: [1, 1, 1, 1, 1] } } },
      { ...good, rows: { [String(M595)]: { DENSE: [1, 1, 1, 1] } } }, { ...good, minutes: [[M596, M595]] }]) {
      expect(() => parsePatch(enc(bad), JOB, 0)).toThrow()
    }
    const st = {
      head: { day: 20261118, seq: 599, today_seq: 594, patches: [{ id: JOB, n: 1, minutes: [[M595, M596]] }] },
      today: FRAMES.slice(0, 595), files: filesOf(HOLED, 599, [595, 596]),
      patches: { [`patch-${JOB}-0.json`]: { ...good, rows: { [String(M595)]: { RTHONLY: [1, 1, 1, 1, 1] } } } },
    }
    const r = rig(st)
    r.feed.visible(true)
    await r.feed.start()
    await r.round()
    expect(r.overlay.why('DENSE', '5', PREV)).toBe('gap')
    expect(r.overlay.why('RTHONLY', '5', PREV)).toBe('gap')
    expect(r.feed.status().consumer.patches.applied).toBe(0)
  })

  it('Q4 an incomplete gap is never patched; tailOnly never reads a patch', async () => {
    const frames = FRAMES.slice()
    frames[595] = rewrite(FRAMES[595], { incomplete: true })
    const st = {
      head: { day: 20261118, seq: 599, today_seq: 594, patches: [{ id: JOB, n: 1, minutes: [[M595, M595]] }], patching: true },
      today: FRAMES.slice(0, 595), files: filesOf(frames, 599),
      patches: { [`patch-${JOB}-0.json`]: patchOf(0, ['DENSE']) },
    }
    const r = rig(st)
    r.feed.visible(true)
    await r.feed.start()
    await r.round()
    expect(r.feed.status().consumer.gaps.map((g) => g.reason)).toEqual(['incomplete'])
    expect(r.e.asked.some((u) => u.includes('/patch-'))).toBe(false)
    expect(r.overlay.why('DENSE', '5', PREV)).toBe('gap')

    const sink = createMemorySink()
    const e = edge({ ...st, files: filesOf(HOLED, 600, [595, 596]), patches: { [`patch-${JOB}-0.json`]: patchOf(0, ['DENSE']) } })
    const clock = { ms: at(13, 59, 8) }
    const c = createMinuteFrameConsumer({ sink, fetchImpl: e.fetchImpl, now: () => clock.ms, isVisible: () => true,
      setTimer: () => 0, clearTimer: () => {}, random: () => 0, tailOnly: true, repairCheckMs: 0 })
    for (let s = 0; s <= 594; s++) c.applyFrame(decodeFrame(FRAMES[s]))
    c.applyFrame(decodeFrame(HOLED[597]))
    await c._step()
    expect(e.asked.some((u) => u.includes('/patch-') || u.endsWith('head.json'))).toBe(false)
  })

  it('Q5 the head is read every PATCH_CHECK_MS while it says `patching` or the gap is new, else every repairCheckMs', async () => {
    expect(PATCH_CHECK_MS).toBeLessThan(REPAIR_CHECK_MS)
    for (const [patching, gapAgo, reads] of [[true, PATCH_EAGER_MS + 1000, 1], [false, 0, 1], [false, PATCH_EAGER_MS + 1000, 0]]) {
      const st = { head: { day: 20261118, seq: 599, today_seq: 594, patches: [], patching }, files: filesOf(HOLED, 640, [595, 596]) }
      const e = edge(st)
      const clock = { ms: at(14, 0, 8) - gapAgo }
      const c = createMinuteFrameConsumer({ sink: createMemorySink(), fetchImpl: e.fetchImpl, now: () => clock.ms,
        isVisible: () => true, setTimer: () => 0, clearTimer: () => {}, random: () => 0 })
      for (let s = 0; s <= 594; s++) c.applyFrame(decodeFrame(FRAMES[s]))
      c.applyFrame(decodeFrame(HOLED[597]))                         // the hole, found `gapAgo` ago
      clock.ms = at(14, 0, 8)
      await c.syncNow()                                              // reads the head and catches up to 599
      const heads = () => e.asked.filter((u) => u.endsWith('head.json')).length
      const h0 = heads()
      clock.ms += PATCH_CHECK_MS + 1000
      await c._step()
      expect([patching, gapAgo, heads() - h0]).toEqual([patching, gapAgo, reads])
    }
  })

  it.each([[599, 'at once'], [619, 'twenty minutes later (the rollup no longer remembers the minute)']])('Q6 an early file of the hole minute, the patch landing through %i (%s): replaced exactly, and a bar the patch denies is not taken', async (through) => {
    const dense = holeRows('DENSE')[String(M595)]
    const rth = holeRows('RTHONLY')[String(M595)]
    // what arrived by 2.5 s: DENSE's bar of 13:55 not yet final (inside its range, less volume), RTHONLY's
    const earlyDense = { sym: 'DENSE', o: dense[0], h: (dense[0] + dense[1]) / 2, l: (dense[0] + dense[2]) / 2, c: dense[0], v: dense[4] - 1 }
    expect(earlyDense.h).toBeLessThanOrEqual(dense[1])
    const early = writeFrame({ minute: M595, prevSeq: 0xFFFFFFFF, incomplete: true,
      blocks: [{ rows: [earlyDense, { sym: 'RTHONLY', o: rth[0], h: rth[1], l: rth[2], c: rth[3], v: rth[4] }] }] })
    const head0 = { day: 20261118, seq: 594, today_seq: 594, grace_ms: 5000, early_ms: 2500 }
    const st = { head: head0, today: FRAMES.slice(0, 595), files: filesOf(HOLED, 594), early: { '1355.early.bin': early }, patches: {} }
    const r = rig(st)
    r.clock.ms = at(13, 55, 8)
    r.feed.visible(true)
    await r.feed.start()
    await r.round()
    r.clock.ms = at(13, 56, 3) + 300                                 // 13:55's early file is due (2.5 s + 0.7 s)
    r.feed.visible(true)
    await r.round()
    expect(r.feed.status().consumer.early.applied, 'NON-VACUITY: the early file was applied').toBe(1)
    // the publisher died: 13:55 and 13:56 never published; its repair proves DENSE (both minutes) and RTHONLY (13:56 only:
    // the vendor says it did not trade at 13:55, though the early file brought a bar)
    const rthPatch = patchOf(0, ['DENSE', 'RTHONLY'])
    delete rthPatch.rows[String(M595)].RTHONLY
    Object.assign(st, { head: { ...head0, seq: through, today_seq: through === 599 ? 594 : 610,
      patches: [{ id: JOB, n: 1, minutes: [[M595, M596]] }], patching: true },
    today: through === 599 ? FRAMES.slice(0, 595) : todayHoled(610), files: filesOf(HOLED, through, [595, 596]),
    patches: { [`patch-${JOB}-0.json`]: rthPatch } })
    r.clock.ms = at(4 + Math.floor((through + 1) / 60), (through + 1) % 60, 8)
    r.feed.visible(true)
    await r.round()
    expect(r.feed.status().consumer.gaps.map((g) => g.reason)).toEqual(['not-published'])
    expect(r.feed.status().consumer.patches.applied).toBe(1)
    expect(r.feed.status().resyncs.reasons, 'NON-VACUITY: the early rows were not dropped by a re-sync').toEqual([])
    const ref = await reference(through)
    expect(view(r.overlay, 'DENSE')).toEqual(view(ref.overlay, 'DENSE'))
    expect(r.overlay.why('RTHONLY', '5', PREV)).toBe('gap')
  })

  /** A device current through 13:54 at 13:55:08, then caught up at 14:00:08 through 599 on an edge holding `files`. */
  async function gapped(files, head) {
    const st = { head: { day: 20261118, seq: 594, today_seq: 594 }, today: FRAMES.slice(0, 595), files: filesOf(FRAMES, 594), patches: {} }
    const r = rig(st)
    r.clock.ms = at(13, 55, 8)
    r.feed.visible(true)
    await r.feed.start()
    await r.round()
    Object.assign(st, { head: { day: 20261118, seq: 599, today_seq: 594, ...head }, files })
    r.clock.ms = at(14, 0, 8)
    r.feed.visible(true)
    await r.round()
    return { r, st }
  }

  it('Q7 two holes, a patch for one: still refused; the second job\'s patch lifts it, exactly', async () => {
    const files = filesOf(FRAMES, 599, [595, 596, 598])
    files[597] = rewrite(FRAMES[597], { prevSeq: 594 })
    files[599] = rewrite(FRAMES[599], { prevSeq: 597 })
    const J2 = JOB + 300_000
    const { r, st } = await gapped(files, { patches: [{ id: JOB, n: 1, minutes: [[M595, M596]] }], patching: true })
    st.patches[`patch-${JOB}-0.json`] = { ...patchOf(0, ['DENSE']) }
    r.clock.ms += PATCH_CHECK_MS + 1000
    r.feed.visible(true)
    await r.round()
    expect(r.feed.status().consumer.gaps.map((g) => [g.fromSeq, g.toSeq, g.reason])).toEqual([[595, 596, 'not-published'], [598, 598, 'not-published']])
    expect(r.feed.status().consumer.patches.applied, 'NON-VACUITY: the first hole\'s patch was applied').toBe(1)
    for (const tf of TFS) expect(r.overlay.why('DENSE', tf, PREV), tf).toBe('gap')
    const m598 = minuteOfSeq(598)
    st.head = { ...st.head, patches: [{ id: JOB, n: 1, minutes: [[M595, M596]] }, { id: J2, n: 1, minutes: [[m598, m598]] }] }
    st.patches[`patch-${J2}-0.json`] = { v: 1, day: 20261118, id: J2, k: 0, minutes: [[m598, m598]], symbols: ['DENSE'], rows: rowsAt(['DENSE'], [598]) }
    r.clock.ms += PATCH_CHECK_MS + 1000
    r.feed.visible(true)
    await r.round()
    expect(r.feed.status().consumer.patches.applied).toBe(2)
    const ref = await reference()
    expect(view(r.overlay, 'DENSE')).toEqual(view(ref.overlay, 'DENSE'))
  })

  it('Q8 an incomplete gap beside a patched one: still refused', async () => {
    const files = filesOf(HOLED, 599, [595, 596])
    files[598] = rewrite(FRAMES[598], { incomplete: true })
    const { r, st } = await gapped(files, { patches: [{ id: JOB, n: 1, minutes: [[M595, M596]] }], patching: true })
    st.patches[`patch-${JOB}-0.json`] = patchOf(0, ['DENSE'])
    r.clock.ms += PATCH_CHECK_MS + 1000
    r.feed.visible(true)
    await r.round()
    expect(r.feed.status().consumer.gaps.map((g) => g.reason).sort()).toEqual(['incomplete', 'not-published'])
    expect(r.feed.status().consumer.patches.applied, 'NON-VACUITY').toBe(1)
    for (const tf of TFS) expect(r.overlay.why('DENSE', tf, PREV), tf).toBe('gap')
  })

  it('Q9 a device gap wider than the patch\'s minutes: still refused', async () => {
    const files = filesOf(FRAMES, 599, [595, 596, 597])
    files[598] = rewrite(FRAMES[598], { prevSeq: 594 })
    const { r, st } = await gapped(files, { patches: [{ id: JOB, n: 1, minutes: [[M595, M596]] }], patching: true })
    st.patches[`patch-${JOB}-0.json`] = patchOf(0, ['DENSE'])
    r.clock.ms += PATCH_CHECK_MS + 1000
    r.feed.visible(true)
    await r.round()
    expect(r.feed.status().consumer.gaps.map((g) => [g.fromSeq, g.toSeq])).toEqual([[595, 597]])
    expect(r.feed.status().consumer.patches.applied, 'NON-VACUITY').toBe(1)
    for (const tf of TFS) expect(r.overlay.why('DENSE', tf, PREV), tf).toBe('gap')
  })

  it('Q10 a patch read resets the 404 count: misses count IN A ROW', async () => {
    const st = {
      head: { day: 20261118, seq: 599, today_seq: 594, patches: [{ id: JOB, n: 1, minutes: [[M595, M596]] }], patching: true },
      today: FRAMES.slice(0, 595), files: filesOf(HOLED, 599, [595, 596]), patches: {},
    }
    const r = rig(st)
    r.feed.visible(true)
    await r.feed.start()
    await r.round()
    const tick = async () => { r.clock.ms += PATCH_CHECK_MS + 1000; r.feed.visible(true); await r.round() }
    const misses = () => r.feed.status().consumer.patches.misses
    for (let i = 0; i < 20 && misses() < PATCH_MISSES_OFF - 1; i++) await tick()   // one short of off
    expect(r.feed.status().consumer.patches).toMatchObject({ misses: PATCH_MISSES_OFF - 1, off: false })
    st.patches[`patch-${JOB}-0.json`] = patchOf(0, ['DENSE'])
    await tick()
    expect(r.feed.status().consumer.patches).toMatchObject({ fetched: 1, misses: 0, off: false })
    st.head = { ...st.head, patches: [{ id: JOB, n: 2, minutes: [[M595, M596]] }] }   // patch 1 listed, never there
    for (let i = 0; i < 20 && misses() < PATCH_MISSES_OFF - 1; i++) await tick()
    expect(r.feed.status().consumer.patches).toMatchObject({ misses: PATCH_MISSES_OFF - 1, off: false })
    st.patches[`patch-${JOB}-1.json`] = patchOf(1, ['THIN'])
    await tick()
    expect(r.feed.status().consumer.patches).toMatchObject({ fetched: 2, off: false })
  })
})
