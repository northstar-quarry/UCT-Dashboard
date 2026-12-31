// app/src/components/chart/engine/objectLayer.js
//
// ─── ⭐⭐ C3B — THE LAYER THAT PUTS OBJECTS ON A REAL CHART ──────────────────
//
// One canvas per indicator instance, sitting over the chart, redrawn from the
// generic render state. The painter (`objectCanvas.js`) is pure; this is the
// thin, boring part that owns a DOM node and a repaint schedule.
//
// ⛔⛔ IT DRAWS ONLY WHEN THE CHART HAS MOVED OR THE STATE HAS CHANGED. A
// repaint on every animation frame, forever, is a background CPU cost on a page
// that already runs a live feed — and this repo has an incident for exactly that
// shape. The trigger is a cheap signature of the visible range plus the state's
// own identity, so a still chart costs one comparison per frame and nothing else.
//
// ⛔ AND IT REMOVES ITS OWN NODE. An indicator that is toggled off must take its
// drawings with it: `clear()` detaches the canvas and cancels the frame. A layer
// that only stopped drawing would leave the last picture frozen over the chart,
// which reads as "the indicator is still on" and is the ghost-state defect the
// binder's own release path exists to prevent.
//
// ⚠️ EVERY CHART CAPABILITY IS INJECTED, exactly as `createSeriesMarkers` is for
// C3A's markers: the container, the two coordinate functions and the frame
// scheduler. A host that cannot provide them gets no drawings and no error —
// the columns, the legend and the scan are untouched.
import { paintObjects, layoutTables, TABLE_ANCHORS, TABLE_MARGIN as TABLE_MARGIN_EDGE } from './objectCanvas'
import { splitOverlay } from './objectPriceMap.js'
import { splitPorted, drawsUnder } from './portedUnderlay.js'
import { AUTO_POSITION, BESIDE, cornerFor, nudgeClear } from './objectTableCorner.js'
import { foldTall } from './objectTableFold.js'
import { anchorStyle, nameTable, tightenTable, renderTables, fitFactor, applyFit, TABLES_FIT } from './objectTableDom'
import { setPaneScaled } from './paneFitNotice'
import { publishTableRead } from './tableReads.js'
import { registerTableLayer, restackTables, TABLE_STACK_GAP } from './objectTableStack'

const noop = () => {}

/** ⭐ THE PHONE TIER, from the one place the app defines it (`breakpoints.js`
 *  BP.phone = 640). R-R applies at this tier and no other. */
const PHONE_MAX = 640

/** Both side margins the adapter reserves — `TABLE_MARGIN` on each side. */
const TABLE_MARGIN_TOTAL = 16

/** Two paints of one state, reported as one. */
function sumOfPaints(a, b) {
  const add = (x, y) => Object.fromEntries([...new Set([...Object.keys(x || {}), ...Object.keys(y || {})])].map((k) => [k, ((x || {})[k] || 0) + ((y || {})[k] || 0)]))
  const box = a.bbox && b.bbox ? { x0: Math.min(a.bbox.x0, b.bbox.x0), y0: Math.min(a.bbox.y0, b.bbox.y0), x1: Math.max(a.bbox.x1, b.bbox.x1), y1: Math.max(a.bbox.y1, b.bbox.y1) } : a.bbox || b.bbox
  return { ...a, inPane: add(a.inPane, b.inPane), drawn: add(a.drawn, b.drawn), skipped: add(a.skipped, b.skipped), bbox: box,
    ...(a.labelOverflowRight || b.labelOverflowRight ? { labelOverflowRight: Math.max(a.labelOverflowRight || 0, b.labelOverflowRight || 0) } : {}) }
}

/** A paint made in a pane's own pixels, its box in the container's. */
const inContainer = (s, band) => (s.bbox && band && band.top
  ? { ...s, bbox: { ...s.bbox, y0: Math.round(s.bbox.y0 + band.top), y1: Math.round(s.bbox.y1 + band.top) } } : s)
/** What a paint under the candles changes in this layer's report. */
const paintReport = (s) => (s ? `${Object.values(s.drawn)}/${Object.values(s.skipped)}/${s.labelOverflowRight || 0}` : '')

/**
 * @param {object} host
 * @param {HTMLElement} host.container       the element the canvas is appended to
 * @param {()=>({timeToX:Function, priceToY:Function})} host.mapping
 * @param {(cb:Function)=>number} [host.raf]
 * @param {(id:number)=>void} [host.cancel]
 * @param {Document} [host.doc]
 */
