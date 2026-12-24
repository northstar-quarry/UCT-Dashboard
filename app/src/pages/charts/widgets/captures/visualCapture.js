// The notebook's picture cards (owner 2026-12-23: "the good rendered images that people will want to include in their
// notes"). One widget kind, `visual`; `view` says which picture. Each builder is pure and freezes FINISHED figures:
// labels, formatted values and color tiers, never raw rows, so a threshold or a wording changed later cannot repaint an
// old note. The numbers come from the same reads, and the same formatters, as the page each picture lives on.
// VisualEmbed.jsx draws them.
import { HM_METRICS } from '../../../breadth/heatmapMetrics'
import { resolveDefaultVisible } from '../../../breadth/views/viewMetricConfig'
import { prepareRows, studySessions } from '../../../breadth/studies/studies'
import {
  panelDef, defaultPanels, sessionOpenEpoch, clipToSession, priorCloseOf, seriesStats, changeTone, changeToneOf,
  fmtPanel, fmtChange, netPath, NET_KEY, smoothForDisplay, lightSmooth, SESSION_SECONDS,
} from '../../../breadth/today/intradayPanels'
import { signedPremium } from '../../../optionsAnalytics/optionsFormat'
import { formatLiveClock, isLiveRowUsable } from '../../../../hooks/useLiveBreadth'
import { getJson, isOffline, captureFailure } from './captureFetch'

const said = (message) => ({ ok: false, message })
const todayEt = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date())
const isoDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''))

/** At most `max` points, first and last kept: a picture is a few hundred pixels wide. */
export function thin(points, max = 160) {
  if (points.length <= max) return points
  const step = (points.length - 1) / (max - 1)
  return Array.from({ length: max }, (_, i) => points[Math.round(i * step)])
}

// ── Breadth heat ribbon ──────────────────────────────────────────────────────────────────────────────────────
/** `rows` newest first, as the endpoint answers; `live` the usable live answer, or null. A reading the live row only
 *  carries from an earlier session (VIX, until the close) is not today's: its cell for today stays empty, and `held` is
 *  that last number, which the card shows in gray. */
export function buildRibbon(rows, live) {
  const win = prepareRows(rows, live?.row ? { ...live.row, _live: true } : null).reverse()
  if (win.length < 2) return null
  const all = HM_METRICS.filter((m) => !m.isHeader)
  const keys = resolveDefaultVisible('ribbon', all)
  const last = win[win.length - 1]
  return {
    view: 'ribbon', title: 'Breadth heat ribbon', day: last.date, clock: last._live ? live.clock : null,
    data: {
      dates: win.map((r) => r.date),
      rows: all.filter((m) => keys.has(m.key)).map((m) => {
        const tiers = win.map((r) => m.getTier(r) || ''), values = win.map((r) => String(m.getFmt(r) ?? '—'))
        if (!last._live || !live.carried?.includes(m.key)) return { label: m.label, tiers, values }
        tiers[tiers.length - 1] = ''
        return { label: m.label, tiers, held: values.splice(-1, 1, '—')[0], values }
      }),
    },
  }
}

async function breadthRows(days) {
  const [hist, now] = await Promise.all([getJson(`/api/breadth-monitor?days=${days}`), getJson('/api/breadth-monitor/live')])
  const rows = hist.ok && Array.isArray(hist.data?.rows) ? hist.data.rows : null
  const d = now.ok ? now.data : null
  return { rows, live: isLiveRowUsable(d) ? { row: d.row, clock: formatLiveClock(d.as_of), path: d.path || {}, carried: Object.keys(d.carried || {}) } : null }
}

export async function breadthRibbon() {
  if (isOffline()) return { ok: false, reason: 'offline' }
  const { rows, live } = await breadthRows(studySessions('ribbon', 90))
  const payload = rows && buildRibbon(rows, live)
  return payload ? { ok: true, payload } : captureFailure()
}

// ── Breadth today ────────────────────────────────────────────────────────────────────────────────────────────
/** The six default cards of Breadth's Today tab, each as its header reads and its line runs. Points are
 *  [fraction of the session, value]. A reading with no samples is left out. */
export function buildToday(rows, date, path, clock = null) {
  const open = sessionOpenEpoch(date)
  const cards = defaultPanels().map(({ id }) => {
    const def = panelDef(id)
    const net = def.series.length > 1
    const [a, b] = def.series
    const kind = net ? 'net' : def.kind
    const pts = clipToSession(net ? netPath(path?.[a.key], path?.[b.key]) : path?.[a.key], open)
    if (pts.length < 2) return null
    const was = def.series.map((s) => priorCloseOf(rows, date, s.key))
    const prior = net ? (was[0] != null && was[1] != null ? was[0] - was[1] : null) : was[0]
    const st = seriesStats(pts, prior)
    const lastOf = (s) => { const p = clipToSession(path?.[s.key], open); return p.length ? p[p.length - 1][1] : null }
    return {
      label: def.label, value: fmtPanel(kind, st.now), change: fmtChange(kind, st.change) || '0',
      tone: changeTone(st.change, net ? null : changeToneOf(a)),
      detail: net ? `${fmtPanel(def.kind, lastOf(a))} ${a.label.toLowerCase()} · ${fmtPanel(def.kind, lastOf(b))} ${b.label.toLowerCase()}`
        : `Day ${fmtPanel(kind, st.lo)} – ${fmtPanel(kind, st.hi)}`,
      kind, prior, lower: changeToneOf(a) === 'down' && !net,
      pts: thin(lightSmooth(smoothForDisplay(pts))).map(([t, v]) => [+((t - open) / SESSION_SECONDS).toFixed(4), +Number(v).toFixed(3)]),
    }
  }).filter(Boolean)
  // Before the open, or while the live feed is held back, the newest session is not today's: it is not called today.
  return cards.length ? { view: 'today', title: date === todayEt() ? 'Breadth today' : 'Breadth session', day: date, clock, data: { cards } } : null
}

