// What a report carries besides the member's words (Release 2 spec E5, D4), and how the panel shows it before
// anything is sent. In the panel's lazy chunk; the Support page's form sends the same object.
//
// ⛔ WHAT THIS READS, AND NOTHING ELSE: the address bar's pathname (never its query or fragment), the page's name
// from the app's own route table, the symbol and timeframe a page PUBLISHED (lib/places.js, feedbackDoor's
// provideReportContext), the window's size, the build id, and the short trail of pages and failed requests
// (lib/reportTrail.js). It never reads a page's DOM, the tab's title, storage, notes, amounts or list names.
// ⛔ NOTHING A MEMBER TYPED RIDES IN A PAGE'S PATH. A page path keeps only the app's own route words (ROUTE_WORDS
// below, the static words of the route patterns in App.jsx); every other segment becomes ":id": a note's id, a share
// token, a symbol in any case ("/journal-2-0/position/nvda") and the address a member chose for a published page
// ("/p/my-divorce-plan"). The error beacon's reducer (lib/errorBeacon.js reducePath) is NOT enough for a page: it keeps
// any lowercase word. It still reduces the addresses of FAILED REQUESTS (the app's own API paths, whose words no
// route table lists). The server cleans every path again (api/services/report_context.py).
// ⚠️ The tab's title is NOT a source of the page's name, though the spec listed it: an open note titles the tab with
// the note's own title (NoteEditorPage), and a note's title is a note. The route table names every member page.
import { titleForPath } from '../../surfaces/pageTitle.js'
import { getPlaceDetail, ownPageTitle, pathLabel, tfLabel } from '../../lib/places'
import { getClientBuildId } from '../../lib/buildVersion'
import { reducePath } from '../../lib/errorBeacon'
import { readTrail } from '../../lib/reportTrail'
import { barFoldValue } from '../../lib/barWords'
import { MQ } from '../../styles/breakpoints'
import { readProvidedContext } from '../feedbackDoor'
import {
  ACCOUNT_VALUE, BROWSER_VALUE, CRASH_VALUE, ERRORS_NOTE, FOLD_LABELS, FOLD_TITLE, PICTURE_VALUES, WITH_TIMES, failedWords,
  recordingValue,
} from './reportCopy'

export const CONTEXT_VERSION = 1
const MAX_INDICATORS = 12
const MAX_TRAIL = 8
/**
 * How the report's picture went, in one word (ruling R3-5; the server keeps exactly these: report_context.py
 * SHOT_WORDS). It says what the panel HELD when Send was pressed:
 *   page         a picture of the page is attached        chosen       a picture the member chose is attached
 *   removed      the member took the picture off          slow         the capture was stopped by the clock
 *   unavailable  this browser cannot take one             none         not offered, or not asked for
 */
export const SHOT_WORDS = Object.freeze(['page', 'chosen', 'removed', 'slow', 'unavailable', 'none'])
/** How many recent pages the fold names before "+N more". */
const TRAIL_NAMED = 2

const text = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')
const int = (v) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n > 0 ? n : 0 }

/**
 * The app's own route words: every static segment of a route pattern in App.jsx, and nothing else.
 * ⛔ ONE FACT IN TWO FILES. reportContext.routes.test.js reads App.jsx (and the route constants it imports) and fails
 * when a route gains or loses a word this list does not have: a word missing here turns a real page into ":id", and a
 * word left here after its route has gone is a word a member's own address could then keep.
 */
export const ROUTE_WORDS = new Set([
  'account', 'accounts', 'admin', 'ai-search', 'ai-spend', 'alert-tester', 'alerts', 'article', 'boards', 'breadth',
  'brokers', 'calendar', 'capture-connect', 'catalysts', 'chart-health', 'charts', 'community', 'compare', 'compass',
  'dark-pool', 'dashboard', 'delete', 'delete-account', 'desk', 'educational-videos', 'flow-scoreboard',
  'forgot-password', 'formulas', 'help', 'history', 'indicator-demand', 'insights', 'journal', 'journal-2-0', 'landing',
  'landing-analytics', 'library', 'live-flow', 'live-massive', 'login', 'measured-edge', 'methodology', 'model-book',
  'morning-wire', 'multi-chart', 'mystocks', 'n', 'notebook', 'open-flow', 'options-flow', 'p', 'pattern-review',
  'patterns', 'playbook', 'portfolio-heat', 'position', 'post-market', 'pricing', 'privacy', 'provenance-demo', 'r',
  'rare-preview', 'reference', 'relative-strength', 'report', 'research', 'reset-password', 'scoreboard', 'screener',
  'settings', 'setup-library', 'setups', 'share', 'shared', 'signup', 'smoke-login', 'subscribe', 'support', 'terminal',
  'terms', 'theme-tracker', 'today', 'track', 'trade', 'trader-archive', 'traders', 'trades', 'uct-20', 'verify-email',
  'verify-pending', 'watchlists', 'wisdom', 'wrapped',
  // the bot renderers under /r
  'activity', 'book', 'buzz', 'chart', 'cot', 'earncards', 'earnresults', 'econ', 'flow', 'internals', 'movers',
  'themes', 'tweets',
])

