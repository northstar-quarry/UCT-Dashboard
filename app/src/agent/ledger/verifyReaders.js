// ── M1 PR4 · PER-TARGET-KIND READERS for execution verification (design §1.5; AUDIT criterion E) ─────────────────────
//
// A reader turns ONE target snapshot into named ASPECTS — what a step's intended effect is measured in:
//   symbol · timeframe · indicators (instance id → its JSON) · paneOrder · paneHeight · look (the rest of the stored settings)
//   chartCount · tickers (widget id → the chart's ticker) · widgets (widget id → its JSON)
// The verifier (verify.js) projects the target BEFORE the commit, right AFTER it (commitPlan's own read-back), and again at
// the END of the row. What the commit changed is the step's effect; at the end that effect must still be there.
//   keyed aspects (an object map) are compared per key the commit touched: an indicator the step ADDED must still be
//   present, one it REMOVED still absent, one it CHANGED still as it left it. Other keys may move freely (another step).
//   scalar aspects are compared whole, and only when the commit changed them.
// A kind with NO reader here is reported "done (not verified)" and counted — never as verified.
//
// Pure reads of snapshots the kinds already return (kind.read / kind.list): no network, no host call of their own, no
// member words, no market value ever leaves this module (aspect NAMES only reach a report; values stay in memory).

const json = (v) => { try { return JSON.stringify(v ?? null) } catch { return null } }

// indicator-owned keys of a chart's settings (the look is the rest)
const PANE_KEYS = ['indicatorInstances', 'paneOrder', 'paneSizes']

function instancesOf(cs) {
  const out = {}
  for (const i of [].concat(cs?.indicatorInstances || [])) {
    if (!i || typeof i !== 'object' || i.deleted || i.instanceId == null) continue
    out[String(i.instanceId)] = json(i)
  }
  return out
}
// keyed per top-level settings key: a step's look effect is the keys IT changed (a later step re-storing the blob with other
// keys normalised does not break it; one rewriting the same key supersedes it)
function lookOf(stored) {
  if (!stored || typeof stored !== 'object') return {}            // nothing stored: no keys (a map, never the scalar sentinel)
  const out = {}
  for (const [k, v] of Object.entries(stored)) if (!PANE_KEYS.includes(k)) out[k] = json(v)
  return out
}
const settingsAspects = (snap) => ({
  indicators: instancesOf(snap?.cs),
  paneOrder: json(snap?.cs?.paneOrder ?? null),
  paneHeight: json(snap?.cs?.paneSizes ?? null),
})

/** chart: one chart widget (capabilities/chart.js chartKind). */
const chart = {
  aspects: (snap) => (snap ? {
    symbol: String(snap.symbol ?? '').toUpperCase(),
    timeframe: String(snap.tf ?? ''),
    ...settingsAspects(snap),
    look: lookOf(snap.stored),
  } : null),
  refOf: (snap) => (snap?.ref != null ? String(snap.ref) : null),
  // the snapshot read under `ref` is that chart (a host whose ref map moved returns another chart's state under it)
  identity: (snap, ref) => snap?.ref == null || String(snap.ref) === String(ref),
  // a linked chart moves with its group's ticker by design (handleAddWidget link groups): not a stray write
  shares: (target, other, aspect) => aspect === 'symbol' && !!target?.group && target.group !== 'N' && target.group === other?.group,
}

/** indicatorEdits: a chart's indicators through the Indicators interface (its `landed` is the interface's own confirm). */
const indicatorEdits = {
  aspects: (snap) => (snap ? settingsAspects(snap) : null),
  refOf: (snap) => (snap?.ref != null ? String(snap.ref) : snap?.chartRef != null ? `ixe:${snap.chartRef}` : null),
  identity: (snap, ref) => {
    const want = String(ref).startsWith('ixe:') ? String(ref).slice(4) : String(ref)
    return snap?.chartRef == null || String(snap.chartRef) === want
  },
  shares: () => false,
}

/** board: the chart board's widgets (capabilities/board.js boardKind): chart count, each chart's ticker, the widgets. */
const board = {
  aspects: (snap) => {
    if (!snap) return null
    const raw = Array.isArray(snap.raw) ? snap.raw : []
    const charts = snap.charts && typeof snap.charts === 'object' ? snap.charts : {}
    const tickers = {}
    for (const [id, c] of Object.entries(charts)) tickers[String(id)] = String(c?.symbol ?? '').toUpperCase()
    const widgets = {}
    // a widget's place, link and own options — a chart's settings / timeframe are the CHART kind's aspects, not the board's
    for (const w of raw) {
      if (!w || w.id == null) continue
      const { settings, tf, ...opts } = w.opts || {}         // eslint-disable-line no-unused-vars
      widgets[String(w.id)] = json({ type: w.type, x: w.x, y: w.y, w: w.w, h: w.h, color: w.color ?? null, opts })
    }
    return { chartCount: String(raw.filter(w => w?.type === 'chart').length), tickers, widgets, theme: json(snap.layoutTheme ?? null) }
  },
  refOf: () => 'board',
  identity: () => true,
  shares: () => false,
}

/** workspace: the widgets on the board (capabilities/workspace.js — a new chart, a widget closed): chart count, widget set. */
const workspace = {
  aspects: (snap) => {
    if (!snap) return null
    const ws = Array.isArray(snap.widgets) ? snap.widgets : []
    const widgets = {}
    for (const w of ws) if (w && w.id != null) widgets[String(w.id)] = String(w.type ?? '')
    return { chartCount: String(ws.filter(w => w?.type === 'chart').length), widgets }
  },
  refOf: () => 'workspace',
  identity: () => true,
  shares: () => false,
}

