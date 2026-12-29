// ⛔ (#3753 follow-up) sameNonBarFields CANNOT FORGET A FIELD. A flip that proved the shown chart's BARS current defers
// its catch-up only when every other field the chart renders from is equal too (useBarSnapshot `sameAsShown`). Each
// field the store's snapshot carries (the reducer's state: registry getBaseSnapshot) is either COMPARED there, the
// BARS (the double buffer's proof), or IGNORED here with the reason it cannot change what the shown chart draws.
//   F1 every field of the snapshots the reducer builds (its initial state, a device copy, a no-data answer, a full
//      answer) is classified; the lists do not overlap
//   F2 every `snap.<field>` useBarSnapshotBars reads is COMPARED, the bars, or IGNORED
//   F3 control: the classification fails on a field it does not know
//   F4 sameNonBarFields DOES what the list says: a copy differing only in one COMPARED field is not the same; a copy
//      differing only in its bars is (the list alone cannot catch a comparison deleted from sameNonBarFields)
// (2026-12-28) Two of the COMPARED fields, the answer stamps (verifiedThrough, completeThrough), are released at a proved
// show behind a switch, and only between two snapshots that both hold a server answer (restSeen):
// useBarSnapshot.answerStamps.test.js lists every reader of them. Every other field stays compared.
// ⚠️ F2 sees only `snap.<field>` reads. A whole-snapshot hand-off (useBarSnapshotBars: legacyBars(snap) :321,
// deviceRefusalOf(snap, ...) :379, heldRowsWhole(..., snap) :738, newestBarIsFormingOf(snap) :851,
// viewDevelopingOf(src, snap, ...) :953) reads fields F2 cannot see: those are covered only by F1 (every field the
// reducer builds is classified), so a field such a helper reads must be one the reducer's snapshots carry.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { initialState, reduce } from './reducer'
import { ACTION, keyOf } from './types'
import { SNAPSHOT_FIELDS_COMPARED, sameNonBarFields } from './useBarSnapshot'

const BARS = ['bars']   // proved by the double buffer (flipDecision, re-checked in the flip's commit)
/** fields that cannot change what a shown chart draws once its bars and the compared fields are equal */
const IGNORED = Object.freeze({
  key: 'the subscription itself (sameAsShown compares the key first)',
  sealedSpans: 'which rows are final: set by the answers that set completeThrough / verifiedThrough (compared, and released only between two snapshots that both hold a server answer). The chart reads it in ONE place, heldRowsWhole, inside the kept-copy hold of a press from another timeframe: never for a chart that drew its key (useBarSnapshot.answerStamps.test.js A7). What a sealed bucket changes on screen is the developing bar, compared',
  depth: 'bars.length',
  baseRev: 'a counter of bar / mark changes (the bars and the marks are compared)',
  devRev: 'a counter of developing-bar changes (the developing bar is compared)',
  source: 'which source last changed the base: a timing label, nothing drawn',
  seriesRev: 'the server revision behind the bars (the bars are compared)',
  historyRev: 'the server revision behind the bars (the bars are compared)',
  historyEpoch: 'history bookkeeping of the store',
  stagedRise: 'history bookkeeping of the store',
  adjBasis: 'the adjustment basis of the bars (the bars are compared)',
  restFrom: 'request bookkeeping of the network',
  serverFrom: 'request bookkeeping of the network',
  deltaFrom: 'request bookkeeping of the network',
  needsFull: 'request bookkeeping of the network',
  invalidatedFor: 'the reason of the last invalidate (its effect is in status and bars)',
  gen: 'generation counter of the network',
  pendingHistoryRev: 'request bookkeeping of the network',
  depthFloor: 'trim floor of the store',
  localHoleFrom: 'merge bookkeeping of the store (its effect is in status)',
  liveGapFrom: 'merge bookkeeping of the store (its effect is in status)',
  lakeOnly: 'merge bookkeeping of the store (its effect is in status)',
  keptFrom: 'merge bookkeeping of the store (its effect is in status: updating)',
  awaitingClosed: 'the switch hold of the store (its effect is in status)',
  deviceThrough: 'the device copy stamp (deviceRows is compared)',
  verifiedAt: 'when the answer that set verifiedThrough landed. The store reads it into its status (compared) and into prefetch.edgeSettled, which the chart hook calls while rendering: for a provisional or local-only copy (both need restSeen false, where the stamps are never released) or inside a timeframe / session press hold, never for a chart that drew an answered key (useBarSnapshot.answerStamps.test.js A7 counts the call sites)',
  wholeFrom: 'the switch proof of the store (prefetch holdsWholeSeries): it changes no drawn bar',
  seriesStart: 'where a reused ticker\'s series starts (reducer `reduce`): it changes a drawn bar only by changing the bars',
  extAnswered: 'the extended-hours band rule of the store (extBand.js): it changes a drawn bar only by changing the bars',
  extWhole: 'the extended-hours band rule of the store (extBand.js): it changes a drawn bar only by changing the bars',
  extCut: 'a diagnostics count of the extended-hours band cut (the switch record\'s hold reason)',
})

