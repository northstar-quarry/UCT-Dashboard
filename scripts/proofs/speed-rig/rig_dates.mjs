import { HIDDEN_LAYER_JS } from './hidden_layer.mjs'
// The date step's arithmetic (rig.mjs --go-to-date), on its own so it has a rail: `node rig_dates.mjs --self-check`.
// Importing this file runs nothing; importing rig.mjs runs a pass (never import rig.mjs to test it).

/** M/D/YYYY -> the asked ET day as 'YYYY-MM-DD' and its UTC-midnight seconds (a day's bars sit inside [s, s + 1 day + 6 h)). */
export function dateCoverOf(mdy) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(mdy || '').trim())
  if (!m) return null
  const day = `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`
  return { day, s: Date.UTC(+m[3], +m[1] - 1, +m[2]) / 1000 }
}
/** A chart time ('YYYY-MM-DD', {year, month, day}, or epoch seconds) as the ET-ish day string, or null. */
export function dayOf(t) {
  if (t == null) return null
  if (typeof t === 'string') return /^\d{4}-\d{2}-\d{2}/.test(t) ? t.slice(0, 10) : null
  if (typeof t === 'object' && t.year) return `${t.year}-${String(t.month).padStart(2, '0')}-${String(t.day).padStart(2, '0')}`
  if (typeof t === 'number' && Number.isFinite(t)) return new Date((t - 5 * 3600) * 1000).toISOString().slice(0, 10)
  return null
}
/** Does a visible time range ({from, to}) reach the asked day? Intraday: the day's session overlaps the view. */
export function viewCovers(v, want) {
  if (!v || !want || v.from == null || v.to == null) return false
  if (typeof v.from === 'number') return v.from < want.s + 86400 + 6 * 3600 && v.to >= want.s
  const a = dayOf(v.from), b = dayOf(v.to)
  return !!(a && b && a <= want.day && want.day <= b)
}
/**
 * A symbol that LISTED after the asked date has no bar there; the chart frames its earliest bars. That counts only when
 * (1) the view MOVED from the one before Enter (the newest bar left it), unless the whole history already fitted;
 * (2) the view sits at the first bar (logical <= 0.5) and that bar is after the asked day;
 * (3) that first bar IS the symbol's earliest by the product's DEEP sources (`earliest`: {t, exhausted, source}, the
 *     minimum over them: D/W/M /api/bars-history, intraday the history lake's index), never the live /api/bars window
 *     a chart can be stuck on.
 * The whole-history-fitted exemption from (1) holds only when the deep source says the history is EXHAUSTED.
 * A chart that loaded SHORT history and never moved meets (2) alone at the present; (1) and (3) refuse it.
 */
export function viewBeforeListing(v, want, before, earliest) {
  if (!v || !want || !v.lr || v.from == null || !(v.lr.from <= 0.5)) return false
  const first = dayOf(v.from)
  if (!first || !(first > want.day)) return false
  const fitted = !!(before && before.lr && before.lr.from <= 0.5 && Number.isFinite(before.ni) && before.lr.to >= before.ni - 0.5)
  const moved = !!(before && before.lr && Number.isFinite(v.ni) && (v.lr.to < v.ni - 0.5) && (before.lr.to >= before.ni - 0.5))
  const e = earliest && typeof earliest === 'object' ? earliest : null
  if (!e || e.t == null) return false
  if (!(moved || (fitted && e.exhausted === true))) return false
  return dayOf(e.t) === first
}

/**
 * (2026-11-28, dated A/B 46197881658: every pass aborted on a name listed after 2006 whose deep earliest the rig could not
 * read) THE CHART'S OWN EARLIEST STATE: the view MOVED from the one before Enter (or the whole history already fitted),
 * it sits at the first bar (logical <= 0.5) and that bar is after the asked day. With the product's deep earliest KNOWN it
 * must also be that bar (`viewBeforeListing`: confirmed); unknown, the landing is 'earliest' UNCONFIRMED (graded apart, in
 * the same EARLIEST_BARS class). A deep earliest that is known and DIFFERENT refuses: the chart is stuck short.
 * Returns {confirmed} or null.
 */
