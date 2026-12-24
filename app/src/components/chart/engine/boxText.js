// app/src/components/chart/engine/boxText.js: engine 152
//
// ⭐⭐ A PINE BOX'S TEXT, WHERE AND AS LARGE AS TRADINGVIEW WRITES IT (`hist-check-502`, `-509`, `-510`, `-511`, NYSE:RDDT 1D, 2026-12-24:
// its own `fillText` calls, font, place and words, beside the box each stands in).
//
//   * `size.auto`, the default, is the largest whole size whose lines fit the box: across, the widest line and a third of the size; down,
//     1.12 sizes a line and 0.35 more (within 1 px of all 47 heights and 64 widths read, 2 to 264 px).
//   * one line is one size below the next; the block is centred, or stands a third of the size inside its edge, and half the border's width.
//   * `text.wrap_auto` breaks at a space where the next word does not fit the width less a quarter of the size, and a word longer than that on
//     a line of its own, letter by letter; a wrapped text is cut at the box, an unwrapped one is not. It breaks nothing at `size.auto`.
//
// ⚰️ An unsized box text was 14 px in every box, its lines two pixels further apart, and `text_wrap` was dropped: a sentence ran on out of its box.
// Pure: the caller measures.

/** Pine's own typeface on TradingView's canvas. */
export const PINE_FONT = "-apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif"

const third = (px) => px / 3

/** The largest whole size at which `lines` fit a `w` by `h` box. @param widthAt1 the widest line's width at 1 px */
export function autoTextSize(widthAt1, n, w, h) {
  const across = Math.floor(w / (widthAt1 + 1 / 3))
  const down = Math.floor((h - 1.5) / (1.12 * n + 0.35))
  return Math.max(1, Math.min(across, down))
}

/** `text` as the lines it is written on in `room` px. A line keeps the space it was broken at where that fits, as TradingView's does. */
export function wrapLines(text, room, measure) {
  const out = []
  for (const para of String(text).split('\n')) {
    let line = ''
    const words = para.split(' ')
    words.forEach((word, k) => {
      const last = k === words.length - 1
      if (line && measure(line + word) > room) { out.push(line); line = '' }
      let rest = word
      while (rest.length > 1 && measure(rest) > room) {
        let n = rest.length - 1
        while (n > 1 && measure(rest.slice(0, n)) > room) n -= 1
        out.push(rest.slice(0, n))
        rest = rest.slice(n)
      }
      line += rest
      if (last) return
      if (measure(`${line} `) > room) { out.push(line); line = '' } else line += ' '
    })
    out.push(line)
  }
  return out
}

/**
 * @param o `{ text, size (px, or null for `size.auto`), wrap, left, right, top, bottom, halign, valign, border, setSize(px), measure(s) }`
 *   `setSize` puts the canvas at a size before `measure` reads it
 * @returns `{ px, lines, clip, x, align, ys }`, each line's middle
 */
export function layoutBoxText(o) {
  const w = o.right - o.left, h = o.bottom - o.top
  let lines = String(o.text).split('\n')
  let px = o.size
  if (px === null) {
    o.setSize(100)
    px = autoTextSize(Math.max(...lines.map((t) => (t ? o.measure(t) : 0))) / 100, lines.length, w, h)
  }
  o.setSize(px)
  const wrapped = o.wrap === 'auto' && o.size !== null
  if (wrapped) lines = wrapLines(o.text, Math.max(1, w - px / 4), o.measure)
  const inset = Math.round(third(px)) + Math.floor((o.border || 0) / 2)
  const block = px * lines.length
  // the words stand a little low on their line, the more the larger they are
  const y0 = (o.valign === 'top' ? o.top + inset : o.valign === 'bottom' ? o.bottom - inset - block : (o.top + o.bottom - block) / 2) + px / 2 + px / 20
  return { px, lines, clip: wrapped, align: o.halign === 'left' ? 'left' : o.halign === 'right' ? 'right' : 'center',
    x: o.halign === 'left' ? o.left + inset : o.halign === 'right' ? o.right - inset : (o.left + o.right) / 2,
    ys: lines.map((_, i) => y0 + i * px) }
}