const K = keyOf({ sym: 'AAA', tf: 'D' })
const ROW = { t: '2026-10-01', o: 1, h: 2, l: 0.5, c: 1.5, v: 10 }
function snapshotsBuilt() {
  const s0 = initialState(K)
  const dev = reduce(s0, { type: ACTION.DEVICE_HIT, key: K, payload: { bars: [ROW], through: 1, day_ok: '2026-10-02' } })
  const noData = reduce(dev, { type: ACTION.REST_ERROR, key: K, gen: dev.gen, payload: { error: 'no_data', reason: 'timeframe_not_carried' } })
  const rest = reduce(s0, { type: ACTION.REST_FULL, key: K, gen: s0.gen, payload: { bars: [ROW], tail_status: 'ok', verified_through: 1, newest_bar_is_forming: true } })
  return { s0, dev, noData, rest }
}
const unclassified = (fields, ignored = IGNORED) => fields.filter((k) => !SNAPSHOT_FIELDS_COMPARED.includes(k) && !BARS.includes(k) && !(k in ignored))

describe('every snapshot field is compared or deliberately ignored', () => {
  it('F1 the snapshots the reducer builds: every field classified, no field in two lists', () => {
    const { s0, dev, noData, rest } = snapshotsBuilt()
    const fields = [...new Set([s0, dev, noData, rest].flatMap((s) => Object.keys(s)))]
    // NON-VACUITY: the fields only some snapshots carry are among them
    for (const k of ['deviceRows', 'deviceThrough', 'deviceDayOk', 'noDataReason', 'newestForming']) expect(fields).toContain(k)
    expect(noData.noDataReason).toBe('timeframe_not_carried')
    expect(rest.newestForming).toMatchObject({ forming: true })
    expect(unclassified(fields), 'classify each in useBarSnapshot NON_BAR_FIELDS or in IGNORED (with its reason)').toEqual([])
    for (const k of SNAPSHOT_FIELDS_COMPARED) expect(k in IGNORED, k).toBe(false)
    expect(SNAPSHOT_FIELDS_COMPARED.includes('bars')).toBe(false)
    // the initial state carries every field but the device / no-data ones: a field only a later action adds is a
    // field these four snapshots may miss (add a snapshot that builds it, then list it here)
    const ADDED_LATER = ['deviceRows', 'deviceThrough', 'deviceDayOk', 'noDataReason']
    for (const s of [dev, noData, rest]) expect(Object.keys(s).filter((k) => !(k in s0) && !ADDED_LATER.includes(k))).toEqual([])
    expect(ADDED_LATER.every((k) => fields.includes(k) && !(k in s0)), 'NON-VACUITY: each is added later').toBe(true)
  })

  it('F2 every snap.<field> useBarSnapshotBars reads is classified', () => {
    const src = readFileSync(path.resolve(process.cwd(), 'src/components/chart/useBarSnapshotBars.js'), 'utf8')
    const read = [...new Set([...src.matchAll(/\bsnap\??\.(\w+)/g)].map((m) => m[1]))]
    expect(read.length, 'NON-VACUITY: the reads were found').toBeGreaterThan(10)
    expect(unclassified(read)).toEqual([])
  })

  it('F3 control: a field nobody classified fails', () => {
    expect(unclassified(['bars', 'status', 'brandNewField'])).toEqual(['brandNewField'])
    const { s0 } = snapshotsBuilt()
    const less = { ...IGNORED }
    delete less.deviceThrough
    expect(unclassified(Object.keys({ ...s0, deviceThrough: 1 }), less)).toEqual(['deviceThrough'])
  })
})

describe('sameNonBarFields compares every field it lists', () => {
  const base = () => {
    const { rest } = snapshotsBuilt()
    return { ...rest, deviceRows: false, noDataReason: null, developing: { ...ROW, t: '2026-10-02', src: 'server' } }
  }
  /** a copy of `b` differing only in field k */
  const differIn = (b, k) => {
    if (k === 'developing') return { ...b, developing: { ...b.developing, c: b.developing.c + 1 } }
    if (k === 'newestForming') return { ...b, newestForming: { ...b.newestForming, forming: !b.newestForming.forming } }
    return { ...b, [k]: `differs:${k}` }
  }

  it.each(SNAPSHOT_FIELDS_COMPARED.map((k) => [k]))('F4 a copy differing only in %s is not the same', (k) => {
    const b = base()
    expect(b.newestForming, 'NON-VACUITY: the base has a forming flag').toMatchObject({ forming: true })
    expect(sameNonBarFields(b, { ...b }), 'control: an equal copy is the same').toBe(true)
    expect(sameNonBarFields(b, differIn(b, k))).toBe(false)
    expect(sameNonBarFields(differIn(b, k), b)).toBe(false)
  })

  it('F4 control: a copy differing only in its bars (or an equal developing bar, a new object) is the same', () => {
    const b = base()
    const more = { ...b, bars: [...b.bars, { ...ROW, t: '2026-10-02' }], developing: { ...b.developing } }
    expect(more.bars).not.toBe(b.bars)
    expect(sameNonBarFields(b, more)).toBe(true)
  })
})
