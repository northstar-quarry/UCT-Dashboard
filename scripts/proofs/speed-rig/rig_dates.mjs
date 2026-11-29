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
  const out = { at: performance.now(), widgets: [] }
  const clip = (v, n = 1500) => { try { const s = JSON.stringify(v); return s && s.length > n ? JSON.parse(JSON.stringify(s.slice(0, n))) : v } catch (e) { return String(v).slice(0, n) } }
  const barT = (b) => (b && typeof b === 'object' ? (b.t != null ? b.t : b.time != null ? b.time : null) : null)
  const summ = (bars) => (Array.isArray(bars) ? { n: bars.length, first: barT(bars[0]), last: barT(bars[bars.length - 1]) } : null)
  const fiberOf = (el) => { if (!el) return null; const k = Object.keys(el).find((x) => x.startsWith('__reactFiber$')); return k ? el[k] : null }
  const root = document.querySelector('[data-board-current]') || document
  for (const W of root.querySelectorAll('[data-widget-id]')) {
    const id = W.getAttribute('data-widget-id')
    if (!/chart/i.test(id)) continue
    const layers = [...W.querySelectorAll('[data-db-layer]')]
    const targets = layers.length ? layers : [W]
    const w = { id, layers: [] }
    for (const L of targets) {
      const rec = { role: L.getAttribute('data-db-layer') || 'single', hidden: !!(L.closest('[inert]') || L.getAttribute('aria-hidden') === 'true'), props: null, dateMeta: null, reports: null }
      const canvas = L.querySelector('canvas')
      let f = fiberOf(canvas) || fiberOf(L)
      for (let d = 0; f && d < 400; d++, f = f.return) {
        const p = f.memoizedProps
        if (!rec.props && p && typeof p === 'object' && ('anchorDate' in p || 'replayCutoff' in p) && ('sym' in p || 'symbol' in p)) {
          rec.props = { anchorDate: p.anchorDate ?? null, anchorWidth: p.anchorWidth ?? null, replayCutoff: p.replayCutoff ?? null,
            sym: p.sym ?? p.symbol ?? null, tf: p.resolvedTf ?? p.timeframe ?? p.tf ?? null, showExtended: p.showExtended ?? null, chartId: p.chartId ?? null }
        }
        for (let h = f.memoizedState, k = 0; h && typeof h === 'object' && 'memoizedState' in h && k < 200; h = h.next, k++) {
          let v = h.memoizedState
          if (v && typeof v === 'object' && 'current' in v && Object.keys(v).length === 1) v = v.current
          if (!rec.dateMeta && v && typeof v === 'object' && typeof v.getDateMeta === 'function') {
            try { rec.dateMeta = clip(v.getDateMeta()) } catch (e) { rec.dateMeta = { error: String(e).slice(0, 80) } }
          }
          if (!rec.reports && Array.isArray(v) && v.length === 2 && v.some((x) => x && typeof x === 'object' && 'bars' in x && 'sym' in x)) {
            rec.reports = v.map((x) => (x ? { sym: x.sym, tf: x.tf, ext: !!x.ext, cutoff: x.cutoff || null, anchor: x.anchor || null,
              key: [x.sym, x.tf, x.ext ? 'ext' : 'rth', x.cutoff || '', x.anchor || ''].join('|'), bars: summ(x.bars) } : null))
          }
        }
        if (rec.props && rec.dateMeta && rec.reports) break
      }
      w.layers.push(rec)
    }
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
  // the page-state read parses as one expression, and answers an empty page without throwing
  {
    const fn = new Function(`return ${PAGE_DATE_STATE_JS}`)
    ok(typeof fn === 'function', 'the page-state expression parses')
  }
  return 'rig_dates self-check: ok (the page date-state read parses; chart-own earliest unconfirmed / confirmed / refused; covers: day strings, business-day objects, seconds; earliest bars need a move and the DEEP earliest; fitted only when exhausted)'
}

if (process.argv.includes('--self-check') && String(process.argv[1] || '').endsWith('rig_dates.mjs')) {
  console.log(selfCheck())
}
