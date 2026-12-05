// ── DRAWING MENU OPERATIONS: the two menu rows the family did not reach yet ──
//
// Both go through drawingKind (capabilities/drawings.js): the same store writer, read back by id, undone by id.
//   drawing.duplicate        the drawing menu's own Duplicate (ChartDrawingOverlay onDuplicate):
//                            addDrawing({ ...drawing without its id, points: offsetPoints(points), locked: false }).
//                            The copy sits a little below the original (offsetPoints: price −0.5%, or a pane drawing
//                            +0.03 down its pane) so it never lands exactly on top. Undo removes the copy only.
//   drawing.setPositionAlerts  a position drawing's "Alerts" row (FT-032): one bound `line` alert per level, Entry,
//                            Stop, Target or All three, bound as `<drawing>#<point index>` (boundIdFor), each going off
//                            on the side positionLevelDirection gives it — the menu's own rule. Stop and target are
//                            fixed by the position's side; the ENTRY's side comes from where price is now (the chart
//                            uses its last close; the Agent reads the current price, and refuses the entry when it
//                            cannot). Always shown first; Undo removes the alerts unless one already went off.
//
//   drawing.duplicateTo           Ctrl+C on one chart, Ctrl+V on ANOTHER (ChartDrawingOverlay's copy / paste): the source drawing
//                            without its id, unlocked, added through the same store writer to the DESTINATION symbol's
//                            drawings (the target). Its points are kept exactly: a different chart, so nothing to step
//                            off (the UI's paste offset exists so a copy on the SAME chart is not drawn on top). The
//                            destination is the target (named, clicked or asked: the target rails decide, never this
//                            code); the source is `from` (a drawings entry) plus `drawing` (an id) or `kind` (one of its
//                            kind there; several: asked, never picked). Undo removes the copy only; the source is
//                            never written (verifyCopy reads both back).
//
// ⛔ WHAT THE MENU DOES NOT OFFER, THE AGENT DOES NOT DO. A retired type (the 3-point position) has no Duplicate in its
// menu (drawingSettingsSchema RETIRED_ACTIONS: a clone would be a backdoor around the retirement), so it is refused here
// too — and a position's alerts exist only while its three points make a long or a short (positionSide).

import { controlIdsFor, isRetired } from '../../components/chart/drawingSettingsSchema'
import { offsetPoints } from '../../components/chart/drawingGeometry'
import { objectTypeName } from '../../components/chart/drawingObjects'
import { POSITION_LEVELS, anchorsForDrawing, boundIdFor, parseBoundId, positionLevelDirection, positionSide } from '../../components/chart/drawingAlertAnchors'
import { fromChartTime } from '../../components/chart/barTime'
import { quotesFor } from './alert'

const TEMP = 'new:'
const LEVEL_WORDS = Object.freeze({ entry: 0, stop: 1, target: 2 })
export const POSITION_LEVEL_NAMES = Object.freeze(Object.keys(LEVEL_WORDS))
const nameOf = (d) => objectTypeName(d.type).toLowerCase().replace('fibonacci', 'Fibonacci').replace('vwap', 'VWAP')

/** The drawing's menu offers this control (the same table DrawingContextMenu renders from). */
export const menuOffers = (type, id) => controlIdsFor(type).includes(id)


/** The source drawing a copy names, or { why }: `drawing` (an id) wins; else exactly ONE drawing of `kind` on the source. */
export function copySource(src, { drawing, kind }) {
  if (!src || !Array.isArray(src.drawings)) return { why: 'That source chart has no drawings entry — use a ref from the drawings entry.' }
  if (typeof drawing === 'string' && drawing) {
    const d = src.drawings.find(x => x.id === drawing)
    return d ? { d } : { why: `There's no drawing “${drawing}” on ${src.symbol} — use an id from the drawings entry.` }
  }
  if (typeof kind !== 'string' || !kind) return { why: `Which drawing on ${src.symbol} should I copy?` }
  const hits = src.drawings.filter(x => x.type === kind && !x.hidden)
  if (!hits.length) return { why: `There's no ${objectTypeName(kind).toLowerCase()} on ${src.symbol} to copy.` }
  if (hits.length > 1) return { why: `${src.symbol} has ${hits.length} ${objectTypeName(kind).toLowerCase()}s — which one should I copy? `
    + hits.map(x => `${nameOf(x)} (${x.id})`).join(', ') + '.' }
  return { d: hits[0] }
}

/** The body a copy writes: the source drawing without its id, unlocked; its points exactly as they are. */
export const copyBody = (d) => { const { id: _id, ...rest } = d; return { ...JSON.parse(JSON.stringify(rest)), locked: false } }

/**
 * PR4-style VERIFIER READER for drawing.duplicateTo, over the live host after the write: the copy LANDED on the destination
 * (a drawing with the copy's id, type and points on `dest`) and the SOURCE is unchanged (the same drawings, by value, as
 * before the write). → { ok, why }. Never trusts the plan: it reads both entries back.
 */
