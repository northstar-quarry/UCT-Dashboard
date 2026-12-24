// What a report carries besides the member's words (Release 2 spec E5, D4), and how the panel shows it before
// anything is sent. In the panel's lazy chunk; the Support page's form sends the same object.
//
// ⛔ WHAT THIS READS, AND NOTHING ELSE: the address bar's pathname (never its query or fragment), the page's name
// from the app's own route table, the symbol and timeframe a page PUBLISHED (lib/places.js, feedbackDoor's
// provideReportContext), the window's size, the build id, and the short trail of pages and failed requests
// (lib/reportTrail.js). It never reads a page's DOM, the tab's title, storage, notes, amounts or list names.
// ⛔ EVERY PATH IS REDUCED before it leaves (lib/errorBeacon.js reducePath): a note's id, a share token or a symbol in
// a path becomes ":id". The server cleans it again (api/services/report_context.py).
// ⚠️ The tab's title is NOT a source of the page's name, though the spec listed it: an open note titles the tab with
// the note's own title (NoteEditorPage), and a note's title is a note. The route table names every member page.
import { titleForPath } from '../../surfaces/pageTitle.js'
import { getPlaceDetail, ownPageTitle, pathLabel, tfLabel } from '../../lib/places'
import { getClientBuildId } from '../../lib/buildVersion'
import { reducePath } from '../../lib/errorBeacon'
import { readTrail } from '../../lib/reportTrail'
import { MQ } from '../../styles/breakpoints'
import { readProvidedContext } from '../feedbackDoor'
import { BROWSER_VALUE, ERRORS_NOTE, FOLD_LABELS, FOLD_TITLE, NO_ERRORS } from './reportCopy'

export const CONTEXT_VERSION = 1
const MAX_INDICATORS = 12
const MAX_TRAIL = 8

const text = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')
const int = (v) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n > 0 ? n : 0 }

/** The pathname alone, reduced: "/journal/notebook/8f3a" -> "/journal/notebook/:id". */
function cleanPath(path) {
  const p = String(path || '').split(/[?#]/)[0]
  return p.startsWith('/') ? reducePath(p).slice(0, 200) : ''
}

/** A page's name from the app's own route table, else the path's own words (never an id). Pure given the routes. */
export function pageNameFor(pathname, search = '') {
  const path = String(pathname || '').split(/[?#]/)[0]
  let named = ''
  try {
    // an open note has no route title of its own (its tab carries the NOTE's title): the Notebook's name stands
    named = ownPageTitle(titleForPath(path, search) || '') || ownPageTitle(titleForPath(path, '') || '')
  } catch { named = '' }
  if (named) return named
  const words = cleanPath(path).split('/').filter((s) => s && s !== ':id')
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

/**
 * The context object the server stores with a report (spec D4). Collected ONCE, when the panel opens.
 * `extra` is laid over what the page provided: { symbol?, timeframe?, indicators?, board?, crash? }.
 */
export function collectReportContext(extra = null) {
  const win = typeof window !== 'undefined' ? window : null
  const loc = win?.location
  const pathname = String(loc?.pathname || '')
  const ctx = { v: CONTEXT_VERSION, page: { path: cleanPath(pathname), name: pageNameFor(pathname, String(loc?.search || '')) } }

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
    .map((r) => ({ path: cleanPath(r.path), at: int(r.at) })).filter((r) => r.path)
  ctx.failed = (rings.failed || []).slice(-MAX_TRAIL)
    .map((r) => ({ path: cleanPath(r.path), status: Math.min(599, int(r.status)), at: int(r.at) })).filter((r) => r.path)
  ctx.crash = laid.crash === true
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

const clock = (at) => {
  try { return new Date(at * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) } catch { return '' }
}

/**
 * The fold's rows, from the frozen context: [{ key, label, value, note? }]. A row with nothing to show is left out.
 * Pure given the routes (a recent page is shown by its name).
 */
export function foldRows(ctx) {
  const c = ctx && typeof ctx === 'object' ? ctx : {}
  const rows = []
  const add = (key, value, note) => { if (value) rows.push(note ? { key, label: FOLD_LABELS[key], value, note } : { key, label: FOLD_LABELS[key], value }) }

  add('page', c.page?.name || '')
  add('symbol', c.symbol || '')
  add('timeframe', c.timeframe || '')
  const ind = Array.isArray(c.indicators) ? c.indicators : []
  add('indicators', ind.length > 3 ? `${ind.slice(0, 3).join(', ')}, +${ind.length - 3} more` : ind.join(', '))
  add('board', c.board || '')
  add('screen', c.screen?.w && c.screen?.h ? `${c.screen.w} × ${c.screen.h}` : '')
  add('build', buildLabel(c.build))
  add('browser', BROWSER_VALUE)

  // the pages before this one, newest first, each once, by name
  const names = []
  const trail = Array.isArray(c.trail) ? c.trail : []
  for (let i = trail.length - 1; i >= 0 && names.length < 3; i -= 1) {
    if (i === trail.length - 1 && trail[i].path === c.page?.path) continue
    const name = pageNameFor(trail[i].path)
    if (name && !names.includes(name)) names.push(name)
  }
  add('trail', names.join(', '))

  const failed = Array.isArray(c.failed) ? c.failed : []
  const last = failed[failed.length - 1]
  const when = last ? clock(last.at) : ''
  add('failed', failed.length
    ? `${failed.length} failed request${failed.length === 1 ? '' : 's'}${when ? `, ${when}` : ''}`
    : NO_ERRORS, ERRORS_NOTE)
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