export function viewAtEarliest(v, want, before, earliest) {
  if (!v || !want || !v.lr || v.from == null || !(v.lr.from <= 0.5)) return null
  const first = dayOf(v.from)
  if (!first || !(first > want.day)) return null
  const e = earliest && typeof earliest === 'object' && earliest.t != null ? earliest : null
  if (e) return viewBeforeListing(v, want, before, earliest) ? { confirmed: true } : null
  const fitted = !!(before && before.lr && before.lr.from <= 0.5 && Number.isFinite(before.ni) && before.lr.to >= before.ni - 0.5)
  return viewMoved(v, before) || fitted ? { confirmed: false } : null
}
/**
 * (dated A/B 46209241352) A DATED PASS'S NAMES: from its list, typed names and spares (in that order, a name once), the
 * names whose first-listing day (`listDate[sym]`, 'YYYY-MM-DD' or null) is on or before the asked day come first; the
 * list takes the first `list.length`, the typed names the next `typed.length`. Returns {list, typed, covers, young, unused}.
 */
export function datePick(list, typed, extra, listDate, day) {
  const cand = [...new Set([...(list || []), ...(typed || []), ...(extra || [])])]
  const covers = (s) => !!(day && listDate && listDate[s] && listDate[s] <= day)
  const pick = [...cand.filter(covers), ...cand.filter((s) => !covers(s))]
  const nL = (list || []).length, nT = (typed || []).length
  const L = pick.slice(0, nL), T = pick.slice(nL, nL + nT)
  const used = [...L, ...T]
  return { list: L, typed: T, covers: used.filter(covers), young: used.filter((s) => !covers(s)), unused: pick.slice(nL + nT) }
}
/** Did the view leave the newest bar it showed before Enter (a go-to-date that left it on the present did not)? */
export function viewMoved(v, before) {
  return !!(v && before && v.lr && before.lr && Number.isFinite(v.ni) && v.lr.to < v.ni - 0.5 && before.lr.to >= before.ni - 0.5)
}

/**
 * (2026-11-28, a 15m go-to-date 1/3/2006 on UAC that stayed on recent bars; the hook-level repro could not reproduce it)
 * THE PAGE'S OWN DATE STATE, per chart of the front board, read after the landing wait: every layer of each chart widget
 * (the double buffer's front and shadow), whether that layer is hidden, the date props its StockChart holds (anchorDate,
 * anchorWidth, replayCutoff, sym, tf, session), its getDateMeta() (the Time Navigator's own read: firstMs / lastMs /
 * rightMs / frame / plotWidthPx ...), the layer's last paint report (what it drew: sym, tf, ext, cutoff, anchor and the
 * bars it held: count, first and last bar time; the double buffer's key of a pass is sym|tf|ext|cutoff|anchor), and the
 * debug handle's view (logical range, newest index, plot window). Read through React's own fibers (props and hook
 * state), so it needs no product hook; every read is guarded, and the answer is capped in size.
 */
