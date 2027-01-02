// A picture of the page the member is on, for the report panel (Release 3 spec C2, C3, C6). A lazy chunk of its own:
// the panel's chunk reaches it by one dynamic import (PictureRow.jsx), and the capture library and the app's own
// style list come by dynamic import from here. Nothing in the entry or in an always-mounted root reaches this file
// (components/help/helpBundle.rail.test.js).
//
// ⛔ THE PICTURE NEVER LEAVES THE DEVICE FROM HERE. takePageShot hands a blob to the panel, which shows it to the
// member before anything is sent. This file sends nothing and stores nothing.
// ⛔ THE LIVE PAGE IS NEVER CHANGED: what must not show is masked in the COPY (shot/shotMask.js). The one thing put
// in the page is a 50 px probe that measures the scrollbars, off screen, once, and removed in the same turn.
// ⛔ IT NEVER REJECTS, never writes with console.error and never reaches an error boundary: a picture that cannot
// be taken is { ok: false, reason } and the report goes without one.
// ⛔ THE MASK FAILS CLOSED. The copy is masked inside the library's onCloneNode hook, and a flag is set only when
// the mask has run to its end. A canvas that arrives with the flag unset (the hook was not called, or was called
// under another name by a later version of the library) is emptied and dropped: { ok: false, reason: 'unmasked' }.
// There is then NO picture, whatever "Hide my amounts" says: the rules that are always on (email addresses,
// two-factor codes, a new API token) run in the same hook. A mask that throws rejects the capture ('error').
//
// How it works (every hook was measured in the Release 3 spike and again with the real panel open): the library
// copies <body> node by node; the copy is paced in slices so typing in the panel is never held up; boxes that were
// scrolled are put back at their scroll position with a scroll-snap rule (the library's own way moves sticky and
// fixed parts); the copy is masked; then it is drawn to a canvas and encoded (shot/shotEncode.js).
import { BOOK_MARK, CANVAS_MARK, maskCopy } from './shotMask'
import { ENCODE, encodeCanvas, fitScale } from './shotEncode'

export { flattenPicture, normalizeChosen } from './shotEncode'

export const SHOT = Object.freeze({
  ...ENCODE,
  COPY_BUDGET_MS: 2000,      // an automatic picture whose copy is not done by then is stopped ('slow')
  HARD_STOP_MS: 4000,        // no picture by then: stopped ('timeout')
  MANUAL_STOP_MS: 8000,      // the same, when the member asked for it by button
  SLICE_MS: 30,              // the copy gives the page back this often
  MANUAL_SLICE_MS: 100,      // the member is waiting for it: longer slices, sooner done
  IMG_WAIT_MS: 100,          // how long the library waits for images still loading
  RUN_TIMEOUT_MS: 3000,      // the library's own limit on fetching one resource
  TYPING_QUIET_MS: 300,      // the last step cannot be sliced: it waits for a pause in typing,
  TYPING_WAIT_MS: 1000,      // this long at most
  MARGIN: 64,                // what lies further than this below or right of the screen is not copied
})

const XHTML = 'http://www.w3.org/1999/xhtml'
/** A 1 x 1 see-through PNG: what stands for an image that cannot be fetched. */
const BLANK_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
/** Marks what a picture leaves out: the report panel itself and the Help menu (ReportFrame.jsx, HelpMenu.jsx). */
export const SKIP_MARK = 'data-report-skip'

const now = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now())

// ── loading ─────────────────────────────────────────────────────────────────────────────────────────────────────
let libs = null
/** The capture library and the app's own list of style properties, together. A failed load is tried again next time. */
function loadLibs() {
  if (!libs) {
    libs = Promise.all([import('modern-screenshot'), import('../../../pages/charts/workspaceShot')])
      .then(([ms, ws]) => ({ ms, props: [...new Set([...ws.SHOT_STYLE_PROPS, 'zoom', 'scrollbar-gutter', 'column-count'])] }))
    libs.catch(() => { libs = null })
  }
  return libs
}

/** Fetches the capture's code ahead of the capture. Never rejects. */
export function preloadPageShot() {
  return loadLibs().then(() => undefined, () => undefined)
}

// ── the self-check (C6): can this browser draw a page into a picture at all? ────────────────────────────────────
const SUPPORT_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><foreignObject width="10" height="10">'
  + '<div xmlns="http://www.w3.org/1999/xhtml" style="width:10px;height:10px;background:#0f0"></div></foreignObject></svg>'