export function createObjectLayer(host) {
  const container = host && host.container
  const mapping = host && host.mapping
  if (!container || typeof mapping !== 'function') return null
  const doc = (host.doc || (typeof document !== 'undefined' ? document : null))
  if (!doc || typeof doc.createElement !== 'function') return null
  const raf = host.raf || ((cb) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(cb) : 0))
  const cancel = host.cancel || ((id) => { if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id) })

  const canvas = doc.createElement('canvas')
  // ⭐⭐ C3B-CLOSE — THE PRODUCT'S OWN ANSWER TO "DID IT PAINT".
  //
  // ⛔ A CANVAS COUNT CANNOT SAY YES. The C0 journey already learned this the
  // hard way: `querySelectorAll('canvas').length` read 75 before an import and
  // 75 after, because the workspace owns every one of them — a gate that cannot
  // fail. So the layer stamps what the PAINTER returned, after each paint, and
  // an observer can read three independent facts off the DOM:
  //   * this canvas belongs to an object layer, and to WHICH instance;
  //   * how many objects of each family the painter DREW;
  //   * how many it SKIPPED for a coordinate it could not place.
  // ⚠️ Even that is our own counter. The strongest evidence is the canvas's own
  // PIXELS, which an observer can read directly — this attribute exists so the
  // observer can find the right canvas, not so it can be believed instead.
  if (canvas.setAttribute) {
    canvas.setAttribute('data-uct-object-layer', String((host.instanceId) || '1'))
    canvas.setAttribute('data-uct-objects-drawn', '')
  }
  canvas.style.position = 'absolute'
  canvas.style.inset = '0'
  canvas.style.pointerEvents = 'none'
  canvas.style.zIndex = '3'
  container.appendChild(canvas)

  // ⭐⭐ R2 STEP 6 — THE TABLE LAYER IS DOM, AND IT IS A SIBLING, NOT A SECOND
  // SCHEDULE. One node, over the canvas, holding a real `<table>` per table the
  // state describes.
  //
  // ⛔ IT IS NOT DRIVEN BY `draw()` AND MUST NOT BE. A table is anchored to the
  // PANE, so panning, zooming and resizing the chart change nothing about where
  // it goes — nine CSS corners already put it there and keep it there. Hanging
  // it off the repaint loop would rebuild it sixty times a second to produce the
  // identical DOM, and the cost of that on a page already running a live feed is
  // the incident this file's own header warns about.
  const tableRoot = doc.createElement('div')
  if (tableRoot.setAttribute) {
    tableRoot.setAttribute('data-uct-table-layer', String((host.instanceId) || '1'))
    tableRoot.setAttribute('data-uct-tables-drawn', '')
  }
  tableRoot.style.position = 'absolute'
  // ⛔⛔ THE INSET IS THE HOST'S CHROME, AND ONLY THE TABLE LAYER GETS IT. Lines,
  // labels and boxes live in price/time and must keep the canvas's exact
  // coordinate space; a table is anchored to a CORNER, and the corner a member
  // means is the one they can SEE. On this chart a drawing toolbar floats over
  // the container's top 30px at `z-index: 5`, so `top_left` and `top_right`
  // landed underneath it — drawn, correct, and invisible.
  // ⭐ The HOST supplies the number (`ChartToolbar.CHART_TOOLBAR_FOOTPRINT_PX`)
  // because the host owns the chrome; the adapter still measures nothing.
  const ins = (host && host.insets) || {}
  const px = (v) => `${Math.max(0, Math.round(Number(v) || 0))}px`
  tableRoot.style.top = px(ins.top)
  tableRoot.style.right = px(ins.right)
  tableRoot.style.bottom = px(ins.bottom)
  tableRoot.style.left = px(ins.left)
  tableRoot.style.pointerEvents = 'none'
  // ⭐ ABOVE THE CANVAS. The z-order manifest's rule is that a plot can never
  // appear on top of a table; the drawings layer is `3`, so the dashboard is `4`.
  tableRoot.style.zIndex = '4'
  // a Pine table's `width` and `height` are per cent of its pane (`pineTable.js`, `cqw` / `cqh`)
  tableRoot.style.containerType = 'size'
  container.appendChild(tableRoot)
  // ⭐ TABLES THAT SHARE A CORNER STACK (objectTableStack.js) — across every layer
  // on this chart, grouped by the pane this layer's tables are anchored in.
  let paneKey = ''
  let lastPane = null
  const unregisterTables = registerTableLayer(container, { root: tableRoot, paneKey: () => paneKey })
  /** The tallest corner stack of THIS layer's own tables, in px (0 = none / unmeasurable). */
  const ownStackHeight = () => {
    if (typeof tableRoot.querySelectorAll !== 'function') return 0
    const byPos = new Map()
    for (const el of tableRoot.querySelectorAll('[data-uct-object-table]')) {
      let hgt = 0
      try { const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null; hgt = (r && r.height) || 0 } catch { hgt = 0 }
      hgt = hgt || Number(el.offsetHeight) || 0
      const pos = (el.getAttribute && el.getAttribute('data-uct-table-position')) || 'top_right'
      byPos.set(pos, (byPos.get(pos) || 0) + hgt + (byPos.has(pos) ? TABLE_STACK_GAP : 0))
    }
    return Math.max(0, ...byPos.values())
  }

  let state = null
  // (2026-12-22) a pasted Deepvue indicator's drawings, under the candles (`portedUnderlay.js`): what the canvas keeps,
  // what hangs under, and the primitives it hangs on (none attached: the canvas draws everything, as it always did)
  let onCanvas = null
  let ported = null
  const under = { own: null, over: null }
  let reported = ''
  const underReport = () => `${paintReport(under.own && under.own.stats())}|${paintReport(under.over && under.over.stats())}`
  const release = (k) => { if (under[k]) { under[k].release(); under[k] = null } }
  const releasePorted = () => { release('own'); release('over') }
  let dead = false
  let frame = 0
  let lastSig = ''
  let stats = { drawn: {}, skipped: {} }
  let tables = []
  let tableStats = { tables: 0, cells: 0, skipped: 0 }
  let lastRightInset = null

  /** ⚰️ (2026-12-12) NO STATE IS AN EMPTY CANVAS, not the last picture. Nothing wiped it, so after a symbol switch the
   *  previous stock's lines stood over the new stock's candles for as long as the script took to run. */
  const wipe = () => {
    const ctx = canvas.getContext ? canvas.getContext('2d') : null
    if (!ctx || !ctx.clearRect) return
    if (ctx.setTransform) ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    if (canvas.setAttribute) canvas.setAttribute('data-uct-objects-drawn', '')
  }

  // ⭐⭐ (2026-12-12) A TABLE NOBODY PLACED TAKES THE CORNER THAT HIDES LEAST (`objectTableCorner.js`): chosen when it is first
  // drawn and again once a pan or zoom has settled, never on the frames in between.
  let lastFit = null
  let lastFold = null
  let corner = null
  let besideX = null
  let labelBoxes = []               // where the newest paint wrote its labels (`objectCanvas.js`, `onLabelBox`)
  const placeStyle = (p) => (p === BESIDE ? { ...anchorStyle(TABLE_ANCHORS.top_left), left: `${Math.round(besideX || 0)}px` } : anchorStyle(TABLE_ANCHORS[p]))
  let settle = 0
  const placeAuto = (map, pane, w, h) => {
    if (typeof map.tableRoom !== 'function') return
    const el = typeof tableRoot.querySelectorAll === 'function' ? tableRoot.querySelector('[data-uct-table-auto]') : null
    const size = el ? { w: el.offsetWidth, h: el.offsetHeight } : null
    if (!size || !size.w || !size.h) return
    const top = pane ? Math.max(pane.top, Number(ins.top) || 0) : Number(ins.top) || 0
    const area = { left: 0, top, right: w - (lastRightInset || 0), bottom: pane ? pane.top + pane.height : h }
    let next = corner
    let room = null
    try { room = map.tableRoom(pane === map.pane); next = cornerFor({ size, area, current: corner, margin: TABLE_MARGIN_EDGE, labels: labelBoxes, ...room }) } catch { return }
    if (next === corner && next !== BESIDE) return
    corner = next
    besideX = room.beside
    for (const t of tableRoot.querySelectorAll('[data-uct-table-auto]')) {
      for (const k of ['left', 'right', 'top', 'bottom', 'transform']) t.style[k] = ''
      Object.assign(t.style, placeStyle(corner))
      t.setAttribute('data-uct-table-position', corner)
    }
  }
  // ⭐⭐ (2026-12-19, dev asks M031, J028, M017: "a bottom-left table is drawn over the chart's own range buttons, so the label
  // of its last row is overlapped") A TABLE AT A NAMED POSITION KEEPS ITS CORNER AND STEPS CLEAR OF THE CHART'S OWN CONTROLS
  // (`objectTableCorner.js::nudgeClear`): above the lookback buttons, below the legend. ⛔ Never to another corner, and never
  // a table nobody placed (that one chooses its corner, above). Every table of this layer at one position moves by the
  // same distance, so a stack stays a stack. The distance is a MARGIN: `top` / `bottom` are the stack's
  // (`objectTableStack.js`) and `transform` is the phone fit's (`applyFit`), and a margin composes with both.
  // ⛔ Worked out when the tables are rebuilt or the plot changes size or pane, never on the frames in between.
  let nudgeKey = null
  const nudges = new Map()
  const namedTables = () => {
    const at = new Map()
    if (typeof tableRoot.querySelectorAll !== 'function') return at
    for (const t of tableRoot.querySelectorAll('[data-uct-object-table]')) {
      if (!t.getAttribute || t.getAttribute('data-uct-table-auto') !== null) continue
      const p = t.getAttribute('data-uct-table-position') || 'top_right'
      at.set(p, [...(at.get(p) || []), t])
    }
    return at
  }
  /** Writes the distance each named position has. A table just rebuilt has none, and takes back the one its position had. */
  const nudgeNamed = (at) => {
    for (const [p, group] of at) {
      const dy = nudges.get(p) || 0
      for (const t of group) {
        if (!t.style || !t.setAttribute) continue
        const want = { marginTop: `${Math.max(0, dy)}px`, marginBottom: `${Math.max(0, -dy)}px` }
        for (const k of Object.keys(want)) if (t.style[k] !== want[k]) t.style[k] = want[k]
        if (dy) t.setAttribute('data-uct-table-nudged', String(dy))
        else if (t.removeAttribute) t.removeAttribute('data-uct-table-nudged')
      }
    }
  }
  const placeNamed = (map, pane, w, h, key) => {
    if (key === nudgeKey || typeof map.tableRoom !== 'function') return
    const at = namedTables()
    if (!at.size) { nudgeKey = key; return }
    const top = pane ? Math.max(pane.top, Number(ins.top) || 0) : Number(ins.top) || 0
    const area = { left: Number(ins.left) || 0, top, right: w - (lastRightInset || 0), bottom: pane ? pane.top + pane.height : h }
    let avoid = null
    try { avoid = (map.tableRoom(pane === map.pane) || {}).avoid || [] } catch { return }
    let measured = true
    for (const [p, group] of at) {
      const size = { w: Math.max(...group.map((t) => Number(t.offsetWidth) || 0)), h: Number(group[0].offsetHeight) || 0 }
      if (!size.w || !size.h) measured = false
      // one not measured keeps the distance it had
      if (size.w && size.h) nudges.set(p, nudgeClear({ place: p, size, area, avoid, margin: TABLE_MARGIN_EDGE }).dy)
    }
    for (const p of [...nudges.keys()]) if (!at.has(p)) nudges.delete(p)
    nudgeNamed(at)
    // a table with no size yet (not laid out) is asked again on the next paint
    if (measured) nudgeKey = key
  }

  const draw = () => {
    frame = 0
    if (dead) return
    if (!state) { wipe(); return }
    const map = mapping()
    if (!map) return
    const w = Math.max(1, Math.round(map.width || container.clientWidth || 0))
    const h = Math.max(1, Math.round(map.height || container.clientHeight || 0))
    const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(h * dpr)
      canvas.style.width = `${w}px`
      canvas.style.height = `${h}px`
    }
    // ⭐⭐ THE RIGHT INSET TRACKS THE PRICE SCALE, WHICH IS NOT A CONSTANT.
    // LWC sizes the scale to the widest label in view, so it moves with the
    // symbol and the zoom. The host reports it with the rest of the mapping;
    // this applies it to the TABLE layer only — the canvas keeps the chart's
    // exact coordinate space, because a line at a price must still land on that
    // price even where the scale covers it.
    // ⛔ WRITTEN ONLY WHEN IT CHANGES. This runs inside the repaint loop, and an
    // unconditional style write on every frame is the background cost this
    // file's own header exists to prevent.
    const wantRight = Math.max(0, Math.round(Number(map.rightInset) || 0)
      + Math.round(Number((host.insets || {}).right) || 0))
    if (wantRight !== lastRightInset) {
      lastRightInset = wantRight
      tableRoot.style.right = `${wantRight}px`
    }
    // ⭐ A TABLE STAYS IN ITS INDICATOR'S PANE. ⚰️ Measured on prod 2026-10-08: a
    // calculator in its own pane put `bottom_left` at the bottom of the WHOLE
    // chart, over two other panes' legends. The host reports the pane this
    // instance draws in (`map.pane`: top / height in the container's px); the
    // table layer is inset to it — the toolbar inset still applies at the top.
    // No pane reported → the whole container, exactly as before.
    // ⚰️ …BUT ONLY A PANE THE TABLES FIT IN (measured on prod 2026-10-08, the first
    // deploy of this rule): a calculator's own pane is a ~25px strip and its 143px
    // table was confined to it — drawn below the chart and clipped away. A pane too
    // short for this layer's tallest corner stack falls back to the PRICE pane
    // (`map.mainPane`), then to the whole container, exactly as before.
    const okRect = (r) => !!r && Number.isFinite(r.top) && Number.isFinite(r.height) && r.height > 0
    // ⭐⭐ (2026-12-12) OUR OWN TABLE STAYS WITH ITS INDICATOR: in a pane too short for it, it first gives up the room inside
    // its edge, then its text size; only then does it move, and then it says whose it is. Worked out once per size of pane.
    const fitKey = okRect(map.pane) && okRect(map.mainPane) && map.pane.top !== map.mainPane.top ? `${Math.round(map.pane.height)}` : ''
    if (tables.some((t) => t.name) && fitKey !== lastFit && typeof tableRoot.querySelectorAll === 'function') {
      lastFit = fitKey
      const mine = [...tableRoot.querySelectorAll('[data-uct-object-table]')]
      const stays = () => fitKey === '' || ownStackHeight() + 2 * TABLE_MARGIN_EDGE <= map.pane.height
      const tighten = (level) => mine.forEach((el) => tightenTable(el, level))
      mine.forEach((el) => nameTable(el, false))
      if (![0, 1, 2].some((level) => { tighten(level); return stays() })) { tighten(0); mine.forEach((el) => nameTable(el, true)) }
    }
    // (2026-12-30) a table taller than the chart itself stands in blocks side by side (`objectTableFold.js`): once per size and
    // per rebuilt table. Room is the whole container, the last place a table may stand
    const foldKey = `${w}x${h}|${wantRight}|${fitKey}`
    if (foldKey !== lastFold && tables.some((t) => t.name)) {
      lastFold = foldKey
      foldTall(tableRoot, h - (Number(ins.top) || 0) - (Number(ins.bottom) || 0), w - wantRight - TABLE_MARGIN_TOTAL)
    }
    const need = ownStackHeight()
    const fits = (r) => okRect(r) && (need === 0 || need + 2 * TABLE_MARGIN_EDGE <= r.height)
    const pane = fits(map.pane) ? map.pane : fits(map.mainPane) ? map.mainPane : null
    const paneTop = pane ? Math.max(Math.round(pane.top), Math.round(Number(ins.top) || 0)) : null
    const paneBottom = pane ? Math.max(0, Math.round(h - (pane.top + pane.height))) : null
    const nextPane = pane ? `${paneTop}:${paneBottom}` : ''
    if (nextPane !== lastPane) {
      lastPane = nextPane
      paneKey = nextPane
      tableRoot.style.top = px(pane ? paneTop : ins.top)
      tableRoot.style.bottom = px(pane ? paneBottom : ins.bottom)
    }
    // ⭐⭐ R-R — FIT THE TABLES TO THE PLOT, PHONE TIER ONLY.
    //
    // ⛔ THE TIER IS THE BREAKPOINT, NOT THE PLOT WIDTH. A narrow WIDGET on a
    // desktop is not a phone, and scaling an author's text there would be a
    // change nobody asked for; the ruling says phone only and `BP.phone` is the
    // one place that number lives.
    // ⛔ AND IT MEASURES ONLY WHAT IT MUST. `scrollWidth` is the table's natural
    // width — what it WANTS — which cannot be derived from the model, so it is
    // read here in the layer rather than in the adapter, whose freedom from
    // measurement is what keeps a resize free.
    // ⛔ A NODE THAT CANNOT BE QUERIED CANNOT BE MEASURED, AND SAYS SO BY DOING
    // NOTHING. Every real browser document has `querySelectorAll`; a hand-rolled
    // host stub does not, and the honest answer there is "no measurement", not a
    // `scaled: false` that would publish a claim about a viewport nobody read.
    // ⚠️ Deliberately NOT a `typeof document` check — the layer is handed its
    // document by the host and must ask THAT node, not a global.
    const plotWidth = Math.max(0, w - wantRight - TABLE_MARGIN_TOTAL)
    const isPhone = (typeof window !== 'undefined' ? window.innerWidth : w) <= PHONE_MAX
    const els = typeof tableRoot.querySelectorAll === 'function'
      ? [...tableRoot.querySelectorAll('[data-uct-object-table]')]
      : []
    if (els.length) {
      // ⚠️ MEASURED UNSCALED. `scrollWidth` on an already-scaled table reports the
      // scaled width, so a second pass would compound the factor into nothing.
      for (const el of els) el.style.transform = ''
      const needed = els.map((el) => el.scrollWidth)
      const fit = isPhone
        ? fitFactor({ neededWidths: needed, plotWidth, floorPx: TABLES_FIT.floorPx })
        : { factor: 1, wrap: false, scaled: false, widest: 0 }
      applyFit(tableRoot, fit)
      tableRoot.setAttribute('data-uct-tables-fit',
        fit.scaled ? `${fit.factor.toFixed(3)}${fit.wrap ? ':wrap' : ''}` : 'none')
      setPaneScaled(String((host.instanceId) || '1'), !!fit.scaled)
    }
    const auto = tables.some((t) => t.auto)
    const unplaced = auto && corner === null
    if (auto) {
      if (unplaced) placeAuto(map, pane, w, h)
      else {
        clearTimeout(settle)
        settle = setTimeout(() => { if (!dead) { placeAuto(mapping() || map, pane, w, h); restackTables(container) } }, 400)
      }
    }
    if (tables.length) restackTables(container)
    if (tables.some((t) => !t.auto)) placeNamed(map, pane, w, h, `${w}x${h}|${nextPane}|${wantRight}`)
    const ctx = canvas.getContext ? canvas.getContext('2d') : null
    if (!ctx) return
    if (ctx.setTransform) ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    if (ctx.clearRect) ctx.clearRect(0, 0, w, h)
    const at = { timeToX: map.timeToX, width: w, height: h, rightInset: map.rightInset }
    const boxes = []
    if (auto) at.onLabelBox = (b) => boxes.push(b)
    const shown = under.own || under.over ? onCanvas : state
    const [own, over] = map.over ? splitOverlay(shown) : [shown, null]
    stats = paintObjects(ctx, own, { ...at, priceToY: map.priceToY, band: map.band, ownPane: !!map.over })
    // `force_overlay`: on the price chart, by the candles' scale, whatever pane the indicator is in
    if (over) stats = sumOfPaints(stats, paintObjects(ctx, over, { ...at, priceToY: map.over.priceToY, band: map.over.band }))
    // a table just given its first place was given it before the labels were written: asked again now they are
    labelBoxes = boxes
    if (unplaced && boxes.length) { placeAuto(map, pane, w, h); restackTables(container) }
    // what is under the candles was painted with the chart: one report for both
    reported = underReport()
    if (under.own && under.own.stats()) stats = sumOfPaints(stats, inContainer(under.own.stats(), map.band))
    if (under.over && under.over.stats()) stats = sumOfPaints(stats, inContainer(under.over.stats(), map.over ? map.over.band : map.band))
    // ⭐ (owner ruling 2026-11-24, "room for labels") a label at the newest bar that runs under the price scale: the
    // host widens the right gap by that much (`labelRoom.js`). ⛔ Wrapped: the drawings never fail for it.
    if (typeof host.onLabelOverflow === 'function') {
      try { host.onLabelOverflow(stats.labelOverflowRight || 0) } catch { /* the host's view, not the drawings */ }
    }
    if (canvas.setAttribute) {
      const sum = (o) => Object.values(o || {}).reduce((a, b) => a + b, 0)
      canvas.setAttribute('data-uct-objects-drawn',
        `${sum(stats.drawn)}:${JSON.stringify(stats.drawn)}`)
      canvas.setAttribute('data-uct-objects-skipped',
        `${sum(stats.skipped)}:${JSON.stringify(stats.skipped)}`)
      canvas.setAttribute('data-uct-objects-tables', String(tables.length))
      // ⭐ `<in the pane>/<with their time in view>`: 0 of several is a picture with none of its drawings on it
      canvas.setAttribute('data-uct-objects-in-pane', stats.inPane ? `${stats.inPane.pane}/${stats.inPane.time}` : '')
      canvas.setAttribute('data-uct-objects-bbox', JSON.stringify(stats.bbox || null))
      canvas.setAttribute('data-uct-objects-label-overflow', String(stats.labelOverflowRight || 0))
      canvas.setAttribute('data-uct-objects-pane', `${w}x${h}@${dpr}`)
      // ⛔ THE RAW COORDINATE BESIDE THE MAPPED ONE. "we drew off-screen" has two
      // possible causes — the object's coordinate is wrong, or the mapping is —
      // and only showing both can tell them apart.
      // ⭐ (2026-12-12) the newest line that STARTS in view, where there is one: the oldest of 500 is off the plot and
      // unpainted, so it says nothing about what the member sees.
      const inView = (l) => { const x = map.timeToX(l.x1); return x !== null && x >= 0 && x <= w }
      const probe = [...(state.lines || [])].reverse().find(inView) || (state.lines || [])[0] || (state.labels || [])[0] || (state.boxes || [])[0]
      if (probe) {
        const rx = probe.x1 !== undefined ? probe.x1 : probe.x !== undefined ? probe.x : probe.left
        canvas.setAttribute('data-uct-objects-probe',
          JSON.stringify({ rawX: rx, mappedX: map.timeToX(rx), rawY: probe.y1 !== undefined ? probe.y1 : probe.y }))
      }
    }
  }

  const schedule = () => {
    // ⛔⛔ A CLEARED LAYER IS INERT, FOREVER. Without this a late `set` — and the
    // binder's release path can easily race one in — would schedule a paint onto
    // a detached canvas, or worse, re-attach a drawing for an indicator the
    // member has already switched off. Caught by `objectLayer.test.js`, which
    // sets after clearing and asserts nothing was painted.
    if (dead || frame) return
    frame = raf(draw)
  }

  return {
    /** ⭐ THE SIGNATURE IS THE WHOLE PERFORMANCE STORY. Same objects and same
     *  visible window ⇒ no repaint, however often this is called. */
    set(next, sig, meta) {
      const signature = String(sig === undefined ? '' : sig)
      const changed = next !== state || signature !== lastSig
      state = next || null
      lastSig = signature
      ;[onCanvas, ported] = splitPorted(state)
      if (!ported) releasePorted()
      tables = (state ? layoutTables(state) : []).map((t) => (t.position !== AUTO_POSITION ? t
        : { ...t, auto: true, position: corner || 'top_right', anchor: TABLE_ANCHORS[corner === BESIDE ? 'top_left' : corner || 'top_right'] }))
      // ⛔ REBUILT ON STATE, AND ONLY ON STATE — including the state going away,
      // which is what takes a switched-off indicator's dashboard off the pane.
      // A layer that stopped updating but left its last table there reads as
      // "the indicator is still on", the ghost-state defect `clear()` exists for.
      tableStats = renderTables(tableRoot, tables, doc)
      publishTableRead(host.defId, tables)      // (2026-12-17) what the results table reads here, for the reply
      if (corner === BESIDE && tableRoot.querySelectorAll) for (const t of tableRoot.querySelectorAll('[data-uct-table-auto]')) Object.assign(t.style, placeStyle(corner))
      lastFit = null
      lastFold = null
      // the tables were rebuilt: a named one keeps the step it had, and is measured again at the next paint
      if (nudges.size) nudgeNamed(namedTables())
      nudgeKey = null
      restackTables(container)
      if (tableRoot.setAttribute) {
        tableRoot.setAttribute('data-uct-tables-drawn', JSON.stringify(tableStats))
      }
      // ⭐⭐ THE LIFECYCLE FACTS THE ENGINE ALREADY COMPUTED, MADE OBSERVABLE.
      // ⛔ THE IDS ARE THE IDENTITY DISCRIMINATOR. Object ids are a creation
      // counter, so a renderer that quietly re-created an object on every update
      // would show ids in the thousands where a correct one shows single digits.
      // That is a fact a screenshot cannot carry and a canvas count cannot see.
      if (canvas.setAttribute && meta) {
        canvas.setAttribute('data-uct-object-ids',
          (state && state.lines ? [] : []).concat(meta.liveIds || []).join(','))
        canvas.setAttribute('data-uct-object-stats', JSON.stringify(meta.stats || {}))
        canvas.setAttribute('data-uct-object-bars', (meta.createdBars || []).join(','))
        // ⛔ HOW MANY OF THE DOCUMENT'S NODES THE OBJECT LANE COULD NOT EVALUATE.
        // Non-zero means every value that depends on one of them reaches a cell
        // as `NaN`, and the reason is the ENGINE'S refusal rather than the
        // script's `na` — two facts a member cannot tell apart on the pane.
        canvas.setAttribute('data-uct-objects-unreadable',
          String(meta.unreadableNodes === undefined ? '' : meta.unreadableNodes))
        // ⛔⛔ R-Q — AND THE GUARD THAT REFUSED, ON THE DOM. A count told an
        // observer that something was `NaN`; the guard tells them WHICH work it
        // is. `interpret:steps` is a ceiling to derive, `interpret:bind-time-text`
        // is a wire to thread, and a member cannot tell those apart from a cell.
        canvas.setAttribute('data-uct-object-tf', String(meta.boundTf === undefined ? '' : meta.boundTf))
        canvas.setAttribute('data-uct-objects-unreadable-guards',
          (meta.unreadableGuards || []).join(','))
        if (meta.unreadableWhy) {
          canvas.setAttribute('data-uct-objects-unreadable-why',
            String(meta.unreadableWhy).slice(0, 240))
        }
      }
      if (changed) schedule()
      return tables
    },
    hasPorted: () => !dead && !!ported,
    /** Its ported drawings go under the candles: `hosts` the series that place its drawings (`drawingHosts`, and `scale` where the prices are another's; null: none, and
     *  the canvas draws them), `hang(series, onPainted)` the binder's own attach. */
    hangPorted(hosts, adjustTime, hang) {
      if (dead || !ported) return
      const [own, over] = !hosts ? [null, null] : hosts.over ? splitOverlay(ported) : [ported, null]
      let moved = false
      const put = (k, all, series) => {
        const part = all && drawsUnder(all) ? all : null
        if (under[k] && (!part || under[k].series !== series)) { release(k); moved = true }
        if (!part || !series) return
        if (!under[k]) {
          // ⛔ told from inside the chart's own paint: it only asks this layer for a frame, and only when the report moved
          under[k] = hang(series, () => { if (underReport() !== reported) schedule() })
          moved = true
        }
        under[k].set({ state: part, adjustTime, ownPane: k === 'own' && !!hosts.over, scale: hosts.scale || null })
      }
      put('own', own, hosts && hosts.own)
      put('over', over, hosts && hosts.over)
      if (moved) schedule()
    },
    /** Force a repaint — the chart moved, the state did not.
     *  ⭐ The table layer needs this too: the price scale's width changes with
     *  the zoom, and the right inset is read in `draw()`. */
    invalidate: schedule,
    /** The same, now: the host calls it between the chart's paint and the browser's (`priceScaleWatch.js`). A paint
     *  already waiting for the next frame is this one. */
    repaint() {
      if (frame) cancel(frame)
      draw()
    },
    tables: () => tables,
    /** The picture it holds (`drawingAnchor.js` fits a pane to it). */
    state: () => state,
    stats: () => stats,
    tableStats: () => tableStats,
    clear() {
      dead = true
      if (typeof host.onClear === 'function') { try { host.onClear() } catch { noop() } }
      clearTimeout(settle)
      if (frame) { cancel(frame); frame = 0 }
      releasePorted()
      onCanvas = null
      ported = null
      state = null
      tables = []
      publishTableRead(host.defId, [])
      lastSig = ''
      tableStats = { tables: 0, cells: 0, skipped: 0 }
      // ⛔ AND THE NOTICE GOES WITH IT. A disclosure about scaling that outlived
      // the pane it described would be a sentence about nothing on screen.
      setPaneScaled(String((host.instanceId) || '1'), false)
      try {
        if (canvas.parentNode) canvas.parentNode.removeChild(canvas)
      } catch { noop() }
      // ⛔ BOTH NODES, OR THE DASHBOARD OUTLIVES THE INDICATOR. The canvas
      // going while the `<table>` stayed would leave the numbers frozen on the
      // pane with nothing left to update them — worse than the frozen raster
      // this path was written for, because a crisp stale number reads as live.
      try {
        if (tableRoot.parentNode) tableRoot.parentNode.removeChild(tableRoot)
      } catch { noop() }
      // …and the tables that stacked below this layer's move back up.
      unregisterTables()
    },
    /** exposed for tests and for a host that wants to position them itself */
    canvas,
    tableRoot,
  }
}