function pageDateState() {
  // ⛔ (dated A/B 46209241352: props and reports came back null on production builds) THE CANVAS IS THE LIBRARY'S, NOT
  // REACT'S (no fiber key on it), so a walk UP from it never met the StockChart. Each layer element IS React's: its
  // StockChart is found by walking DOWN its fiber subtree (props matched by SHAPE: sym and tf with the chart's own
  // props; minified names never read), its own Time Navigator api (getDateMeta) in that subtree's hook state, and the
  // double buffer's reports by walking UP to the widget (a two-slot array of reports in hook state).
  const out = { at: performance.now(), widgets: [] }
  const clip = (v, n = 1500) => { try { const t = JSON.stringify(v); return t && t.length > n ? t.slice(0, n) : v } catch (e) { return String(v).slice(0, n) } }
  const barT = (b) => (b && typeof b === 'object' ? (b.t != null ? b.t : b.time != null ? b.time : null) : null)
  const summ = (bars) => (Array.isArray(bars) ? { n: bars.length, first: barT(bars[0]), last: barT(bars[bars.length - 1]) } : null)
  const fiberOf = (el) => { if (!el) return null; const k = Object.keys(el).find((x) => x.startsWith('__reactFiber$')); return k ? el[k] : null }
  const hookValues = (f) => {
    const vals = []
    for (let h = f && f.memoizedState, k = 0; h && typeof h === 'object' && 'memoizedState' in h && k < 3000; h = h.next, k++) {
      let v = h.memoizedState
      if (v && typeof v === 'object' && 'current' in v && Object.keys(v).length === 1) v = v.current
      vals.push(v)
    }
    return vals
  }
  const isReport = (x) => !!(x && typeof x === 'object' && 'bars' in x && 'sym' in x && 'tf' in x)
  const chartProps = (p) => p && typeof p === 'object' && typeof p.sym === 'string' && 'tf' in p && ('height' in p || 'markers' in p || 'priceLines' in p || 'chartId' in p)
  const root = document.querySelector('[data-board-current]') || document
  for (const W of root.querySelectorAll('[data-widget-id]')) {
    const id = W.getAttribute('data-widget-id')
    if (!/chart/i.test(id)) continue
    const layers = [...W.querySelectorAll('[data-db-layer]')]
    const targets = layers.length ? layers : [W]
    const w = { id, layers: [] }
    targets.forEach((L, idx) => {
      const rec = { role: L.getAttribute('data-db-layer') || 'single', index: idx, hidden: __inHidden(L), props: null, dateMeta: null, reports: null, found: {} }
      const f0 = fiberOf(L)
      rec.found.fiber = !!f0
      // DOWN: the layer's own StockChart props and its getDateMeta
      const q = f0 && f0.child ? [f0.child] : []
      let seen = 0
      while (q.length && seen < 20000 && !(rec.props && rec.dateMeta)) {
        const f = q.shift()
        seen++
        const p = f.memoizedProps
        if (!rec.props && chartProps(p)) {
          const keys = Object.keys(p).filter((k) => /anchor|replay|cutoff|date|extended|session/i.test(k))
          rec.props = { sym: p.sym, tf: p.tf ?? null, resolvedTf: p.resolvedTf ?? null, chartId: p.chartId ?? null }
          for (const k of keys) { const v = p[k]; rec.props[k] = typeof v === 'function' ? 'fn' : clip(v, 200) }
        }
        if (!rec.dateMeta) {
          for (const v of hookValues(f)) {
            if (v && typeof v === 'object' && typeof v.getDateMeta === 'function') {
              try { rec.dateMeta = clip(v.getDateMeta()) } catch (e) { rec.dateMeta = { error: String(e).slice(0, 80) } }
              break
            }
          }
        }
        if (f.child) q.push(f.child)
        if (f.sibling && f !== f0) q.push(f.sibling)
      }
      rec.found.down = seen
      // UP: the double buffer's reports (two slots, report-shaped or null)
      let up = 0
      for (let f = f0 && f0.return; f && up < 400 && !rec.reports; f = f.return, up++) {
        for (const v of hookValues(f)) {
          if (Array.isArray(v) && v.length === 2 && v.every((x) => x === null || isReport(x)) && v.some(isReport)) {
            rec.reports = v.map((x) => (x ? { sym: x.sym, tf: x.tf, ext: !!x.ext, cutoff: x.cutoff || null, anchor: x.anchor || null,
              key: [x.sym, x.tf, x.ext ? 'ext' : 'rth', x.cutoff || '', x.anchor || ''].join('|'), bars: summ(x.bars) } : null))
            break
          }
        }
      }
      rec.found.up = up
      w.layers.push(rec)
    })
    const h = (window.__uctChartDebug || {})[id]
    if (h) {
      try { w.view = { lr: h.visibleRange(), vt: h.visibleTimeRange(), ni: h.newestIndex(), newest: h.newestBar(), plotWindow: h.plotWindow() } } catch (e) { w.view = { error: String(e).slice(0, 80) } }
    }
    out.widgets.push(w)
  }
  return out
}
/** The page-state read as an expression for the rig's `run` (Runtime.evaluate). */
export const PAGE_DATE_STATE_JS = `(${pageDateState.toString()})()`

/**
 * (dated A/B 46209241352: VISIBLE_CHANGE on 48/48 dated D switches, a present -> earliest shift 29-64 ms after shown, and
 * the 15m chart never reading the date's window) THE PAGE STATE PER FRAME AFTER A DATED SWITCH. Armed right before the
 * press: every animation frame for DATE_FRAMES_MS, each chart layer's hidden flag, its StockChart anchor props, the double
 * buffer's report (key, rows, first and last bar) and the widget's visible logical range, so one run shows which layer
 * (and which commit) frames at the present first. Read with DATE_FRAMES_TAKE_JS. Capped in frames and in size.
 */