/** A page's path as a report carries it: the pathname alone, each segment kept only when it is one of the app's own
 *  route words. "/journal-2-0/position/nvda" -> "/journal-2-0/position/:id", "/p/my-divorce-plan" -> "/p/:id". Pure. */
export function pagePath(path) {
  const p = String(path || '').split(/[?#]/)[0]
  if (!p.startsWith('/')) return ''
  return p.slice(0, 2000).split('/').map((s) => (s === '' || ROUTE_WORDS.has(s) ? s : ':id')).join('/').slice(0, 200)
}

/** The address of a request that failed (one of the app's own API paths), reduced as the error beacon reduces one. */
function requestPath(path) {
  const p = String(path || '').split(/[?#]/)[0]
  return p.startsWith('/') ? reducePath(p).slice(0, 200) : ''
}

/** A page's name from the app's own route table, else the path's own route words (never an id, never a word the
 *  member chose). Pure given the routes. */
export function pageNameFor(pathname, search = '') {
  const path = String(pathname || '').split(/[?#]/)[0]
  let named = ''
  try {
    // an open note has no route title of its own (its tab carries the NOTE's title): the Notebook's name stands
    named = ownPageTitle(titleForPath(path, search) || '') || ownPageTitle(titleForPath(path, '') || '')
  } catch { named = '' }
  if (named) return named
  // no route title: the path's own ROUTE words (never a segment the member could have typed)
  const words = pagePath(path).split('/').filter((s) => s && s !== ':id')
  return pathLabel(words.join('/'))
}

function symbolOf(v) {
  const s = text(v, 24).toUpperCase()
  return /^[A-Z0-9.\-:=^/]{1,24}$/.test(s) ? s : ''
}

function timeframeOf(v) {
  const t = tfLabel(typeof v === 'number' ? String(v) : text(v, 16))
  return /^[A-Za-z0-9]{1,8}$/.test(t) ? t : ''
}

function namesOf(list) {
  if (!Array.isArray(list)) return []
  const out = []
  for (const item of list) {
    const name = text(item, 40)
    if (name && !out.includes(name)) out.push(name)
    if (out.length >= MAX_INDICATORS) break
  }
  return out
}

const BAR_STYLES = ['candles', 'hollow', 'hlc', 'bars', 'line', 'area']
const BAR_PICKS = ['pointed', 'held', 'nearest', 'newest']
const BAR_START = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}Z)?$/
const num = (v) => typeof v === 'number' && Number.isFinite(v)

/**
 * The bar a chart menu reported (Release 4 spec C2, built by components/chart/barReport.js), as a report carries it:
 * the known keys only, each one checked, in the shape the server keeps (api/services/report_context.py clean_bar).
 * Anything off that shape drops the WHOLE bar and never the report: null.
 *   { v: 1, sym, tf, start, o?, h?, l?, c, vol?, forming, ha, ext, style?, pick }
 * `tf` is the chart's timeframe CODE ('5', 'D', '2D'), not the label the Timeframe row shows. `start` is UTC to the
 * second with Z for a code of digits only, and the drawn date for every other code. o, h and l come together or not
 * at all (a line chart draws the close only).
 */
function barOf(v) {
  if (!v || typeof v !== 'object' || v.v !== 1) return null
  const sym = symbolOf(v.sym)
  const tf = typeof v.tf === 'string' && /^[A-Za-z0-9]{1,8}$/.test(v.tf) ? v.tf : ''
  const start = typeof v.start === 'string' && BAR_START.test(v.start) ? v.start : ''
  if (!sym || !tf || !start || !num(v.c)) return null
  if (/^\d+$/.test(tf) !== start.endsWith('Z')) return null
  const bar = { v: 1, sym, tf, start }
  if (num(v.o) && num(v.h) && num(v.l)) { bar.o = v.o; bar.h = v.h; bar.l = v.l }
  bar.c = v.c
  if (num(v.vol) && v.vol >= 0) bar.vol = v.vol
  bar.forming = v.forming === true
  bar.ha = v.ha === true
  bar.ext = v.ext === true
  if (BAR_STYLES.includes(v.style)) bar.style = v.style
  bar.pick = BAR_PICKS.includes(v.pick) ? v.pick : 'pointed'
  return bar
}

/**
 * The context object the server stores with a report (spec D4). Collected ONCE, when the panel opens.
 * `extra` is laid over what the page provided: { symbol?, timeframe?, indicators?, board?, crash? }.
 * `extra.bar` is the bar a chart menu reported: it comes from the caller alone (never from a page's provider or its
 * place), and it is copied key by key (barOf), so nothing else a caller hangs on it leaves the browser.
 */
export function collectReportContext(extra = null) {
  const win = typeof window !== 'undefined' ? window : null
  const loc = win?.location
  const pathname = String(loc?.pathname || '')
  const ctx = { v: CONTEXT_VERSION, page: { path: pagePath(pathname), name: pageNameFor(pathname, String(loc?.search || '')) } }

  // what the page published, weakest first: its place, then its own provider, then what the caller passed
  let place = null
  try { place = getPlaceDetail() } catch { place = null }
  const mine = place && place.path === pathname ? place : null
  const laid = {
    ...(mine ? { symbol: mine.sym, timeframe: mine.tf } : null),
    ...readProvidedContext(),
    ...(extra && typeof extra === 'object' ? extra : null),
  }
  const symbol = symbolOf(laid.symbol)
  if (symbol) ctx.symbol = symbol
  const timeframe = timeframeOf(laid.timeframe)
  if (timeframe) ctx.timeframe = timeframe
  const indicators = namesOf(laid.indicators)
  if (indicators.length) ctx.indicators = indicators
  const board = text(laid.board, 60)
  if (board) ctx.board = board
  const bar = barOf(extra && typeof extra === 'object' ? extra.bar : null)
  if (bar) ctx.bar = bar

  let touch = false
  try { touch = !!win?.matchMedia?.(MQ.coarsePointer)?.matches } catch { touch = false }
  const dpr = Number(win?.devicePixelRatio)
  ctx.screen = {
    w: int(win?.innerWidth),
    h: int(win?.innerHeight),
    dpr: Number.isFinite(dpr) && dpr > 0 ? Math.round(dpr * 100) / 100 : 1,
    touch,
  }

  let build = ''
  try { build = getClientBuildId(typeof document !== 'undefined' ? document : null) } catch { build = '' }
  ctx.build = /^[\w./-]{1,80}$/.test(build) ? build : ''

  let rings = { trail: [], failed: [] }
  try { rings = readTrail() } catch { /* no trail: the report still goes */ }
  ctx.trail = (rings.trail || []).slice(-MAX_TRAIL)
    .map((r) => ({ path: pagePath(r.path), at: int(r.at) })).filter((r) => r.path)
  ctx.failed = (rings.failed || []).slice(-MAX_TRAIL)
    .map((r) => ({ path: requestPath(r.path), status: Math.min(599, int(r.status)), at: int(r.at) })).filter((r) => r.path)
  ctx.crash = laid.crash === true
  // no picture yet: the panel writes the word that is true when Send is pressed (ReportPanel.jsx)
  ctx.shot = 'none'
  return ctx
}

/** "Charts, NVDA, 1D": the page, the symbol and the timeframe, absent parts left out. Pure. */
export function contextLine(ctx) {
  return [ctx?.page?.name, ctx?.symbol, ctx?.timeframe].filter(Boolean).join(', ')
}

/** "4f2a91c8" out of "assets/index-4f2a91c8.js"; the whole file name when it carries no hash. Pure. */
export function buildLabel(build) {
  const file = String(build || '').split('/').pop() || ''
  const m = /-([A-Za-z0-9_]{6,})\.[A-Za-z]+$/.exec(file)
  return m ? m[1] : file.replace(/\.[A-Za-z]+$/, '')
}

/** "2x", "1.25x": how many device pixels one CSS pixel is. */
const ratio = (dpr) => `${Math.round(dpr * 100) / 100}x`

/**
 * Which row of the fold tells the member about each thing a report carries. The keys are the leaves of the context
 * this file builds, then the four the server adds by itself (api/services/report_context.py server_context).
 * ⛔ reportContext.test.js walks every key of a real context against this map and the rows foldRows draws: a key added
 * to the context without a row here fails there. That is what keeps "What we send" the whole of what is sent.
 */
export const ROW_OF = Object.freeze({
  'page.path': 'page',
  'page.name': 'page',
  symbol: 'symbol',
  timeframe: 'timeframe',
  indicators: 'indicators',
  board: 'board',
  // the reported bar (Release 4): one row says all of it, in words
  'bar.v': 'bar',
  'bar.sym': 'bar',
  'bar.tf': 'bar',
  'bar.start': 'bar',
  'bar.o': 'bar',
  'bar.h': 'bar',
  'bar.l': 'bar',
  'bar.c': 'bar',
  'bar.vol': 'bar',
  'bar.forming': 'bar',
  'bar.ha': 'bar',
  'bar.ext': 'bar',
  'bar.style': 'bar',
  'bar.pick': 'bar',
  'screen.w': 'screen',
  'screen.h': 'screen',
  'screen.dpr': 'screen',
  'screen.touch': 'screen',
  build: 'build',
  'trail.path': 'trail',
  'trail.at': 'trail',
  'failed.path': 'failed',
  'failed.status': 'failed',
  'failed.at': 'failed',
  crash: 'crash',
  shot: 'picture',
  // added by the server from the request
  errors_24h: 'failed',
  ua: 'browser',
  plan: 'account',
  client: 'account',
})
/** In the context and telling nothing about the member or their screen: the number of this object's own format. */
export const NOT_SHOWN = Object.freeze(['v'])

/** The Picture row's words: what goes, or why none does. `hidden`: the member's amounts are hidden in it. */
export function pictureWords(shot, hidden = true) {
  if (shot === 'page') return hidden ? PICTURE_VALUES.hidden : PICTURE_VALUES.showing
  return SHOT_WORDS.includes(shot) ? PICTURE_VALUES[shot] : ''
}

/**
 * The fold's rows, from the frozen context: [{ key, label, value, note? }]. A row with nothing to show is left out.
 * Pure given the routes (a recent page is shown by its name).
 * `picture` is the picture as the panel holds it NOW, { shot, hidden } (the context's own word is only where it
 * starts: the picture comes and goes while the panel is open, and the fold says what Send would send).
 * `recording` is the recording the panel holds now, { attached, seconds, hidden }: a row only while there is one.
 */
export function foldRows(ctx, picture = null, recording = null) {
  const c = ctx && typeof ctx === 'object' ? ctx : {}
  const rows = []
  const add = (key, value, note) => { if (value) rows.push(note ? { key, label: FOLD_LABELS[key], value, note } : { key, label: FOLD_LABELS[key], value }) }

  add('page', c.page?.name || c.page?.path || '')
  add('symbol', c.symbol || '')
  add('timeframe', c.timeframe || '')
  add('bar', barFoldValue(c.bar))
  const ind = Array.isArray(c.indicators) ? c.indicators : []
  add('indicators', ind.length > 3 ? `${ind.slice(0, 3).join(', ')}, +${ind.length - 3} more` : ind.join(', '))
  add('board', c.board || '')
  const s = c.screen || {}
  add('screen', s.w && s.h
    ? `${s.w} × ${s.h}${s.dpr && s.dpr !== 1 ? `, ${ratio(s.dpr)}` : ''}${s.touch ? ', touch' : ''}`
    : '')
  add('build', buildLabel(c.build))
  add('browser', BROWSER_VALUE)
  add('account', ACCOUNT_VALUE)

  // every page in the trail goes, each with its time: the newest two by name, then how many more
  const trail = Array.isArray(c.trail) ? c.trail : []
  const names = []
  for (let i = trail.length - 1; i >= 0 && names.length < TRAIL_NAMED; i -= 1) {
    const name = pageNameFor(trail[i].path)
    if (name && !names.includes(name)) names.push(name)
  }
  if (trail.length) {
    const more = trail.length - names.length
    add('trail', [...names, ...(more > 0 && names.length ? [`+${more} more`] : []), WITH_TIMES].join(', '))
  }

  const failed = Array.isArray(c.failed) ? c.failed : []
  add('failed', failedWords(failed.length), ERRORS_NOTE)
  add('crash', c.crash === true ? CRASH_VALUE : '')
  add('picture', pictureWords(picture?.shot || c.shot, picture ? picture.hidden !== false : true))
  add('recording', recording?.attached ? recordingValue(recording.seconds, recording.hidden !== false) : '')
  return rows
}

/** "What we send: Page, symbol, timeframe and 5 more": the first three rows by label, then how many more. Pure. */
export function foldSummary(rows) {
  const list = foldSummaryList(rows)
  return list ? `${FOLD_TITLE}: ${list}` : FOLD_TITLE
}

/** The list alone ("Page, symbol, timeframe and 5 more"), for a layout that draws the title beside it. Pure. */
export function foldSummaryList(rows) {
  const labels = (Array.isArray(rows) ? rows : []).map((r) => String(r?.label || '')).filter(Boolean)
  if (!labels.length) return ''
  const shown = labels.slice(0, 3).map((l, i) => (i === 0 ? l : l.toLowerCase()))
  const rest = labels.length - shown.length
  if (rest > 0) return `${shown.join(', ')} and ${rest} more`
  if (shown.length === 1) return shown[0]
  return `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`
}
