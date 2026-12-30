// ⭐⭐ (2026-12-24, lever L1) A CURRENT DEVICE D COPY IS NOT OVERWRITTEN BY A SAVED ONE (persist `_deviceDailyCurrent`).
// Measured on the desktop app (electron, grid D press, the app's own marks, 2026-12-24 18:10Z): the device copy painted at 9 ms,
// 9 ms later the saved copy (mem, then IndexedDB; written that morning) took the key and its save time, the chart's daily rule
// refused it ('provisional-close'), and the cell showed only the server's answer at ~110 ms. Through the real hook over a real
// store: a first chart reads the key (the saved copy is promoted to mem, as the IndexedDB door does), then the chart that is
// timed mounts on it (a grid cell's switch onto a name the typed warm or an earlier visit already read).
//   K1 the evening (19:31 ET), a copy saved before the close: the device copy, once; never a blank after it
//   K2 the evening, a copy saved after the close: the device copy, once (no second pass by the saved copy)
//   K3 in the session (11:00 ET), a copy saved that morning: the device copy, once
//   K4 a saved copy reaching OLDER rows than the device copy still lands (its depth)
//   K5 a device copy no longer fresh keeps nothing: the saved copy lands as before
//   K6 an hourly key is not this rule's: the saved copy lands as before
//   K8 (review F1) the device copy is the seed through YESTERDAY, the saved copy holds today's row: the saved copy lands
//   K9 (review F2) after the device kill switch: the saved copy lands
//   K10 (review F3) a saved copy on another price basis in its OLDEST rows only: it lands
//   K11 (review F4) a saved copy whose older row carries another VOLUME (the server's correction): it lands
//   K12 a device copy with a HOLE (a session missing) against a saved copy that holds it: the saved copy lands
//   K7 a key whose device copy a saved copy already JOINED (named 'idb', the device rows kept): not this rule's either
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { createBarStore } from '../../data/barStore/index'
import { keyOf, ACTION } from '../../data/barStore/types'
import { fakeCandle, fakePrices } from '../../data/barStore/testing/fakeFeeds'
import * as speed from '../../lib/chartSpeed'
const S = vi.hoisted(() => ({ store: null }))
// (the device diagnostics trail on: `replaced:<source>` names a saved copy that took the key from the device copy)
vi.hoisted(() => { vi.stubGlobal('localStorage', { getItem: (k) => (k === 'uct.deviceWM' ? '0' : k === 'uct.deviceStore.diag' ? '1' : null), setItem() {}, removeItem() {} }) })
vi.mock('../../data/barStore/index', async (orig) => {
  const m = await orig()
  return { ...m, getBarStore: () => S.store }
})
const { useBarSnapshotBars } = await import('./useBarSnapshotBars')

const SYM = 'DKEEP'
const DAY = 86400
const N = 700
const EVENING = Date.UTC(2026, 11, 23, 0, 31)                  // Tue 2026-12-22 19:31 ET (the CLEAN1222 desktop stage)
const SESSION = Date.UTC(2026, 11, 22, 16, 0)                  // Tue 2026-12-22 11:00 ET
const LAST = Date.UTC(2026, 11, 22) / 1000                     // today's row
const weekdays = (n, last) => { const out = []; for (let t = last; out.length < n; t -= DAY) { const wd = new Date(t * 1000).getUTCDay(); if (wd && wd !== 6) out.unshift(t) } return out }
const rowsOf = (n) => weekdays(n, LAST).map((t) => ({ t, o: 50, h: 60, l: 40, c: 50, v: 100 }))
/** 60m rows: the regular-session hours of the 20 sessions before 2026-12-22, then that day's 09:30 and 10:30 */
const hours = () => { const out = []; for (const d of weekdays(21, LAST)) for (let h = 0; h < 7; h++) { const t = d + 14 * 3600 + 30 * 60 + h * 3600; if (t <= LAST + 15.5 * 3600) out.push({ t, o: 50, h: 60, l: 40, c: 50, v: 100 }) } return out }
const wait = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