// a snapped child inside a picture: green in the middle when the browser honours scroll snap there
const SNAP_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><foreignObject width="10" height="10">'
  + '<div xmlns="http://www.w3.org/1999/xhtml" style="width:10px;height:10px;overflow:hidden;scroll-snap-type:y mandatory">'
  + '<div style="height:10px;background:#f00"></div><div style="height:10px;background:#0f0;scroll-snap-align:start"></div>'
  + '<div style="height:30px;background:#00f"></div></div></foreignObject></svg>'
const STEP_MS = 500

/** The middle pixel of `svg` drawn to a canvas, as [r, g, b]. Throws where the browser will not let a page-drawn
 *  canvas be read (it "taints" it): such a browser cannot make the picture at all. */
async function middlePixel(svg) {
  const img = new Image()
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  await img.decode()
  const canvas = document.createElement('canvas')
  canvas.width = 10
  canvas.height = 10
  const ctx = canvas.getContext('2d')
  ctx.drawImage(img, 0, 0)
  const d = ctx.getImageData(5, 5, 1, 1).data
  canvas.toDataURL()
  return [d[0], d[1], d[2]]
}
const within = (promise, ms) => new Promise((resolve) => {
  const timer = setTimeout(() => resolve(null), ms)
  promise.then((v) => { clearTimeout(timer); resolve(v) }, () => { clearTimeout(timer); resolve(null) })
})
const green = (px) => !!px && px[1] > 200 && px[0] < 50 && px[2] < 50

let checked = null
/**
 * { ok, snap }, worked out once for the page session (about 8 ms).
 *   ok    a picture of the page can be made here. False: capture is never tried in this session.
 *   snap  scrolled boxes can be put back with scroll snap. False: the library's own scroll handling is used.
 */
export function shotSelfCheck() {
  if (!checked) {
    checked = (async () => {
      let ok = false
      let snap = false
      try { ok = green(await within(middlePixel(SUPPORT_SVG), STEP_MS)) } catch { ok = false }
      if (ok) { try { snap = green(await within(middlePixel(SNAP_SVG), STEP_MS)) } catch { snap = false } }
      return { ok, snap }
    })()
  }
  return checked
}

let errors = 0
/** How many captures have thrown in this page session. After two, "Picture of this page" is no longer offered. */
export const shotErrors = () => errors

/** Tests only: forget the self-check, the loaded code and the error count. */
export function resetPageShot() {
  libs = null
  checked = null
  errors = 0
  barWidth = null
}

// ── the capture's parts ─────────────────────────────────────────────────────────────────────────────────────────
class Stop extends Error {
  constructor(reason) { super(reason); this.reason = reason }
}

const yieldNow = () => (globalThis.scheduler && typeof globalThis.scheduler.yield === 'function'
  ? globalThis.scheduler.yield()
  : new Promise((resolve) => {
    const channel = new MessageChannel()
    channel.port1.onmessage = () => { channel.port1.close(); resolve() }
    channel.port2.postMessage(0)
  }))

/** The first opaque background from <body> up, else the app's own background token. */
function pageBackground() {
  for (let n = document.body; n && n.nodeType === 1; n = n.parentElement) {
    const bg = getComputedStyle(n).backgroundColor || ''
    if (bg && bg !== 'transparent' && !/rgba\([^)]*,\s*0\)$/.test(bg)) return bg
  }
  return getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || '#0e0f0d'
}

/**
 * What the picture leaves out. Each marked element is walked up to the child of <body> that holds it: when that
 * child is not #root (a Sheet's portal: its scrim and its panel together) the WHOLE child is left out, else the
 * marked element alone. ⛔ Never data-shot-exclude: that mark also hides things the member sees on the page.
 */
export function skipSet() {
  const out = new Set()
  for (const el of document.querySelectorAll(`[${SKIP_MARK}]`)) {
    let top = el
    while (top.parentElement && top.parentElement !== document.body) top = top.parentElement
    out.add(top.parentElement === document.body && top.id !== 'root' ? top : el)
  }
  return out
}

let barWidth = null
/** Do this browser's scrollbars take room? Measured once, with a probe that is off screen and never in a picture. */
function scrollbarsTakeRoom() {
  if (barWidth == null) {
    const probe = document.createElement('div')
    probe.setAttribute(SKIP_MARK, '')
    probe.style.cssText = 'position:fixed;left:-200px;top:-200px;width:50px;height:50px;overflow:scroll;visibility:hidden;pointer-events:none'
    document.body.appendChild(probe)
    barWidth = probe.offsetWidth - probe.clientWidth
    probe.remove()
  }
  return barWidth > 0
}

