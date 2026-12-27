// A Terminal board as a member shares it with the community. Pure; tests in sharedBoard.test.js.
//
//   toShared(layout)            { v: 3, count, arr, panels: [{ code, args?, view? }] }, or null when nothing on it can be shared
//   fromShared(layout, shared)  an ordinary board to open, or null; a panel this account or this release cannot show is left out
//
// ⛔ WHAT NEVER LEAVES (the owner's rule, 2026-12-27: layouts, columns and filters only): a stock, a watchlist, a position, a note, a
// member's own table, words they typed. An argument leaves only when its kind is a SETTING: a stock (`symbol`) and free words (a
// `rest` argument) are dropped, and so is every argument of TABLE (the name of a saved screen) and ASK (a question).
// The server's own check of the same shape: api/services/terminal_shared_board.py.
import { BY_CODE, canonicalCode, flagOn } from './functions'
import { ARG_KINDS } from './args'
import { URL_OWNING_PANELS, panelNameFor } from './panels'
import { arrangementOf, setArrangement } from './boardLayout'
import { PANEL_COUNTS, newPanelId, normalizeLayout, normalizeView } from './boardModel'

export const SHARED_VERSION = 3
export const NAME_MAX = 40
const NO_ARGS = new Set(['TABLE', 'ASK', 'WHO'])
/** Argument kinds that name something of the member's, or a stock. sharedBoard.test.js names every OTHER kind, so a new one fails
 *  there until someone has said which side it is on. */
export const PRIVATE_KINDS = new Set(['symbol', 'alertPrice', 'watchlistPick', 'mine', 'journalAccount', 'savedTable', 'callQuery', 'fundPeers', 'metrPeers'])
const ARG_RE = /^[A-Z0-9][A-Z0-9%.+-]{0,15}$/
const WORD_RE = /^[A-Za-z0-9_.%+-]{1,24}$/

const variantOf = (code) => BY_CODE[code]?.ticker || BY_CODE[code]?.market || null

/** The arguments of one panel that are settings, as typed. */
export function settingArgs(code, args) {
  if (NO_ARGS.has(code)) return []
  const specs = [BY_CODE[code]?.ticker, BY_CODE[code]?.market].flatMap((v) => v?.args || [])
  return (args || []).map((a) => String(a).toUpperCase()).filter((a) => {
    if (!ARG_RE.test(a)) return false
    const spec = specs.find((s) => ARG_KINDS[s.kind]?.parse(a, {}) != null)
    return !!spec && !spec.rest && !PRIVATE_KINDS.has(spec.kind)
  }).slice(0, 6)
}

function settingView(view) {
  const v = normalizeView(view)
  if (!v) return null
  const out = {}
  if (v.sort) out.sort = v.sort
  if (v.cols?.hidden.length) out.cols = v.cols
  const f = Object.entries(v.filters || {}).filter(([, x]) => typeof x !== 'string' || WORD_RE.test(x))
  if (f.length) out.filters = Object.fromEntries(f)
  return Object.keys(out).length ? out : null
}

export function toShared(layout) {
  const l = normalizeLayout(layout)
  const panels = l.panels.slice(0, l.count)
  if (!PANEL_COUNTS.includes(l.count) || panels.length !== l.count || panels.some((p) => !BY_CODE[p.code])) return null
  return {
    v: SHARED_VERSION,
    count: l.count,
    arr: arrangementOf(l).id,
    panels: panels.map((p) => {
      const args = settingArgs(p.code, p.args)
      const view = settingView(p.view)
      return { code: p.code, ...(args.length ? { args } : {}), ...(view ? { view } : {}) }
    }),
  }
}

/** Can this account open this code in a panel of a shared board? `taken`: a panel that writes the address bar is already on it (the
 *  shell keeps one). */
function opens(code, auth, taken) {
  const c = canonicalCode(code)
  const v = c ? variantOf(c) : null
  const panel = v ? panelNameFor(v) : null
  if (!panel || v.door || v.leavesTerminal || (taken && URL_OWNING_PANELS.has(panel)) || (auth && v.flag && !flagOn(auth, v.flag))) return null
  return c
}

export function fromShared(layout, shared, auth = null) {
  if (shared?.v !== SHARED_VERSION || !Array.isArray(shared.panels)) return null
  const cur = normalizeLayout(layout)
  const panels = []
  let left = 0
  for (const p of shared.panels.slice(0, 8)) {
    const taken = panels.some((x) => URL_OWNING_PANELS.has(panelNameFor(variantOf(x.code))))
    const code = typeof p?.code === 'string' ? opens(p.code, auth, taken) : null
    if (!code) { left += 1; continue }
    const view = settingView(p.view)
    panels.push({ id: newPanelId(panels), code, channel: cur.activeChannel, sym: null, args: settingArgs(code, p.args), ...(view ? { view } : {}) })
  }
  if (!panels.length) return null
  const count = PANEL_COUNTS.filter((n) => n <= panels.length).at(-1)
  const next = normalizeLayout({ ...cur, count, focus: 0, closed: [], panels: panels.slice(0, count), channels: cur.channels })
  return { board: count === shared.count ? setArrangement(next, shared.arr) : next, left: left + panels.length - count }
}

/** What a shared board shows, in plain names, for the list: "Price chart, Options flow and 2 more". */
export function sharedWords(shared, nameOf) {
  const names = (shared?.panels || []).map((p) => nameOf(p.code)).filter(Boolean)
  const head = names.slice(0, 4).join(', ')
  return names.length > 4 ? `${head} and ${names.length - 4} more` : head
}