/** `savedAt`: the saved copy's write time; `savedRows`: its rows (default the device copy's); the device copy lands after
 *  `devMs`, the IndexedDB copy after `idbMs`; `through`: the device copy's stamp (default: now). The server never answers. */
function world({ savedAt, savedRows = null, tf = 'D', devMs = 2, idbMs = 8, through = null, idb = true, devRows: dr = null, formingT = undefined }) {
  const request = vi.fn(() => new Promise(() => {}))
  const devRows = dr || (tf === '60' ? hours() : rowsOf(N))
  const stamp = () => through ?? Math.floor(Date.now() / 1000)
  const hit = () => ({ n: devRows.length, rows: devRows, through: stamp(), savedAt: stamp() * 1000, lastT: devRows[devRows.length - 1].t,
    formingT: formingT !== undefined ? formingT : tf === '60' ? devRows[devRows.length - 1].t : LAST })
  const dev = { packsHere: () => true, peek: vi.fn(() => null), read: vi.fn((s, t) => new Promise((r) => setTimeout(() => r(String(t) === tf ? hit() : null), devMs))) }
  const rec = { bars: savedRows || devRows, savedAt }
  let memRec = null
  const store = createBarStore({
    request, device: dev, history: null, candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => false,
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
    io: {
      memPeekEntry: (s, t) => (String(t) === tf ? memRec : null),
      idbGet: (s, t) => new Promise((r) => setTimeout(() => r(String(t) === tf && idb ? rec : null), idbMs)),
      idbGetHistoryEntry: async () => null,
      // the IndexedDB door promotes the saved copy to mem (persist `_hydrateDevice`): the next chart's hydrate reads it there
      memPutMonotonic: (s, t, bars, o) => { if (String(t) === tf) memRec = { bars, savedAt: o?.savedAt ?? null, meta: o?.meta ?? null } },
      idbPutMonotonic: async () => {}, idbPutHistory: async () => {},
    },
  })
  S.store = store
  return { store, dev, request, key: keyOf({ sym: SYM, tf }), devRows, setMem: (r) => { memRec = r } }
}
const ref = (v = null) => ({ current: v })
const params = (tf) => ({
  sym: SYM, resolvedTf: tf, _barsTf: tf, _econId: null, showExtended: false, isIntraday: tf === '60', breadthSeries: false, replayCutoff: null,
  compareSymbol: null, backgroundWarm: false, deepWarm: false, barsOverride: null, barsOverridePending: false, _liveSane: () => true, _gridQ: '',
  instFetcher: vi.fn(), _pinnedFull: false, _overlayActive: false, barCount: 126, axisWidthRatchetRef: ref(0), barsMutateRef: ref(),
  _timingIdRef: ref(), activeTfRef: ref(tf), _onScreenSrcRef: ref(), _shownTfRef: ref(null), tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false),
  _developingBarISO: () => null, _effLivePrice: () => null, _intradayDeepBackfillEnabled: () => false, _intradaySmoothSwitchEnabled: () => false,
  _storeDevRef: ref(), _storeDevPaintRef: ref(() => {}),
})
/** One chart on the key: what it was handed, render by render, as the source of the rows the store held then (null: nothing). */
function chart(w, tf) {
  const seen = [], held = []
  const h = renderHook((q) => { const r = useBarSnapshotBars(q); held.push(w.store.peek(w.key)?.source ?? null); seen.push(r.bars?.length ? (w.store.peek(w.key)?.source || '?') : null); return r }, { initialProps: params(tf) })
  /** the distinct sets handed, in order, from the first paint on (a blank after a paint is kept) */
  const paints = () => { const out = []; for (const k of seen) { if (out.at(-1) !== k && (k != null || out.length)) out.push(k) } return out }
  return { h, seen, held, paints }
}
/** did a saved copy take the key from the device copy (the persist trail, oldest first)? */
const replaced = (w) => (w.store.persist.deviceTrailOf?.(w.key) || []).some((x) => String(x.why).startsWith('replaced:'))
/** a first chart reads the key and leaves (the saved copy is promoted to mem), then the timed chart mounts */
async function timed(w, tf = 'D') {
  const first = chart(w, tf)
  await wait(100)
  first.h.unmount()
  const c = chart(w, tf)
  await wait(150)
  return c
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { try { S.store?.dispose?.() } catch { /* */ } S.store = null; speed.__resetChartSpeedForTests(); vi.useRealTimers() })