/**
 * A scrolled box in the copy, put back where the member has it. The copy cannot be scrolled (it is drawn by a
 * separate picture document), so the box gets scroll-snap-type mandatory and the first child at the scroll position
 * gets scroll-snap-align start with a scroll-margin equal to its offset: the browser then draws the box scrolled.
 * A box with no such child falls back to moving its children.
 */
function snapFix(orig, copy, pairs) {
  const ST = orig.scrollTop
  const SL = orig.scrollLeft
  const z = orig.currentCSSZoom || 1
  const sr = orig.getBoundingClientRect()
  let best = null
  for (const c of orig.children) {
    const cc = pairs.get(c)
    if (!cc || cc.parentNode !== copy) continue
    let cs
    try { cs = getComputedStyle(c) } catch { continue }
    if ((cs.position !== 'static' && cs.position !== 'relative') || cs.display === 'none' || cs.display === 'contents') continue
    const r = c.getBoundingClientRect()
    if (!r.width || !r.height) continue
    const top = (r.top - sr.top) / z - orig.clientTop + ST
    const left = (r.left - sr.left) / z - orig.clientLeft + SL
    const okY = !ST || (top <= ST + 0.5 && top + r.height / z > ST)
    const okX = !SL || (left <= SL + 0.5 && left + r.width / z > SL)
    if (okY && okX) { best = { cc, top, left, zc: c.currentCSSZoom || 1 }; break }
  }
  if (!best) {
    for (const c of orig.children) {
      const cc = pairs.get(c)
      if (!cc || !cc.style || cc.parentNode !== copy) continue
      const m = new DOMMatrix(cc.style.transform || 'none')
      m.e -= SL
      m.f -= ST
      cc.style.transform = m.toString()
    }
    return
  }
  const k = z / best.zc
  copy.style.setProperty('scroll-snap-type', `${ST && SL ? 'both' : ST ? 'y' : 'x'} mandatory`, 'important')
  copy.style.setProperty('scroll-padding', '0px', 'important')
  copy.style.setProperty('scroll-behavior', 'auto', 'important')
  for (const c of orig.children) {
    const cc = pairs.get(c)
    if (cc && cc.style && cc !== best.cc && cc.parentNode === copy) cc.style.setProperty('scroll-snap-align', 'none', 'important')
  }
  const st = best.cc.style
  st.setProperty('scroll-snap-align', 'start', 'important')
  st.setProperty('scroll-margin', '0px', 'important')
  if (ST) st.setProperty('scroll-margin-top', `${(best.top - ST) * k}px`, 'important')
  if (SL) st.setProperty('scroll-margin-left', `${(best.left - SL) * k}px`, 'important')
}

/** The last step (drawing the copy) cannot be sliced: wait for a pause in the member's typing, a second at most. */
async function waitForQuietTyping(typedAt) {
  const start = now()
  for (;;) {
    let at = 0
    try { at = Number(typedAt()) || 0 } catch { at = 0 }
    const quiet = at ? now() - at : Infinity
    const left = SHOT.TYPING_WAIT_MS - (now() - start)
    if (quiet >= SHOT.TYPING_QUIET_MS || left <= 0) return
    await new Promise((resolve) => { setTimeout(resolve, Math.max(1, Math.min(SHOT.TYPING_QUIET_MS - quiet, left))) })
  }
}

/** The one style sheet the picture document gets (it is a document of its own: page rules do not reach it).
 *  `hiding`: the member's amounts are hidden in this picture ("Hide my amounts", or the app's privacy mode). */
function pictureStyle(privacyOn, hiding) {
  let css = ''
  // the scrollbars the picture document would paint, where the live page shows none
  if (!scrollbarsTakeRoom()) css += '*{scrollbar-width:none!important}*::-webkit-scrollbar{display:none!important;width:0!important;height:0!important}'
  // placeholder text in the placeholder's own ink (the copy would draw it in the field's)
  let ink = ''
  try {
    const field = document.querySelector('input[placeholder], textarea[placeholder]')
    if (field) ink = getComputedStyle(field, '::placeholder').color
  } catch { ink = '' }
  if (ink) css += `::placeholder{color:${ink}!important;opacity:1!important;-webkit-text-fill-color:${ink}!important}`
  // privacy mode draws its own mask after a private value: the mask in the copy has already blanked the value
  if (privacyOn) css += '[data-private]::after{content:none!important}'
  // A private surface (the mask marks each one in the copy) shows nothing through ::before or ::after. The library
  // copies a pseudo-element's content as text of its own, so a number printed with content: attr(...) is out of the
  // mask's reach: the pseudo-elements there go altogether. (The library writes its content without !important.)
  if (hiding) css += `[${BOOK_MARK}]::before,[${BOOK_MARK}]::after,[${BOOK_MARK}] *::before,[${BOOK_MARK}] *::after{content:none!important}`
  return css
}