export function verifyCopy(host, { source, dest, sourceBefore, added }) {
  const read = (ref) => { try { return host?.drawings?.read(ref) || null } catch { return null } }
  const d = read(dest)
  const s = read(source)
  if (!d) return { ok: false, why: 'the destination chart has no drawings to read back' }
  const got = (d.drawings || []).find(x => x.id === added?.id)
  if (!got || got.type !== added?.body?.type || JSON.stringify(got.points) !== JSON.stringify(added?.body?.points)) {
    return { ok: false, why: `the copy is not on ${d.symbol}` }
  }
  if (!s || JSON.stringify(s.drawings) !== JSON.stringify(sourceBefore)) return { ok: false, why: `the source on ${s?.symbol || source} changed` }
  return { ok: true, why: null }
}

export function registerDrawingOps(common, { registerCapability, byId, notFound, boundIds, prepareBound, money, addedBy }) {
  registerCapability({
    ...common,
    name: 'drawing.duplicateTo',
    // #3984: every repeat is intended (a creator / a relative step), so step.duplicate never folds it (validate.py)
    repeatable: true,
    summary: 'Paste ONE drawing onto ANOTHER chart (Ctrl+C on its chart, Ctrl+V on this one): the same drawing, same points, unlocked, on the target chart\'s symbol. The source drawing stays as it is. Undo removes the pasted one only.',
    hints: 'target = the DESTINATION drawings entry (the chart the member named or clicked; never a guess: ask). from = the SOURCE drawings entry. drawing = the source drawing\'s id, or null with kind = its type (trendline, horizontal, …) when the member named the kind; several of that kind there → ask. On the SAME chart use drawing.duplicate.',
    args: { type: 'object', properties: { from: { type: 'string' }, drawing: { type: ['string', 'null'] }, kind: { type: ['string', 'null'] } },
      required: ['from', 'drawing', 'kind'], additionalProperties: false },
    argRefs: { from: 'drawing' },        // `from` names another drawings entry: translated back like a target
    check(st, { from, drawing, kind }, env) {
      if (String(from) === String(st.symbol) || from === env?.target?.ref) return `That drawing is already on ${st.symbol} — copying it there would draw it twice (duplicate it instead).`
      const src = env?.peer?.(from)
      const { d, why } = copySource(src, { drawing, kind })
      if (why) return why
      if (isRetired(d.type)) return `That ${nameOf(d)} is a retired tool — it can't be copied.`
      if (d.hidden) return `That ${nameOf(d)} is hidden — show it first, then copy it.`
      if (!Array.isArray(d.points) || !d.points.length) return `I can't read that ${nameOf(d)}'s points to copy it.`
      return null
    },
    apply(st, { from, drawing, kind }, env) {
      const { d } = copySource(env.peer(from), { drawing, kind })
      return { ...st, n: st.n + 1, drawings: [...st.drawings, { id: `${TEMP}${st.n + 1}`, ...copyBody(d) }] }
    },
    describe(b, a, { from }) {
      const added = addedBy(b, a)
      if (added.length !== 1) return null
      return `Copied the ${nameOf(added[0])} from ${String(from)} to ${a.symbol}: the same points, unlocked — on every chart showing ${a.symbol}`
    },
  })

  registerCapability({
    ...common,
    name: 'drawing.duplicate',
    // #3984: every repeat is intended (a creator / a relative step), so step.duplicate never folds it (validate.py)
    repeatable: true,
    summary: 'Duplicate ONE drawing (its menu\'s Duplicate): an unlocked duplicate drawing just below the original on the same symbol — every chart on that symbol shows it. The duplicate is the drawing "it" means next. Undo removes the duplicate only.',
    hints: 'target = the drawings entry; drawing = its id (the one marked recent for "duplicate it"). Not offered for a hidden drawing (show it first) or a retired tool. To copy a drawing to a DIFFERENT symbol there is no capability — say so.',
    args: { type: 'object', properties: { drawing: { type: 'string' } }, required: ['drawing'], additionalProperties: false },
    check(st, { drawing }) {
      const d = byId(st, drawing)
      if (!d) return notFound(drawing)
      if (isRetired(d.type) || !menuOffers(d.type, 'duplicate')) return `That ${nameOf(d)} can't be duplicated — its menu has no Duplicate.`
      // the copy keeps `hidden`, so it would be a write nobody can see
      if (d.hidden) return `That ${nameOf(d)} is hidden — show it first, then duplicate it.`
      if (!Array.isArray(d.points) || !d.points.length) return `I can't read that ${nameOf(d)}'s points to copy it.`
      return null
    },
    apply(st, { drawing }) {
      const { id: _id, ...rest } = byId(st, drawing)
      const copy = { id: `${TEMP}${st.n + 1}`, ...rest, points: offsetPoints(rest.points), locked: false }
      return { ...st, n: st.n + 1, drawings: [...st.drawings, copy] }
    },
    describe(b, a, { drawing }) {
      const added = addedBy(b, a)
      const o = byId(b, drawing)
      if (added.length !== 1 || !o) return null
      const where = (o.points || []).some(p => p?.paneRelY != null) ? 'just below it in its pane' : 'just below it (0.5% lower)'
      return `Duplicated the ${nameOf(o)} on ${a.symbol}: the copy sits ${where}, unlocked — on every chart showing ${a.symbol}`
    },
  })

  // ── a position's three level alerts ──
  // the price the ENTRY's side is read from, per symbol; the alert book for what is already bound
  const prepare = async (ops) => {
    const syms = [...new Set(ops.map(o => String(o?.target || '').toUpperCase()).filter(s => /^[A-Z][A-Z0-9.\-^]{0,14}$/.test(s)))]
    const [bound, quotes] = await Promise.all([prepareBound(), quotesFor(syms).catch(() => ({}))])
    return { ...bound, positionQuotes: quotes || {} }
  }
  const levelOf = (w) => (typeof w === 'string' ? LEVEL_WORDS[w.trim().toLowerCase()] : undefined)
  const plan = (st, { drawing, levels }, env) => {
    const d = byId(st, drawing)
    if (!d) return { why: notFound(drawing) }
    if (!menuOffers(d.type, 'positionAlerts')) return { why: `That ${nameOf(d)} isn't a position — it has no entry, stop or target; an alert on the line itself is a different request.` }
    const side = positionSide(d)
    if (!side) return { why: `That position's points don't make a long or a short (target, entry, stop in order), so it has no alerts.` }
    const want = Array.isArray(levels) ? levels : []
    if (!want.length) return { why: 'Which alert: entry, stop, target, or all three?' }
    const idx = []
    for (const w of want) {
      const i = levelOf(w)
      if (i === undefined) return { why: `“${w}” isn't a level of a position — its levels are entry, stop and target.` }
      if (!idx.includes(i)) idx.push(i)
    }
    if (!boundIds(env)) return { why: 'I couldn\'t read your alerts, so I set nothing.' }
    const all = want.length === 3 && idx.length === 3
    const rows = (env?.boundAlerts || []).filter(r => r.active)
    const has = (i) => rows.some(r => { const p = parseBoundId(r.drawingId); return p.drawingId === d.id && p.level === i })
    const sym = String(st.symbol).toUpperCase()
    const last = env?.positionQuotes?.[sym]
    const creates = [], skipped = []
    for (const i of idx.sort()) {
      const label = POSITION_LEVELS[i].key
      if (has(i)) {
        // "All three" in the menu sets only the bells not already on; one named level that is already on is said
        if (all) { skipped.push(label); continue }
        return { why: `That position already has an active ${label} alert.` }
      }
      if (i === 0 && !Number.isFinite(last)) return { why: `I couldn't read ${sym}'s current price, and the entry alert's side comes from it — set the entry alert on the chart${idx.length > 1 ? ', or ask me for the stop and target alone' : ''}.` }
      const direction = positionLevelDirection(d, i, i === 0 ? last : null)
      const geom = anchorsForDrawing(d, { tf: st.tf, etOffset: fromChartTime, level: i })
      if (!direction || !geom) return { why: `I can't read that position's ${label} to set an alert on it.` }
      creates.push({ sym, price: geom.target_price, direction, label, body: { sym: st.symbol, direction, ...geom, drawing_id: boundIdFor(d.id, i) } })
    }
    if (!creates.length) return { why: 'That position already has all three alerts.' }
    return { d, side, creates, skipped }
  }
  registerCapability({
    ...common,
    name: 'drawing.setPositionAlerts',
    risk: 'confirm',
    summary: 'Set a POSITION drawing\'s alerts (its menu\'s Alerts row): entry, stop, target, or all three. Each is an alert bound to that level, going off on the side the menu gives it (stop = the losing side, target = the winning side, entry = toward the entry from the current price). Always shown first; Undo removes them unless one already went off.',
    hints: 'target = the drawings entry; drawing = the position\'s id; levels = any of "entry", "stop", "target" ("all three" / "all its alerts" = all three). The side is the position\'s own — never ask the member. A line, ray or Fibonacci is drawing.setAlert.',
    args: { type: 'object', properties: {
      drawing: { type: 'string' },
      levels: { type: 'array', items: { type: 'string', enum: POSITION_LEVEL_NAMES } },
    }, required: ['drawing', 'levels'], additionalProperties: false },
    prepare,
    check(st, args, env) { return plan(st, args, env).why || null },
    apply(st, args, env) {
      const p = plan(st, args, env)
      return { ...st, alerts: [...st.alerts, ...p.creates.map(c => ({ sym: c.sym, price: c.price, direction: c.direction, body: c.body }))] }
    },
    describe(b, a, args, env) {
      if (a.alerts.length <= b.alerts.length) return null
      const p = plan(b, args, env)
      if (p.why) return null
      const each = p.creates.map(c => `${c.label} ${money(c.price)} (${c.direction === 'above' ? 'at or above' : 'at or below'})`).join(', ')
      const skip = p.skipped.length ? ` · ${p.skipped.join(' and ')} already had one` : ''
      return `Alerts on the ${p.side} position on ${a.symbol}: ${each} — each goes off once, checked while the market is open, and follows its level if you move the position${skip}`
    },
  })
}