export const DATE_FRAMES_MS = 300
export const DATE_FRAMES_MAX = 40
function armDateFrames(ms, max, readState) {
  const S = window.__uctDateFrames = { t0: performance.now(), frames: [], on: true }
  const slim = (st) => (st.widgets || []).map((w) => ({
    id: w.id,
    lr: w.view && w.view.lr ? [Math.round(w.view.lr.from * 10) / 10, Math.round(w.view.lr.to * 10) / 10] : null,
    layers: (w.layers || []).map((L) => ({
      role: L.role, hidden: L.hidden,
      anchor: L.props ? [L.props.anchorDate ?? null, L.props.anchorWidth ?? null] : null,
      sym: L.props ? L.props.sym : null,
      reports: L.reports ? L.reports.map((r) => (r ? [r.key, r.bars && r.bars.n, r.bars && r.bars.first, r.bars && r.bars.last] : null)) : null,
    })),
  }))
  const tick = () => {
    if (!S.on) return
    const at = Math.round(performance.now() - S.t0)
    try { S.frames.push({ at, w: slim(readState()) }) } catch (e) { S.frames.push({ at, error: String(e).slice(0, 80) }) }
    if (at < ms && S.frames.length < max) requestAnimationFrame(tick); else S.on = false
  }
  requestAnimationFrame(tick)
  return true
}
/** Arm the per-frame sampler (an expression for `run`), right before a dated switch's press. */
export const DATE_FRAMES_ARM_JS = `(${armDateFrames.toString()})(${DATE_FRAMES_MS}, ${DATE_FRAMES_MAX}, ${pageDateState.toString()})`
/** Take what the sampler recorded (stops it), capped in size. */
export const DATE_FRAMES_TAKE_JS = `(()=>{const S=window.__uctDateFrames;if(!S)return null;S.on=false;let t=JSON.stringify(S.frames);if(t.length>60000)t=t.slice(0,60000);try{return JSON.parse(t)}catch(e){return {truncated:true,text:t.slice(0,4000)}}})()`

/**
 * (2026-11-29) THE FRAME SAMPLER FORCES NO LAYOUT: rig.mjs's per-frame samplers (the --jump-probe `tick`) read no
 * geometry inside the frame callback (getBoundingClientRect, offsetTop/Left/Width/Height, getComputedStyle, scrollTop,
 * clientHeight): a read there forces style and layout before the frame's own rendering, and the m1 profile charged
 * 13.7 ms of it to every press. Geometry is read in the task posted from the frame (`J.geo`), after the frame rendered.
 * Returns the list of offending samplers ([] = clean). Reads rig.mjs as text: importing it would run a pass.
 */
export function samplerGeometryInFrame(rigText) {
  const bad = []
  const GEO = /getBoundingClientRect|offset(Top|Left|Width|Height)|getComputedStyle|scrollTop|clientHeight|clientWidth/
  let i = 0, n = 0
  while ((i = rigText.indexOf('const tick=()=>{', i)) >= 0) {
    const end = rigText.indexOf('J.frames.push(f)', i)
    const body = end > i ? rigText.slice(i, end) : rigText.slice(i, i + 4000)
    // the helpers the tick calls are DEFINED before it; only what the tick itself runs counts, so expand the calls it makes
    const calls = ['rect(', 'scroller(', 'rowSel(']
    const direct = GEO.test(body.replace(/const \w+=\([^)]*\)=>\{[^]*?\};/g, ''))
    const viaCall = calls.filter((c) => c !== 'rowSel(' && body.includes(c))
    if (direct || viaCall.length) bad.push({ at: i, direct, viaCall })
    n++
    i = i + 16
  }
  return { samplers: n, bad }
}

/**
 * The deep daily store's answer (/api/bars-history, read in the page: {ok, sealed, partial, header, first, n, want}) as a
 * source: only a SEALED, non-partial answer counts. When the worker's deep origin does not answer, the route serves the
 * web's own shallow store marked `partial: true` / `X-Bars-History: partial`; its first bar is recent and must never
 * read as the symbol's earliest (in that outage a chart's short history would pass as 'earliest-bars').
 */