const emptied = (canvas) => { try { if (canvas) { canvas.width = 0; canvas.height = 0 } } catch { /* gone */ } }

async function run({ hideAmounts, manual, signal, typedAt, skipRight, only = null, patient = false }) {
  const aborted = () => !!signal?.aborted
  if (aborted()) return { ok: false, reason: 'aborted' }
  const check = await shotSelfCheck()
  if (!check.ok) return { ok: false, reason: 'unsupported' }
  let lib = null
  try { lib = await loadLibs() } catch { return { ok: false, reason: 'load' } }
  if (aborted()) return { ok: false, reason: 'aborted' }

  const t0 = now()
  const hardMs = manual || patient ? SHOT.MANUAL_STOP_MS : SHOT.HARD_STOP_MS
  const sliceMs = manual ? SHOT.MANUAL_SLICE_MS : SHOT.SLICE_MS
  // (2027-01-02) `only`: one element of the page, and nothing outside it is ever copied
  const root = only || document.body
  const box = only ? only.getBoundingClientRect() : { top: 0, left: 0, width: window.innerWidth - (Number(skipRight) || 0), height: window.innerHeight }
  const w = Math.max(1, Math.round(box.width))
  const h = Math.max(1, Math.round(box.height))
  const scale = fitScale(w, h, window.devicePixelRatio)
  const privacyOn = document.documentElement.dataset.privacy === 'on'
  const pathname = String(window.location?.pathname || '')
  const skip = skipSet()
  const style = pictureStyle(privacyOn, hideAmounts || privacyOn)   // measured before the copy starts: the probe is never in it

  const stack = []                // originals the filter kept, innermost last: the next copy made is the top one's
  const pairs = new WeakMap()     // original -> copy
  const origins = new WeakMap()   // copy -> original (the mask reads the page's own inline styles from there)
  const seen = new WeakSet()
  let last = now()
  let copyMs = 0                  // set when the copy is whole
  let stopped = ''                // set by the hard stop: the next checkpoint throws it
  let masked = { amounts: 0, always: 0 }
  let maskRan = false             // ⛔ set only when the mask has run to its end: without it there is no picture

  const checkpoint = () => {
    if (aborted()) throw new Stop('aborted')
    if (stopped) throw new Stop(stopped)
    const spent = now() - t0
    if (spent >= hardMs) throw new Stop('timeout')
    if (!manual && !patient && !copyMs && spent >= SHOT.COPY_BUDGET_MS) throw new Stop('slow')
  }

  const options = {
    width: w,
    height: h,
    scale,
    backgroundColor: pageBackground(),
    timeout: SHOT.IMG_WAIT_MS,
    autoDestruct: false,
    features: { restoreScrollPosition: !check.snap },
    fetch: { placeholderImage: BLANK_PNG },
    // without margin 0 the page shifts 8 px; a scrolled WINDOW is put back by moving the copy
    style: only ? { margin: '0', position: 'relative', inset: 'auto', transform: 'none' } : window.scrollX || window.scrollY
      ? { margin: '0', transform: `translate(${-window.scrollX}px, ${-window.scrollY}px)`, transformOrigin: '0 0' }
      : { margin: '0' },
    includeStyleProperties: lib.props,
    // Runs on each ORIGINAL just before it is copied. Never drops what is above or left of the screen (scrolled
    // content would move).
    filter: (node) => {
      if (!node || node.nodeType !== 1) return true
      if (skip.has(node)) return false
      if (node.tagName === 'IMG' && (!node.complete || !node.naturalWidth)) return false
      if (node.namespaceURI === XHTML) {
        const r = node.getBoundingClientRect()
        if (r.width === 0 && r.height === 0) {
          if (node.getClientRects().length === 0) {
            try { if (getComputedStyle(node).display === 'none') return false } catch { /* detached */ }
          }
        } else if (r.top - box.top >= h + SHOT.MARGIN || r.left - box.left >= w + SHOT.MARGIN) return false
      }
      stack.push(node)
      return true
    },
    // Runs on each COPY once its children are done: the stack pairs it with its original.
    onCloneEachNode: (copy) => {
      if (copy && copy.nodeType === 1 && !seen.has(copy)) {
        seen.add(copy)
        const orig = stack.length ? stack.pop() : root
        pairs.set(orig, copy)
        origins.set(copy, orig)
        if (orig.tagName === 'CANVAS') copy.setAttribute?.(CANVAS_MARK, '')
        if (check.snap && orig !== root && (orig.scrollTop || orig.scrollLeft)) snapFix(orig, copy, pairs)
      }
      checkpoint()
      if (now() - last > sliceMs) return yieldNow().then(() => { last = now() })
      return undefined
    },
    onCloneNode: (root) => {
      copyMs = Math.max(1, Math.round(now() - t0))
      masked = maskCopy(root, { hideAmounts, privacyOn, pathname, origOf: (copy) => origins.get(copy) || null })
      maskRan = true
    },
    onEmbedNode: () => {
      checkpoint()
      return manual ? undefined : waitForQuietTyping(typedAt)
    },
    onCreateForeignObjectSvg: (svg) => {
      checkpoint()
      if (!style) return
      const el = document.createElementNS(XHTML, 'style')
      el.textContent = style
      svg.insertBefore(el, svg.firstChild)
    },
  }

  let context = null
  let timer = 0
  let onAbort = null
  try {
    context = await lib.ms.createContext(root, options)
    context.timeout = SHOT.RUN_TIMEOUT_MS
    const work = Promise.resolve(lib.ms.domToCanvas(context))
    const STOPPED = {}
    const stop = new Promise((resolve) => {
      timer = setTimeout(() => { stopped = 'timeout'; resolve(STOPPED) }, Math.max(0, hardMs - (now() - t0)))
      if (signal) {
        onAbort = () => { stopped = 'aborted'; resolve(STOPPED) }
        signal.addEventListener('abort', onAbort)
      }
    })
    const canvas = await Promise.race([work, stop])
    if (canvas === STOPPED) {
      work.then(emptied, () => {})      // a canvas that still arrives is emptied and dropped
      return { ok: false, reason: stopped }
    }
    if (aborted()) { emptied(canvas); return { ok: false, reason: 'aborted' } }
    // ⛔ fail closed: a picture drawn from a copy the mask did not finish is never handed over
    if (!maskRan) { emptied(canvas); return { ok: false, reason: 'unmasked' } }
    const width = canvas.width
    const height = canvas.height
    const out = await encodeCanvas(canvas)
    emptied(canvas)
    if (aborted()) return { ok: false, reason: 'aborted' }
    if (!out) throw new Error('the picture could not be encoded')
    return {
      ok: true, blob: out.blob, type: out.type, width, height, ms: Math.max(1, Math.round(now() - t0)), copyMs,
      masked, hideAmounts: hideAmounts || privacyOn,
    }
  } catch (e) {
    if (e instanceof Stop) return { ok: false, reason: e.reason }
    throw e
  } finally {
    clearTimeout(timer)
    if (signal && onAbort) signal.removeEventListener('abort', onAbort)
    if (context) { try { lib.ms.destroyContext(context) } catch { /* gone */ } }
  }
}