export async function breadthToday() {
  if (isOffline()) return { ok: false, reason: 'offline' }
  const { rows, live } = await breadthRows(10)
  if (!rows?.length) return captureFailure()
  // The newest session with a recorded line: today's, else (before the open, or a day with no samples) the one before.
  for (const date of [...new Set([live?.row?.date, ...rows.slice(0, 2).map((r) => r.date)])].filter(isoDay)) {
    const r = await getJson(`/api/breadth-monitor/session-path/${date}?limit=400`)
    const isLive = date === live?.row?.date
    const path = r.ok && r.data?.ok ? r.data.path : isLive ? live.path : null
    const payload = path && buildToday(rows, date, path, isLive ? live.clock : null)
    if (payload) return { ok: true, payload }
  }
  return captureFailure()
}

// ── Market Tide ──────────────────────────────────────────────────────────────────────────────────────────────
/** The tide from the open on (the tape's own minutes start before it, and are flat until then). */
export function buildTide(d) {
  const all = Array.isArray(d?.minutes) ? d.minutes : []
  const inSession = all.filter((m) => String(m.t).padStart(5, '0') >= '09:30')
  const minutes = inSession.length > 1 ? inSession : all
  if (minutes.length < 2 || !isoDay(d.session)) return null
  const last = minutes[minutes.length - 1]
  const t = d.totals || {}
  const fig = (label, v, bull) => ({ label, value: signedPremium(v), tone: !v ? null : (v > 0) === bull ? 'gain' : 'loss' })
  return {
    view: 'tide', title: 'Market Tide', day: d.session, clock: String(last.t),
    data: {
      figures: [fig('Net call premium', t.net_call_premium, true), fig('Net put premium', t.net_put_premium, false), fig('Net', t.net_premium, true)],
      pts: thin(minutes, 240).map((m) => [m.t, m.cum_net_call_premium, m.cum_net_put_premium]),
      note: 'Option trades of 50+ contracts and $10K+ premium.', partial: d.partial === true,
    },
  }
}

export async function marketTide() {
  if (isOffline()) return { ok: false, reason: 'offline' }
  const r = await getJson('/api/options/market-tide?scope=all')
  if (r.status === 404) return said('Market Tide is not available right now, so nothing was added.')
  if (r.status === 402 || r.data?.paywalled) return said('Market Tide needs a paid plan, so nothing was added.')
  if (!r.ok) return captureFailure()
  const payload = buildTide(r.data)
  return payload ? { ok: true, payload } : said('Market Tide has no trades to show yet, so nothing was added.')
}

// ── The week ahead ───────────────────────────────────────────────────────────────────────────────────────────
export const WEEK_NAMES = 6
export const WEEK_EVENTS = 5
const WHEN = { bmo: 'Before open', amc: 'After close', tbd: 'Time not set' }
const mins = (t) => {
  const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)?/i.exec(String(t || ''))
  return m ? ((+m[1] % 12) + (/pm/i.test(m[3] || '') ? 12 : 0)) * 60 + +m[2] : 9999
}

/** Each day's largest companies reporting and its economic events (the key ones first to be kept, shown in time order). */
export function buildWeek(d) {
  const keys = Object.keys(d?.days || {}).filter(isoDay).sort().slice(0, 5)
  if (!keys.length) return null
  const days = keys.map((ds) => {
    const day = d.days[ds] || {}
    const seen = new Set()
    const names = ['bmo', 'amc', 'tbd'].flatMap((when) => (day[when] || []).map((e) => ({ sym: String(e?.sym || '').toUpperCase(), cap: Number(e?.mc_b) || 0, when: WHEN[when] })))
      .filter((e) => e.sym && !seen.has(e.sym) && seen.add(e.sym)).sort((a, b) => b.cap - a.cap)
    const events = [...(day.econ || []), ...(day.fed || []).map((f) => ({ ...f, is_key: true }))].filter((e) => e?.event)
    const kept = events.map((e, i) => ({ e, i })).sort((a, b) => (!!b.e.is_key - !!a.e.is_key) || a.i - b.i).slice(0, WEEK_EVENTS)
      .sort((a, b) => mins(a.e.time) - mins(b.e.time) || a.i - b.i).map(({ e }) => e)
    return {
      date: ds,
      names: names.slice(0, WEEK_NAMES).map(({ sym, when }) => ({ sym, when })), moreNames: Math.max(0, names.length - WEEK_NAMES),
      events: kept.map((e) => ({
        time: e.time || '', name: e.event, key: !!e.is_key,
        figures: [e.actual && `actual ${e.actual}`, e.estimate && `est ${e.estimate}`, e.prior && `prior ${e.prior}`].filter(Boolean).slice(0, 2).join(' · '),
      })), moreEvents: Math.max(0, events.length - WEEK_EVENTS),
    }
  })
  if (!days.some((x) => x.names.length || x.events.length)) return null
  return { view: 'week', title: 'The week ahead', day: keys[0], clock: null, data: { days } }
}

export async function weekAhead() {
  if (isOffline()) return { ok: false, reason: 'offline' }
  const r = await getJson('/api/calendar', { timeoutMs: 20000 })
  if (!r.ok) return captureFailure()
  const payload = buildWeek(r.data)
  return payload ? { ok: true, payload } : said('The calendar has nothing for this week yet, so nothing was added.')
}