/** drawing: one SYMBOL's drawings (capabilities/drawings.js drawingKind — the drawings store, in this tab): each drawing by id,
 *  and the symbol's drawing defaults. A drawing the step ADDED must still be there, one it REMOVED still gone, one it CHANGED
 *  still as it left it. */
const drawing = {
  aspects: (snap) => {
    if (!snap) return null
    const drawings = {}
    for (const d of Array.isArray(snap.drawings) ? snap.drawings : []) if (d && d.id != null) drawings[String(d.id)] = json(d)
    return { drawings, defaults: json(snap.defaults ?? null) }
  },
  refOf: (snap) => (snap?.ref != null ? String(snap.ref) : snap?.symbol != null ? String(snap.symbol) : null),
  identity: (snap, ref) => String(snap?.ref ?? snap?.symbol ?? '') === String(ref),
  shares: () => false,
}

/** watchlist: one saved list (capabilities/watchlist.js watchlistKind — the host's list snapshot, no request): its name, each
 *  item by id (ticker and note) and the order. */
const watchlist = {
  aspects: (snap) => {
    if (!snap) return null
    const items = {}
    for (const i of Array.isArray(snap.items) ? snap.items : []) if (i && i.id != null) items[String(i.id)] = json({ sym: String(i.sym ?? '').toUpperCase(), notes: i.notes ?? '' })
    return { name: String(snap.name ?? ''), items, order: json((snap.items || []).map(i => String(i?.sym ?? '').toUpperCase())) }
  },
  refOf: (snap) => (snap?.ref != null ? String(snap.ref) : null),
  identity: (snap, ref) => snap?.ref == null || String(snap.ref) === String(ref),
  shares: () => false,
}

/** indicatorDrafts: one indicator draft in THIS tab (capabilities/indicatorAuthoring.js — the authoring store, no request): its
 *  revision, name, dirty flag and read-back lines. The "new draft" placeholder target has nothing to read (a draft it creates
 *  gets a ref of its own), and the kind's `landed` is always true — so such a step is "done (not verified)", never verified. */
const indicatorDrafts = {
  aspects: (snap) => {
    if (!snap) return null
    const st = snap.status
    if (!st || snap.new) return {}
    return { draft: { [String(snap.ref)]: json({ revision: st.revision ?? null, name: st.name ?? null, dirty: !!st.dirty, lines: Array.isArray(st.lines) ? st.lines : [] }) } }
  },
  refOf: (snap) => (snap?.ref != null ? String(snap.ref) : null),
  identity: (snap, ref) => snap?.ref == null || String(snap.ref) === String(ref),
  shares: () => false,
  trivialLanded: true,
}

/** The readers, by target kind name. A kind absent here has no postcondition reader ("done (not verified)").
 *  `trivialLanded`: the kind's own landed() is always true — a landing whose effect no aspect shows is NOT verified. */
export const READERS = Object.freeze({ chart, indicatorEdits: { ...indicatorEdits, trivialLanded: true }, board, workspace, drawing, watchlist, indicatorDrafts })
export const READER_KINDS = Object.freeze(Object.keys(READERS))
/** The aspect names a report may carry (content-free enums). */
export const ASPECTS = Object.freeze(['symbol', 'timeframe', 'indicators', 'paneOrder', 'paneHeight', 'look', 'chartCount', 'tickers', 'widgets', 'theme',
  'drawings', 'defaults', 'name', 'items', 'order', 'draft'])

const isMap = (v) => v != null && typeof v === 'object'

/**
 * What one commit changed, between two projections: { aspect: true (scalar) | { key: after-json | null (removed) } }.
 * `before` null (a target created by this request): every aspect of `after` is the effect.
 */
export function effectOf(before, after) {
  const out = {}
  if (!after) return out
  for (const [a, v] of Object.entries(after)) {
    const b = before ? before[a] : undefined
    if (isMap(v)) {
      const keys = {}
      const bm = isMap(b) ? b : {}
      for (const k of new Set([...Object.keys(bm), ...Object.keys(v)])) {
        if (bm[k] !== v[k]) keys[k] = Object.hasOwn(v, k) ? v[k] : null
      }
      if (Object.keys(keys).length) out[a] = keys
    } else if (before == null || b !== v) out[a] = { '': v }
  }
  return out
}

/** The aspects of `effect` that no longer hold in `now` → aspect names (content-free). */
export function brokenAspects(effect, now) {
  const broken = []
  for (const [a, keys] of Object.entries(effect || {})) {
    const cur = now ? now[a] : undefined
    let ok = true
    for (const [k, want] of Object.entries(keys)) {
      const have = k === '' ? cur : (isMap(cur) ? (Object.hasOwn(cur, k) ? cur[k] : null) : null)
      if (have !== want) { ok = false; break }
    }
    if (!ok) broken.push(a)
  }
  return broken
}

/** Whether two effects touch a common aspect key (a later step changed what an earlier one did). */
export function overlaps(e1, e2) {
  for (const [a, keys] of Object.entries(e1 || {})) {
    const k2 = e2?.[a]
    if (!k2) continue
    for (const k of Object.keys(keys)) if (Object.hasOwn(k2, k)) return true
  }
  return false
}