/**
 * Takes the picture. Resolves, never rejects:
 *   { ok: true, blob, type, width, height, ms, copyMs, masked, hideAmounts }
 *   { ok: false, reason }   'unsupported' the self-check failed; 'load' the code did not arrive; 'slow' the copy
 *                           was not done in 2 s (never when `manual`); 'timeout' no picture in 4 s (8 s when
 *                           `manual`); 'aborted' the signal; 'error' anything thrown; 'unmasked' the copy was
 *                           drawn without the mask having run (the picture is dropped: there is none)
 *   hideAmounts  mask the member's amounts (privacy mode masks them whatever this says)
 *   manual       the member asked by button: no 2 s rule, the 8 s stop, longer slices, no wait for typing
 *   signal       an AbortSignal: Send, Close, Cancel and Remove stop a capture with it
 *   typedAt      () => when the member last typed in the panel (performance.now()), 0 for never
 *   skipRight    the width of a panel docked on the right: the picture stops at its left edge
 *   only         one element: the picture is of it alone (the same mask, the same rules)
 *   patient      nobody is waiting for it: no 2 s rule and the 8 s stop, in the short slices, after a pause in typing
 */
export async function takePageShot({ hideAmounts = true, manual = false, signal = null, typedAt = () => 0, skipRight = 0, only = null, patient = false } = {}) {
  try {
    return await run({ hideAmounts: hideAmounts !== false, manual: manual === true, signal, typedAt, skipRight, only, patient: patient === true })
  } catch {
    errors += 1
    return { ok: false, reason: 'error' }
  }
}
