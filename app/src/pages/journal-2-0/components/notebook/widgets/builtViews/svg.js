// Built widget views (wave 8, Task 8.14): what every inline-SVG view shares.
//
// Ruling R-31: a chart is laid out in REAL pixels. Its container's width is measured (ResizeObserver) and the SVG's
// viewBox is exactly that wide, so 12 px text is 12 px on a phone and on a wide desktop alike, and a 44 px hit area
// is 44 px. Where nothing can be measured (jsdom, a first render) the width is `W`. A test injects a width with the
// view's `width` prop.
import { useCallback, useEffect, useRef, useState } from 'react'
import { useIsTouch } from '../../../../../../hooks/useBreakpoint'
import { formatCompact } from '../../../../../../lib/presentation/presentationPrimitives'
import { watchSize } from '../../../../lib/watchers'
import { registerShortcuts } from '../../../../../command/shortcutRegistry'

export const W = 600
/** The touch tier's finger floor (tokens.css --tap-min), and the desktop mark size. */
export const TAP = 44
export const MARK = 28

/** How far (px) a width may flip back to one seen recently and still count as a flip, how many reads are kept,
 *  how long a read is remembered, and how long after the last observer event the box is read once more. */
export const FLIP_PX = 20
export const FLIP_READS = 4
export const SEEN_MS = 1000
export const SETTLE_MS = 400
/** A flip pair gets at most this many trailing reads before the narrower width is kept for good (until a real,
 *  non-flip change): a loop the gutter did not remove settles after a few re-measures, never flickers forever. */
export const TRAIL_MAX = 3
/** How long a pair that has had a trailing read is still recognised as a flip pair (its period is ~SEEN_MS). */
export const PAIR_MS = 10000

/**
 * `[ref, width]`: put `ref` on the box the chart fills; `width` is its measured width in px (or `forced`, or W).
 *
 * ⛔ A CALLBACK ref, so a view that first renders empty (no box) and later gets rows still measures its box the
 * moment the box exists. ⛔ It reads `contentRect.width` / `clientWidth` (the box's own content width, never the
 * transformed rect).
 *
 * ⛔ HYSTERESIS (rule H14, a ResizeObserver loop). A scrollbar that appears narrows the box, the narrower chart can
 * make the scrollbar go, the box widens, and so on forever. The built widget's frame reserves its scrollbar gutter
 * (SnapshotFrame `frameGutter`), which removes the usual cause; this guards every other one. A FLIP is a change of
 * FLIP_PX or less to a width seen in the last FLIP_READS reads (each remembered SEEN_MS). On a flip the NARROWER
 * width wins (it fits whether or not the scrollbar is there) and a widen is ignored. Because an ignored widen may
 * have been real (the scrollbar went for good, or the member is dragging the box), the box is read once more
 * SETTLE_MS after the last observer event, and that reading is taken if no flip happened in that window. Every
 * ignored widen arms that read, even in a pair that has had one already, but a PAIR gets at most one trailing read
 * per SEEN_MS: a read asked for sooner waits until the pair's window opens. So a real drag always ends at the box's
 * clientWidth, and a loop the gutter did not remove costs at most TRAIL_MAX re-measures (one a second) before
 * the narrower width is kept until a real, non-flip change resets the pairs.
 * ⛔ The envelope: a flip is a step of FLIP_PX or less. A loop with a larger step (a classic scrollbar at a browser
 * zoom-out, on a cause the frame gutter does not cover) is outside it and is not damped here.
 */