export function dailySource(a) {
  const base = { source: 'bars-history', n: a && a.n }
  if (!a || a.ok !== true || a.sealed !== true || a.partial || a.header === 'partial' || a.first == null) {
    return { ...base, t: null, refused: !a ? 'no answer' : a.ok !== true ? 'not ok' : a.partial || a.header === 'partial' ? 'partial' : a.sealed !== true ? 'not sealed' : 'no rows' }
  }
  return { ...base, t: a.first, exhausted: Number.isFinite(a.n) && Number.isFinite(a.want) && a.n > 0 && a.n < a.want }
}

/** The earliest bar over the deep sources ({t, exhausted, source}[]): the oldest one that answered, or null. */
export function deepEarliest(list) {
  const got = (list || []).filter((x) => x && x.t != null && dayOf(x.t))
  if (!got.length) return null
  got.sort((a, b) => (dayOf(a.t) < dayOf(b.t) ? -1 : dayOf(a.t) > dayOf(b.t) ? 1 : 0))
  return got[0]
}
/** The history lake's series for an intraday timeframe (custom 2h / 4h read the 60m series, 45m the 15m), or null. */
export function lakeSeriesFor(tf) {
  const s = String(tf)
  if (['1', '5', '15', '30', '60'].includes(s)) return s
  if (s === '120' || s === '240') return '60'
  if (s === '45') return '15'
  return null
}

/** (2026-11-28, NO_DATA) the deep earliest of `sym` at `tf` read in the page, as the go-to-date landing reads it (rig_dates
 *  deepEarliest: D/W/M the sealed /api/bars-history, intraday the history lake's index): {sym, list, daily}. */
export const deepEarliestJs = (sym, tf) => `(async()=>{const sym=${JSON.stringify(String(sym || ''))};if(!sym)return {sym:null,list:[]};const tf=${JSON.stringify(String(tf))};const series=${JSON.stringify(lakeSeriesFor(tf))};const list=[];let daily=null;try{if(tf==='D'||tf==='W'||tf==='M'){const want=12500;const r=await fetch('/api/bars-history/'+encodeURIComponent(sym)+'?tf='+tf+'&bars='+want+'&rig=deep',{credentials:'include',cache:'no-store'});let j=null;try{j=await r.json()}catch(e){j=null}const a=Array.isArray(j)?j:(j&&(j.bars||j.data||j.candles))||[];const x=a[0];daily={ok:r.ok,sealed:!!(j&&j.sealed===true),partial:!!(j&&j.partial),header:r.headers.get('X-Bars-History'),first:x?(x.t!=null?x.t:x.time):null,n:a.length,want}}else if(series){const enc='s-'+[...new TextEncoder().encode(sym.toUpperCase().replace(/-/g,'.'))].map((b)=>(b>=48&&b<=57)||(b>=65&&b<=90)?String.fromCharCode(b):'_'+b.toString(16).toUpperCase().padStart(2,'0')).join('');const r=await fetch('/api/hist/v1/index/'+enc+'.json?rig=deep',{credentials:'same-origin',cache:'no-store'});if(r.ok){const j=await r.json();const per=(j&&j.series&&j.series[series])||{};let lo=null;for(const e of Object.values(per)){if(!e||!Number.isFinite(e.first))continue;const f=Number.isFinite(e.from)?Math.max(e.first,e.from):e.first;if(lo==null||f<lo)lo=f}list.push({source:'lake',t:lo,exhausted:lo!=null})}else list.push({source:'lake',t:null,status:r.status})}}catch(e){list.push({source:'error',t:null,error:String(e).slice(0,80)})}return {sym,list,daily}})()`

