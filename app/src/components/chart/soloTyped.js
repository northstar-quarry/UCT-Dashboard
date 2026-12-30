// app/src/components/chart/soloTyped.js: THE TERMINAL'S TYPED SECURITY, PREPARED AS /charts PREPARES ITS TYPED TICKER.
//
// ⭐ (2026-12-13, the sweep: 24 typed Terminal switches, p50 63 ms, none faster than 54; the bars were on the device every
// time, the cost was the chart's own draw of the new security, 45-55 ms, in Enter's task) A /charts chart's search names the
// settled typed ticker as the NEXT symbol of the one its chart shows (neighborFrames.publishTypedNext, ChartPane
// handleTypedIntent): the double buffer's hidden layer draws it while the member still types, and Enter FLIPS to it. The
// Terminal's price charts (pages/terminal/panels/ChartPanel) hold the same double buffer (useDoubleBuffer, consumed as is);
// this is the same naming for the security on the command line (CommandLine -> soloPrime.typedSoloCharts):
//   * once the text holds (TYPED_LOCAL_SETTLE_MS, the /charts device lane's own gate), ONE typed warm for every Terminal
//     chart (prefetch.warmTypedSymbol keeps one typed warm per page: the first chart's timeframe, the others as `alsoTfs`,
//     as a linked group's), and each D/W/M chart's own prepare (prefetch.prepareTypedDaily, one per timeframe);
//   * each chart names the security for the symbol it shows once ITS rows cover its view (paintLog viewNeed), on the rules
//     ChartPane names it by: at once when what the store holds already paints (intraday), else when the warm answered and
//     covers, a D/W/M chart once the deep history joined (or nothing more is coming), an intraday one once the lake joined.
// What it never does: name a security for a chart that moved meanwhile, or for a text that is no longer the newest; decide a
// flip (the double buffer's own proofs, flipDecision, decide whether the hidden layer may be shown).
import { registerSoloTypedLane } from './soloPrime'
import { TYPED_LOCAL_SETTLE_MS } from './typedLocal'
import { publishTypedNext, typedNextFor } from './neighborFrames'
import { viewNeed } from './paintLog'
import { BARSTORE } from './barStoreSwitch'
import { isPairShaped } from '../../lib/cryptoPairs'
import { warmTypedSymbol, prepareTypedDaily, heldRows, heldPaints, deepJoinedFor, deepPending, lakeJoined } from '../../data/barStore/prefetch'

const _up = (s) => String(s || '').trim().toUpperCase()
const _dateTf = (t) => t === 'D' || t === 'W' || t === 'M'
const _charts = new Set()   // entries: { now: () => ({ sym, tf, ext, member }) }
let _off = null
let _gen = 0
let _timer = 0

/** Register one chart's typed lane: `now()` reads what it shows now ({ sym, tf, ext, member }). Returns the unregister. */
export function registerTypedChart(entry) {
  _charts.add(entry)
  if (!_off) _off = registerSoloTypedLane(onTypedText)
  return () => {
    _charts.delete(entry)
    if (!_charts.size && _off) { _off(); _off = null; clearTimeout(_timer); _timer = 0; _gen++ }
  }
}

/** The command line names `sym` now (null: none). Each text supersedes the one before it. */
export function onTypedText(sym) {
  _gen++
  clearTimeout(_timer); _timer = 0
  const s = _up(sym)
  if (!s || !BARSTORE) return
  const gen = _gen
  _timer = setTimeout(() => { _timer = 0; if (gen === _gen) _run(s, _charts, () => gen === _gen) }, TYPED_LOCAL_SETTLE_MS)
}

/** One chart's own search names `sym` for that chart alone (a Multi Chart cell): `entry` as registerTypedChart's, `newest()` while this is
 *  still what is typed there. */
export function nameTypedOn(entry, sym, newest) {
  const s = _up(sym)
  if (s && BARSTORE) _run(s, [entry], newest)
}

function _now(e) {
  try { const n = e.now(); return n && n.sym && n.tf ? { ...n, tf: String(n.tf) } : null } catch { return null }
}

function _run(s, entries, newest) {
  const charts = []
  for (const e of entries) { const n = _now(e); if (n && _up(n.sym) !== s) charts.push({ e, ...n, ext: isPairShaped(s) ? true : n.ext }) }   // (a coin: every hour)
  if (!charts.length) return
  const cover = (c) => { try { return viewNeed(c.member, c.tf) } catch { return 0 } }
  const lead = charts[0]
  const also = [...new Set(charts.map((c) => c.tf))].filter((t) => t !== lead.tf)
  let warm = null
  try { warm = warmTypedSymbol(s, lead.tf, { alsoTfs: also.length ? also : null, cover: cover(lead), showExtended: lead.ext }) } catch { warm = null }
  const prepared = new Set()
  for (const c of charts) {
    if (!_dateTf(c.tf) || prepared.has(c.tf)) continue
    prepared.add(c.tf)
    try { Promise.resolve(prepareTypedDaily(s, c.tf, { cover: cover(c) })).catch(() => {}) } catch { /* a warm only */ }
  }
  for (const c of charts) _nameWhenCovered(c, s, newest, warm)
}

function _nameWhenCovered(c, s, newest, warm) {
  const center = _up(c.sym)
  const tf = c.tf
  const ext = c.ext
  // the newest text, and the chart still on the symbol and timeframe it had when the text held
  const live = () => {
    if (!newest()) return false
    const n = _now(c.e)
    return !!n && _up(n.sym) === center && n.tf === tf
  }
  const covers = () => {
    try {
      const need = viewNeed(c.member, tf)
      return (heldRows(s, tf, { showExtended: ext, upTo: need }) || 0) >= need
    } catch { return false }
  }
  const name = () => { if (live()) publishTypedNext(center, s) }
  // (ChartPane's early name) an intraday copy the switch paints as it is, covering the view: named at once
  if (!_dateTf(tf)) {
    let early = false
    try { early = covers() && heldPaints(s, tf, { showExtended: ext }) === true } catch { early = false }
    if (early) name()
  }
  Promise.resolve(warm).then((r) => {
    if (!live()) return undefined
    if (r === 'held') return undefined
    if (r === 'unknown' || r === 'superseded') {
      if (r === 'unknown' && typedNextFor(center) === s) publishTypedNext(center, null)
      // (superseded: another chart's warm of the same text took the slot; this chart's rows are asked below)
      if (r === 'unknown') return undefined
    }
    if (r && r !== 'superseded' && covers()) { name(); return undefined }
    if (_dateTf(tf)) {
      return Promise.resolve(deepJoinedFor(s, tf, { showExtended: ext })).then(() => {
        if (!live()) return
        let more = true
        try { more = !!deepPending(s, tf, { showExtended: ext }) } catch { more = true }
        if (covers() || !more) name()
      })
    }
    return Promise.resolve(lakeJoined(s, tf)).then(name)
  }).catch(() => {})
}

/** Tests: forget every chart and pending text. */
export function __resetSoloTypedForTests() {
  _charts.clear()
  if (_off) { _off(); _off = null }
  clearTimeout(_timer); _timer = 0; _gen++
}