export function useChartWidth(forced) {
  const [measured, setMeasured] = useState(0)
  const current = useRef(0)
  const seen = useRef([])          // [{w, t}]
  const ro = useRef(null)
  const box = useRef(null)
  const timer = useRef(null)
  const lastFlip = useRef(0)
  const trailed = useRef(new Map()) // flip pair -> when it last had a trailing read
  const trailCount = useRef(new Map()) // flip pair -> how many trailing reads it has had
  const pending = useRef(null)      // the flip pair a trailing read is for
  const take = useCallback((w) => {
    if (w <= 0 || w === current.current) return
    current.current = w
    setMeasured(w)
  }, [])
  const read = useCallback((raw) => {
    const w = Math.floor(raw || 0)
    if (w <= 0) return
    const now = Date.now()
    seen.current = seen.current.filter((e) => now - e.t < SEEN_MS)
    const cur = current.current
    const near = cur > 0 && w !== cur && Math.abs(w - cur) <= FLIP_PX
    const pairKey = `${Math.min(w, cur)}:${Math.max(w, cur)}`
    const lastTrail = trailed.current.get(pairKey)
    // A flip: back to a width seen in the last SEEN_MS, or between a pair that had a trailing read in the last
    // PAIR_MS (a slow loop: the trailing read itself spaces it past SEEN_MS).
    const flip = near && (seen.current.some((e) => e.w === w)
      || (typeof lastTrail === 'number' && now - lastTrail < PAIR_MS))
    seen.current = [...seen.current, { w, t: now }].slice(-FLIP_READS)
    // Any observer event pushes the trailing read back (it comes SETTLE_MS after the LAST one).
    if (timer.current) { clearTimeout(timer.current); timer.current = null }
    if (flip) {
      lastFlip.current = now
      const pair = `${Math.min(w, cur)}:${Math.max(w, cur)}`
      if (w < cur) take(w)                         // the narrower width fits either way
      else if ((trailCount.current.get(pair) || 0) < TRAIL_MAX) pending.current = pair // read again once settled
      else trailed.current.set(pair, now)          // capped: the loop is still going, keep recognising the pair
    }
    if (pending.current) {
      // SETTLE_MS after this event, or later if the pair had its trailing read under SEEN_MS ago.
      const last = trailed.current.get(pending.current)
      const wait = Math.max(SETTLE_MS, typeof last === 'number' ? last + SEEN_MS - now : 0)
      timer.current = setTimeout(() => {
        timer.current = null
        const pair = pending.current
        pending.current = null
        if (!pair || !box.current || Date.now() - lastFlip.current < SETTLE_MS) return
        trailed.current.set(pair, Date.now())
        trailCount.current.set(pair, (trailCount.current.get(pair) || 0) + 1)
        take(Math.floor(box.current.clientWidth || 0))
      }, wait)
    }
    if (!flip) {
      if (w !== cur) trailCount.current.clear() // a real change: every pair may re-measure again
      take(w)
    }
  }, [take])
  const ref = useCallback((el) => {
    ro.current?.()
    ro.current = null
    box.current = el
    if (!el || forced > 0) return
    read(el.clientWidth)
    ro.current = watchSize(el, (entries) => {
      const e = entries && entries[0]
      read(e && e.contentRect ? e.contentRect.width : el.clientWidth)
    })
  }, [forced, read])
  useEffect(() => () => {
    ro.current?.()
    if (timer.current) clearTimeout(timer.current)
  }, [])
  const width = forced > 0 ? forced : (measured > 0 ? measured : W)
  return [ref, width]
}

/** The smallest hit area a mark may have on this device: 44 px on the touch tier, 28 px with a mouse. */
export function useHitFloor() {
  return useIsTouch() ? TAP : MARK
}

/**
 * Was the last input a key (Tab, an arrow, Escape) rather than a pointer? A view shows a mark's readout on FOCUS only
 * then: focus that comes back to a mark after a mouse click (a drill panel's Close button) must not leave a readout
 * standing after the pointer has gone. The listeners go on once, in the capture phase, so nothing can stop them.
 */
let lastInput = 'key'
let tracking = false
export function trackInputKind() {
  if (tracking || typeof document === 'undefined') return
  tracking = true
  const pointer = () => { lastInput = 'pointer' }
  // Every key, document capture, through the shared key registry as an OBSERVER (it is handed no event, so it can
  // never answer or stop a key), so the key-listener census sees it.
  registerShortcuts({ 'notebook.inputKind': () => { lastInput = 'key' } })
  document.addEventListener('pointerdown', pointer, true)
  document.addEventListener('mousedown', pointer, true)
  document.addEventListener('touchstart', pointer, { capture: true, passive: true })
}
export const lastInputWasKey = () => lastInput === 'key'

/** The rough width of `text` at `px` (average glyph 0.6 em), for laying out columns before paint. */
export const textW = (text, px = 12) => String(text ?? '').length * px * 0.6