function require_fs() { return globalThis.__rigFs }
export function selfCheck() {
  const w = dateCoverOf('1/3/2006')
  const ok = (c, m) => { if (!c) throw new Error(`rig_dates self-check: ${m}`) }
  ok(w.day === '2006-01-03' && dateCoverOf('bad') === null && dateCoverOf('6/14/2016').day === '2016-06-14', 'dateCoverOf')
  ok(!viewCovers({ from: '2026-05-29', to: '2026-12-08' }, w), 'the present does not cover 2006')
  ok(viewCovers({ from: '2005-08-01', to: '2006-01-03' }, w), 'a day range that holds it')
  ok(viewCovers({ from: { year: 2005, month: 8, day: 1 }, to: { year: 2006, month: 1, day: 3 } }, w), 'business-day objects')
  ok(!viewCovers({ from: 1795438800, to: 1795788000 }, w) && viewCovers({ from: 1135782000, to: 1136304000 }, w), 'intraday seconds')
  const present = { from: '2026-05-29', to: '2026-12-08', lr: { from: 1282, to: 1413.6 }, ni: 1407 }
  const qfin = { from: '2018-12-14', to: '2019-06-26', lr: { from: -0.08, to: 131.5 }, ni: 1998 }
  const deep = (t, exhausted = true) => ({ t, exhausted, source: 'bars-history' })
  ok(viewBeforeListing(qfin, w, present, deep('2018-12-14')), 'a jump to a symbol that listed later lands at its first bar')
  ok(!viewBeforeListing(qfin, w, present, deep('2015-03-02')), 'a first bar later than the DEEP earliest (stuck on the live window) is refused')
  ok(!viewBeforeListing(qfin, w, present, null) && !viewBeforeListing(qfin, w, present, { t: null }), 'no independent earliest: refused')
  // the blocker: short history, the view never moved, at the present (its first bar in view, newest in view)
  const short = { from: '2025-11-20', to: '2026-12-08', lr: { from: 0, to: 260 }, ni: 255 }
  ok(!viewBeforeListing(short, w, { ...short, lr: { from: 40, to: 260 } }, deep('2025-11-20')), 'a view still showing its newest bar did not jump')
  ok(viewBeforeListing({ ...short, lr: { from: 0, to: 260 } }, w, short, deep('2025-11-20')) === true, 'whole history fitted before, deep source exhausted: no move needed')
  ok(!viewBeforeListing({ ...short, lr: { from: 0, to: 260 } }, w, short, deep('2025-11-20', false)), 'fitted, but the deep source is not exhausted: refused')
  ok(!viewBeforeListing({ from: '2005-12-01', to: '2006-06-01', lr: { from: 0, to: 120 }, ni: 5000 }, w, present, deep('2005-12-01')), 'a first bar before the date is a cover question, not a listing one')
  ok(deepEarliest([{ t: '2016-02-01', exhausted: false, source: 'bars' }, { t: '2010-05-03', exhausted: true, source: 'bars-history' }]).t === '2010-05-03', 'the minimum over the sources')
  ok(deepEarliest([{ t: null, source: 'lake' }]) === null, 'no source answered: no earliest')
  const ans = (o) => ({ ok: true, sealed: true, partial: false, header: null, first: '2010-05-03', n: 4000, want: 12500, ...o })
  ok(dailySource(ans()).t === '2010-05-03' && dailySource(ans()).exhausted === true, 'a sealed answer is a source')
  ok(dailySource(ans({ partial: true })).t === null && dailySource(ans({ partial: true })).refused === 'partial', 'a partial answer (the shallow fallback) is refused')
  ok(dailySource(ans({ header: 'partial' })).t === null, 'the X-Bars-History: partial header is refused')
  ok(dailySource(ans({ sealed: false })).t === null && dailySource(ans({ ok: false })).t === null && dailySource(null).t === null, 'unsealed, not ok, no answer: refused')
  ok(dailySource(ans({ n: 12500 })).exhausted === false, 'a full page is not exhausted')
  ok(!viewBeforeListing(qfin, w, present, deepEarliest([dailySource(ans({ partial: true, first: '2018-12-14' }))])), 'in an outage the shallow answer never accepts earliest bars')
  ok(lakeSeriesFor('240') === '60' && lakeSeriesFor('45') === '15' && lakeSeriesFor('5') === '5' && lakeSeriesFor('D') === null, 'intraday lake series per timeframe')
  // the chart's own earliest state (no deep earliest known): moved, at index 0, after the date -> unconfirmed earliest
  {
    const present = { from: '2025-06-01', to: '2026-11-27', lr: { from: 100, to: 400 }, ni: 397 }
    const young = { from: '2021-10-27', to: '2022-05-06', lr: { from: -0.08, to: 131.5 }, ni: 1300 }
    const a = viewAtEarliest(young, w, present, null)
    ok(a && a.confirmed === false, 'a moved view at the first bar after the date, deep earliest unknown: unconfirmed earliest')
    ok(viewAtEarliest(young, w, present, deep('2021-10-27')).confirmed === true, 'the deep earliest agrees: confirmed')
    ok(viewAtEarliest(young, w, present, deep('2019-01-02')) === null, 'a known DIFFERENT deep earliest (stuck short): refused')
    ok(viewAtEarliest(young, w, { ...young }, null) === null, 'a view that did not move (and did not fit): refused')
    ok(viewAtEarliest({ ...young, from: '2005-08-01' }, w, present, null) === null, 'a first bar before the date is not earliest')
    ok(!viewMoved(present, present) && viewMoved(young, present), 'moved: the newest bar left the view')
  }
  // the frame samplers force no layout: rig.mjs (read as text) has samplers, and none reads geometry in its frame callback
  {
    const fs = require_fs()
    const here = new URL('./rig.mjs', import.meta.url)
    const rig = fs.readFileSync(here, 'utf8')
    const got = samplerGeometryInFrame(rig)
    ok(got.samplers >= 4 && got.bad.length === 0, 'a frame sampler reads geometry inside its frame callback: ' + JSON.stringify(got))
    // the control: the sampler as it was (rect() and the row's rect read in the tick) is caught
    const before = "const tick=()=>{if(!J.on)return;const f={};f.c.x={r:rect(id)};const sel=rowSel();f.wl={top:Math.round(sel.getBoundingClientRect().top)};J.frames.push(f)"
    ok(samplerGeometryInFrame(before).bad.length === 1, 'the check cannot see a geometry read in the tick')
  }
  // the dated pick: names listed by the day first (list, then typed), spares replace later names, counts kept
  {
    const ld = { A: '2020-01-02', B: '2001-05-01', C: null, D: '1999-01-04', E: '2010-01-04', F: '2004-12-01' }
    const p = datePick(['A', 'B'], ['C'], ['D', 'E', 'F'], ld, '2006-01-03')
    ok(JSON.stringify(p.list) === '["B","D"]' && JSON.stringify(p.typed) === '["F"]', 'names listed by the day fill the list, then the typed: ' + JSON.stringify(p))
    ok(p.young.length === 0 && JSON.stringify(p.unused) === '["A","C","E"]', 'the later or unknown names are the unused spares')
    const q = datePick(['A'], ['C', 'E'], [], ld, '2006-01-03')
    ok(JSON.stringify(q.list) === '["A"]' && JSON.stringify(q.young) === '["A","C","E"]', 'with no name listed by then, the pass keeps its own names, all young')
  }
  // the page-state read parses, and on a production-shaped page (the canvas has NO fiber; the StockChart is BELOW the
  // layer; the reports are in the widget's hook state ABOVE it; minified component names) it finds all three
  {
    const fn = new Function(`return ${PAGE_DATE_STATE_JS}`)
    ok(typeof fn === 'function', 'the page-state expression parses')
    const hooks = (...vals) => vals.reduceRight((next, v) => ({ memoizedState: v, next }), null)
    const reports = [{ sym: 'UAC', tf: '15', ext: false, cutoff: null, anchor: '2006-01-03|300', bars: [{ t: 1 }, { t: 9 }] }, null]
    const widget = { type: function a() {}, memoizedProps: { id: 'w' }, memoizedState: hooks(1, { current: 'x' }, { current: reports }), return: null }
    const slot = { memoizedProps: {}, memoizedState: null, return: widget }
    const chart = { type: function b() {}, memoizedProps: { sym: 'UAC', tf: '15', height: '100%', anchorDate: '2006-01-03', anchorWidth: 300, showExtended: false },
      memoizedState: hooks({ current: null }), child: null, sibling: null }
    const pane = { type: function c() {}, memoizedProps: { sym: 'UAC' }, memoizedState: hooks({ current: { getDateMeta: () => ({ firstMs: 1, lastMs: 2 }) } }), child: chart, sibling: null }
    const layerF = { memoizedProps: {}, memoizedState: null, child: pane, sibling: null, return: slot }
    const canvas = {}
    const layer = { '__reactFiber$q': layerF, getAttribute: (k) => (k === 'data-db-layer' ? 'front' : null), closest: () => null, querySelector: () => canvas }
    const W = { getAttribute: () => 'flip-chart', querySelectorAll: (sel) => (sel === '[data-db-layer]' ? [layer] : []) }
    const g0 = { document: globalThis.document, window: globalThis.window, performance: globalThis.performance }
    globalThis.document = { querySelector: () => null, querySelectorAll: () => [W] }
    globalThis.window = { __uctChartDebug: {} }
    // the rig installs the one hidden-layer test at document start (hidden_layer.mjs: __inHidden)
    new Function(HIDDEN_LAYER_JS)()   // stays installed for the samplers below, as on the page
    let got = null
    try { got = fn() } finally { globalThis.document = g0.document; globalThis.window = g0.window }
    const L = got && got.widgets[0] && got.widgets[0].layers[0]
    ok(L && L.props && L.props.anchorDate === '2006-01-03' && L.props.anchorWidth === '300' || (L && L.props && L.props.anchorWidth === 300), 'the StockChart props are found BELOW the layer by shape: ' + JSON.stringify(L && L.props))
    ok(L && L.dateMeta && L.dateMeta.firstMs === 1, 'the layer\'s own getDateMeta is found below it')
    ok(L && L.reports && L.reports[0] && L.reports[0].bars.n === 2 && L.reports[0].key === 'UAC|15|rth||2006-01-03|300', 'the reports are found ABOVE the layer: ' + JSON.stringify(L && L.reports))
    // the per-frame sampler (armed before a dated switch): one frame per animation frame until DATE_FRAMES_MS or
    // DATE_FRAMES_MAX, each layer's anchor props, report key and rows, and the view's logical range; then taken, stopped
    {
      const arm = new Function(`return ${DATE_FRAMES_ARM_JS}`)
      const take = new Function(`return ${DATE_FRAMES_TAKE_JS}`)
      let now = 0
      const queue = []
      const g1 = { document: globalThis.document, window: globalThis.window, rAF: globalThis.requestAnimationFrame, perf: globalThis.performance }
      globalThis.document = { querySelector: () => null, querySelectorAll: () => [W] }
      globalThis.window = { __uctChartDebug: { 'flip-chart': { visibleRange: () => ({ from: 10, to: 141 }), visibleTimeRange: () => null, newestIndex: () => 5, newestBar: () => null, plotWindow: () => null } } }
      globalThis.requestAnimationFrame = (f) => { queue.push(f); return queue.length }
      Object.defineProperty(globalThis, 'performance', { value: { now: () => now }, configurable: true, writable: true })
      let frames = null
      try {
        arm()
        for (let i = 0; i < 100 && queue.length; i++) { now += 16; queue.shift()() }
        frames = take()
      } finally {
        globalThis.document = g1.document; globalThis.window = g1.window; globalThis.requestAnimationFrame = g1.rAF
        Object.defineProperty(globalThis, 'performance', { value: g1.perf, configurable: true, writable: true })
      }
      ok(Array.isArray(frames) && frames.length >= 5 && frames.length <= DATE_FRAMES_MAX, 'the sampler records one frame per animation frame, capped: ' + (frames && frames.length))
      ok(frames && frames[frames.length - 1].at >= DATE_FRAMES_MS - 16 && frames.every((f) => f.at <= DATE_FRAMES_MS + 16), 'it stops after DATE_FRAMES_MS')
      const f0 = frames && frames[0] && frames[0].w && frames[0].w[0]
      ok(f0 && f0.lr && f0.lr[0] === 10 && f0.layers[0].anchor[0] === '2006-01-03' && f0.layers[0].reports[0][0] === 'UAC|15|rth||2006-01-03|300' && f0.layers[0].reports[0][1] === 2,
        'each frame carries the layer\'s anchor props, its report key and rows, and the view range: ' + JSON.stringify(f0))
    }
  }
  return 'rig_dates self-check: ok (the page date-state read parses; chart-own earliest unconfirmed / confirmed / refused; covers: day strings, business-day objects, seconds; earliest bars need a move and the DEEP earliest; fitted only when exhausted)'
}

if (process.argv.includes('--self-check') && String(process.argv[1] || '').endsWith('rig_dates.mjs')) {
  globalThis.__rigFs = (await import('node:fs')).default
  console.log(selfCheck())
}