describe('a current device D copy and a saved copy', () => {
  it('K1 evening, saved before the close: the device copy once, never a blank after it', async () => {
    vi.setSystemTime(EVENING)
    const w = world({ savedAt: Date.UTC(2026, 11, 22, 19, 0) })   // 14:00 ET
    const c = await timed(w)
    expect(w.dev.read, 'NON-VACUITY: the device was asked').toHaveBeenCalled()
    expect(c.paints(), 'one paint, the device copy').toEqual(['device'])
    expect(replaced(w), 'no saved copy took the key').toBe(false)
    expect((w.store.persist.deviceTrailOf(w.key) || []).some((x) => String(x.why).startsWith('kept:')), 'the trail names the keep').toBe(true)
    expect(w.store.persist.savedAtOf(w.key), 'the key keeps the device copy\'s own stamp').toBe(Math.floor(EVENING / 1000) * 1000)
    c.h.unmount()
  })
  it('K2 evening, saved after the close: the device copy once (no second pass by the saved copy)', async () => {
    vi.setSystemTime(EVENING)
    const w = world({ savedAt: Date.UTC(2026, 11, 22, 22, 0) })   // 17:00 ET
    const c = await timed(w)
    expect(c.paints()).toEqual(['device'])
    c.h.unmount()
  })
  it('K3 in the session, saved that morning: the device copy once', async () => {
    vi.setSystemTime(SESSION)
    const w = world({ savedAt: Date.UTC(2026, 11, 22, 14, 40) })  // 09:40 ET
    const c = await timed(w)
    expect(c.paints()).toEqual(['device'])
    c.h.unmount()
  })
  it('K4 a saved copy reaching older rows than the device copy still lands', async () => {
    vi.setSystemTime(EVENING)
    const w = world({ savedAt: Date.UTC(2026, 11, 22, 22, 0), savedRows: rowsOf(N + 60) })
    const c = await timed(w)
    expect(replaced(w), 'the deeper saved copy took the key, as before').toBe(true)
    c.h.unmount()
  })
  it('K5 a device copy no longer fresh keeps nothing: the saved copy lands as before', async () => {
    vi.setSystemTime(SESSION)
    // the device copy joined fresh; the timed chart mounts 4 minutes later with no newer frame (the session's 90 s bound)
    const w = world({ savedAt: Date.UTC(2026, 11, 22, 15, 50), through: Math.floor(SESSION / 1000) })
    const first = chart(w, 'D')
    await wait(100)
    first.h.unmount()
    expect(w.store.peek(w.key)?.source, 'NON-VACUITY: the device copy held the key').toBe('device')
    await wait(240_000)
    const c = chart(w, 'D')
    await wait(150)
    expect(replaced(w), 'the saved copy took the key, as before').toBe(true)
    c.h.unmount()
  })
  it('K6 an hourly key is not this rule\'s: the saved copy lands as before', async () => {
    vi.setSystemTime(SESSION)
    const w = world({ tf: '60', savedAt: Date.UTC(2026, 11, 22, 15, 50) })
    const c = await timed(w, '60')
    expect(w.dev.read, 'NON-VACUITY: the device was asked').toHaveBeenCalled()
    expect(replaced(w), 'the intraday rules decide it, as before').toBe(true)
    c.h.unmount()
  })
  it('K7 a key a saved copy already joined (source no longer the device): the saved copy lands as before', async () => {
    vi.setSystemTime(EVENING)
    const w = world({ savedAt: null, idb: false })
    const first = chart(w, 'D')
    await wait(100)
    first.h.unmount()
    // a saved copy of the device's OLDER rows joins it: the entry keeps the device's rows (`deviceRows`) under the name 'idb'
    act(() => { w.store.registry.dispatch(w.key, { type: ACTION.IDB_HIT, key: w.key, payload: { bars: w.devRows.slice(0, 80) } }) })
    expect(w.store.peek(w.key)?.source, 'NON-VACUITY: the joined entry is named for the saved copy').toBe('idb')
    expect(w.store.peek(w.key)?.deviceRows, 'NON-VACUITY: ...and still holds the device rows').toBe(true)
    w.setMem({ bars: w.devRows, savedAt: Date.UTC(2026, 11, 22, 19, 0), meta: null })   // 14:00 ET, before the close
    const c = chart(w, 'D')
    await wait(150)
    expect(c.held, 'the mem copy took the key, as before (only a key the DEVICE holds is kept)').toContain('mem')
    c.h.unmount()
  })
  /** did the saved copy take the key at any render of the timed chart (or replace the device copy on the trail)? */
  const landed = (w, c) => replaced(w) || c.held.includes('mem') || c.held.includes('idb')
  it('K8 the device copy is the seed through yesterday, the saved copy holds today\'s row: the saved copy lands', async () => {
    vi.setSystemTime(EVENING)
    const w = world({ savedAt: Date.UTC(2026, 11, 22, 22, 0), devRows: rowsOf(N + 1).slice(0, -1), formingT: null, savedRows: rowsOf(N).slice(1) })
    const c = await timed(w)
    expect(w.dev.read, 'NON-VACUITY: the device was asked').toHaveBeenCalled()
    expect(landed(w, c), 'the saved copy brings today\'s row the device lacks').toBe(true)
    c.h.unmount()
  })
  it('K9 after the device kill switch: the saved copy lands', async () => {
    vi.setSystemTime(EVENING)
    const w = world({ savedAt: Date.UTC(2026, 11, 22, 19, 0), idb: false })
    const first = chart(w, 'D')
    await wait(100)
    first.h.unmount()
    expect(w.store.peek(w.key)?.source, 'NON-VACUITY: the device copy held the key').toBe('device')
    act(() => { speed.noteDeviceStoreStopped() })
    w.setMem({ bars: w.devRows, savedAt: Date.UTC(2026, 11, 22, 19, 0), meta: null })
    const c = chart(w, 'D')
    await wait(150)
    expect(landed(w, c), 'a kill: the saved copy is preferred over the device rows').toBe(true)
    c.h.unmount()
  })
  it('K10 a saved copy on another price basis in its oldest rows only: it lands', async () => {
    vi.setSystemTime(EVENING)
    const rows = rowsOf(N).map((r, i) => (i < 10 ? { ...r, o: r.o / 2, h: r.h / 2, l: r.l / 2, c: r.c / 2, v: r.v * 2 } : r))
    const w = world({ savedAt: Date.UTC(2026, 11, 22, 22, 0), savedRows: rows })
    const c = await timed(w)
    expect(landed(w, c), 'the old rows differ: not this rule\'s').toBe(true)
    c.h.unmount()
  })
  it('K11 a saved copy whose older row carries another volume (the server corrected it): it lands', async () => {
    vi.setSystemTime(EVENING)
    const rows = rowsOf(N).map((r, i) => (i === N - 16 ? { ...r, v: r.v + 55 } : r))
    const w = world({ savedAt: Date.UTC(2026, 11, 22, 22, 0), savedRows: rows })
    const c = await timed(w)
    expect(landed(w, c), 'the device row is behind the server\'s volume: never drawn and then redrawn').toBe(true)
    c.h.unmount()
  })
  it('K12 a device copy missing a session the saved copy holds: the saved copy lands', async () => {
    vi.setSystemTime(EVENING)
    const full = rowsOf(N)
    const w = world({ savedAt: Date.UTC(2026, 11, 22, 22, 0), devRows: full.filter((_, i) => i !== N - 30), savedRows: full })
    const c = await timed(w)
    expect(landed(w, c), 'the saved copy holds a row the device lacks').toBe(true)
    c.h.unmount()
  })
})