/** A label short enough for `maxW` px, with an ellipsis; the full label stays in the mark's name and title. */
export function clipText(text, maxW, px = 12) {
  const t = String(text ?? '')
  const max = Math.max(3, Math.floor(maxW / (px * 0.6)))
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

/** The width of a name at `px`, letter by letter: each group's widest letter in the app's font (Instrument Sans 500), so
 *  it is never less than what is drawn. One width for every letter (textW) read "Held loser too long" a third too wide,
 *  and a board cut names that had room. */
const LETTERS = [[/W/, 1.1], [/[mM%@\u2014]/, 0.94], [/[A-HK-Z0w&#]/, 0.8], [/[iljI.,:;'!| \u00b7]/, 0.28], [/[tfrJ1()/-]/, 0.5]]
const letterW = (ch) => (LETTERS.find(([re]) => re.test(ch)) || [0, ch > '~' ? 1.1 : 0.62])[1]
export const nameW = (text, px = 12) => [...String(text ?? '')].reduce((sum, ch) => sum + letterW(ch), 0) * px

/** A name cut to `maxW` px by its letters' own widths; whole when it fits. The full name stays in the mark's title. */
export function clipName(text, maxW, px = 12) {
  const all = [...String(text ?? '')]
  if (nameW(text, px) <= maxW) return all.join('')
  let n = all.length
  while (n > 2 && nameW(all.slice(0, n).join(''), px) + letterW('m') * px > maxW) n -= 1
  return `${all.slice(0, n).join('').trimEnd()}…`
}

/** A name on one line when it fits, else on two at the word that leaves them most even (the row has room for `lines`). Each line
 *  is cut only when it alone is too wide. */
export function nameLines(text, maxW, lines = 1, px = 12) {
  const words = String(text ?? '').split(' ')
  if (lines < 2 || words.length < 2 || nameW(text, px) <= maxW) return [clipName(text, maxW, px)]
  const cuts = words.slice(1).map((_, i) => [words.slice(0, i + 1).join(' '), words.slice(i + 1).join(' ')])
  const wide = (pair) => Math.max(...pair.map((t) => nameW(t, px)))
  return cuts.reduce((best, pair) => (wide(pair) < wide(best) ? pair : best)).map((t) => clipName(t, maxW, px))
}

/** `n` evenly spaced positions across [a, b] (one in the middle when there is one). */
export function spread(n, a, b) {
  if (n <= 1) return [(a + b) / 2]
  return Array.from({ length: n }, (_, i) => a + ((b - a) * i) / (n - 1))
}

/** A scale from [lo, hi] onto [a, b]; a flat range maps to the middle. */
export function scale(lo, hi, a, b) {
  const span = hi - lo
  return (v) => (span ? a + ((v - lo) / span) * (b - a) : (a + b) / 2)
}

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))

/** Round values inside [lo, hi], `want` of them or about: 1, 2, 2.5 or 5 times a power of ten apart. */
export function niceTicks(lo, hi, want = 4) {
  if (!(hi > lo)) return Number.isFinite(lo) ? [lo] : []
  const rough = (hi - lo) / Math.max(1, want)
  const pow = 10 ** Math.floor(Math.log10(rough))
  const step = [1, 2, 2.5, 5, 10].map(m => m * pow).find(s => s >= rough * 0.999) || pow * 10
  const out = []
  for (let i = Math.ceil(lo / step - 1e-9); i * step <= hi + step * 1e-9; i += 1) out.push(i === 0 ? 0 : Number((i * step).toPrecision(12)))
  return out
}

/** One axis value, short: "$40K", "-$2.5K", "50%", "+20R". `step`: the distance between ticks, which says how many
 *  decimals tell two of them apart. */
export function axisText(v, fmt, step = 0) {
  const a = Math.abs(v)
  const trim = (x, dp) => String(Number(x.toFixed(dp)))
  const sign = v < 0 ? '-' : ''
  switch (fmt) {
    case 'money': case 'money_whole': case 'money_plain': case 'money_plain_whole':
      if (a >= 1e3) {
        return formatCompact(v, { prefix: '$', trim: true,
          tiers: [{ at: 1e6, suffix: 'M', decimals: step < 1e5 ? 2 : 1 }, { at: 1e3, suffix: 'K', decimals: step % 1e3 ? 1 : 0 }] })
      }
      return `${sign}$${trim(a, a < 10 && step < 1 ? 2 : 0)}`
    case 'pct': case 'pct_signed': return `${trim(v * 100, step && step < 0.01 ? 1 : 0)}%`
    case 'r': return `${v > 0 ? '+' : ''}${trim(v, step && step < 0.1 ? 2 : 1)}R`
    case 'r_plain': return `${trim(v, step && step < 0.1 ? 2 : 1)}R`
    case 'points': case 'points_plain': return `${trim(v, step && step < 1 ? 1 : 0)}%`
    case 'private': return ''
    default: return trim(v, step && step < 0.1 ? 2 : step < 1 ? 1 : 0)
  }
}

/** Which periods get their name under a chart, and where it stands: the last, and back from it at one even step, one in `each` px
 *  at most, as many as have room. `xs`: each period's place, `lo` and `hi`: the edges a name keeps inside. `[{ i, x, side }]`: `side` 'start' or 'end' is a
 *  name that begins or ends at `x` (it would have crossed the edge), else `x` is its middle. Such a name leans in towards the next
 *  one, so two of them need more room than two middles: counted by its width alone "Jun 30, 2026" touched "Aug 26, 2026". */
export function axisNames(names, xs, lo, hi, each = 76, gap = 10, px = 11) {
  const n = names.length
  if (!n) return []
  const wide = nameW(names.reduce((a, b) => (b.length > a.length ? b : a)), px)
  const tight = hi - lo < wide
  const most = Math.max(2, Math.floor((hi - lo) / each))
  const place = (i) => (tight || (xs[i] - wide / 2 >= lo && xs[i] + wide / 2 <= hi) ? { i, x: xs[i], side: null, mid: xs[i] }
    : xs[i] - wide / 2 < lo ? { i, x: lo, side: 'start', mid: lo + wide / 2 } : { i, x: hi, side: 'end', mid: hi - wide / 2 })
  for (let step = 1; step < n && !tight; step += 1) {
    const out = []
    for (let i = n - 1; i >= 0; i -= step) out.unshift(place(i))
    if (out.length <= most && out.every((p, k) => !k || p.mid - out[k - 1].mid >= wide + gap)) return out
  }
  return [place(n - 1)]
}

/** An id safe inside `url(#...)` (React's useId carries colons). */
export const svgId = (raw) => String(raw).replace(/[^A-Za-z0-9_-]/g, '')

/** Line dash patterns, one per measure, so lines never differ by colour alone. */
export const DASHES = ['', '7 4', '2 3']
