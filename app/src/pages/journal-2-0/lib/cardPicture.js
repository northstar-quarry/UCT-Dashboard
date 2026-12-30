// The pictures a member can save, copy or share: a trade, a day, a month, the Edge score. One card, 1200 x 630, drawn on a canvas in the
// brand's dark look whatever the app's theme is, for it is seen outside the app. ⛔ Gains and losses take the member's OWN up and down
// colours (the pictures had a green and a red of their own, so somebody who reads blue and orange shared green and red); a trade's side
// and how it ended are plain words, and names are written as on the pages.
//
// The same input always draws the same picture: nothing here asks for the date. A value nobody knows is a dash.
import { upDownPalette } from '../../../lib/displayPrefs'
import { DARK_PAIR } from './planColors'

export const DASH = '—'
const W = 1200, H = 630, PAD = 64, FULL = W - PAD * 2
const FACE = '"Instrument Sans", -apple-system, system-ui, "Segoe UI", sans-serif'
// The Signature's own dark set (styles/signature.css), and the flat gold of the wordmark.
const INK = { ground: '#111214', line: '#2a2c31', bright: '#f8f7f3', text: '#ededed', dim: '#a9a59b', brand: '#dcbb5e' }

/** The member's up or down colour for a number; plain for nothing gained, nothing lost, or nothing known. */
export function toneOf(n, plain = INK.text) {
  if (!Number.isFinite(n) || n === 0) return plain
  const [up, down] = DARK_PAIR[upDownPalette(document.documentElement.dataset.updown)]
  return n > 0 ? up : down
}

const font = (weight, px) => `${weight} ${px}px ${FACE}`
function write(ctx, words, x, y, { weight = 500, px = 20, ink = INK.dim, align = 'left' } = {}) {
  ctx.font = font(weight, px)
  ctx.fillStyle = ink
  ctx.textAlign = align
  ctx.textBaseline = 'top'
  ctx.fillText(words, x, y)
}
const widthOf = (ctx, words, weight, px) => { ctx.font = font(weight, px); return ctx.measureText(words)?.width || 0 }

/** Words that fit `room`: smaller first, down to `least`, then cut. */
function fitted(ctx, words, room, weight, px, least) {
  let size = px
  while (size > least && widthOf(ctx, words, weight, size) > room) size -= 1
  let said = words
  while (said.length > 2 && widthOf(ctx, said, weight, size) > room) said = `${said.replace(/…$/, '').slice(0, -1).trimEnd()}…`
  return { said, size }
}

/**
 * card:
 *   aside   what kind of picture it is, top right ("Closed Dec 22, 2026")
 *   title   its name (a symbol, a day, a month); `note` plain words behind it ("Long, win")
 *   figure  { label, text, ink } the one large number; `beside` { text, ink } behind it
 *   line    a sentence under the number
 *   days    one square per day, [number]; `daysNote` the words behind them
 *   cells   [{ label, text, ink, room }] the figures in the last row; `room`: its share of the width (1)
 */
export function drawPicture(ctx, { aside, title, note, figure, beside, line, days, daysNote, cells }) {
  ctx.fillStyle = INK.ground
  ctx.fillRect(0, 0, W, H)
  write(ctx, 'UCT INTELLIGENCE', PAD, 52, { weight: 700, px: 24, ink: INK.brand })
  write(ctx, aside, W - PAD, 54, { px: 22, align: 'right' })

  const name = fitted(ctx, title || DASH, FULL - (note ? 280 : 0), 700, 76, 40)
  write(ctx, name.said, PAD, 118 + (76 - name.size) / 2, { weight: 700, px: name.size, ink: INK.bright })
  if (note) write(ctx, note, PAD + widthOf(ctx, name.said, 700, name.size) + 28, 152, { px: 32 })

  write(ctx, figure.label, PAD, 230, { px: 22 })
  write(ctx, figure.text, PAD, 270, { weight: 700, px: 88, ink: figure.ink || INK.bright })
  if (beside?.text) write(ctx, beside.text, PAD + widthOf(ctx, figure.text, 700, 88) + 32, 310, { weight: 600, px: 36, ink: beside.ink || INK.text })
  if (line) write(ctx, line, PAD, 378, { px: 22 })
  if (days?.length) {
    const side = Math.max(4, Math.min(24, Math.floor((FULL - 270) / days.length) - 4))
    days.forEach((n, i) => { ctx.fillStyle = toneOf(n, INK.dim); ctx.fillRect(PAD + i * (side + 4), 382, side, side) })
    if (daysNote) write(ctx, daysNote, PAD + days.length * (side + 4) + 12, 382 + (side - 20) / 2, { px: 20 })
  }

  ctx.fillStyle = INK.line
  ctx.fillRect(PAD, 432, FULL, 1)
  const shares = cells.reduce((sum, c) => sum + (c.room || 1), 0)
  let x = PAD
  for (const c of cells) {
    const room = (FULL * (c.room || 1)) / shares
    const value = fitted(ctx, c.text, room - 24, 600, 30, 20)
    write(ctx, c.label, x, 458, { px: 20 })
    write(ctx, value.said, x, 488 + (30 - value.size) / 2, { weight: 600, px: value.size, ink: c.ink || INK.text })
    x += room
  }
  write(ctx, 'Navigate the market, effectively.', PAD, 562)
  write(ctx, 'uctintelligence.com', W - PAD, 562, { align: 'right' })
}

/** The picture as a PNG. Rejects where the browser draws nothing. */
export function pictureBlob(card) {
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')
  if (!ctx) return Promise.reject(new Error('Canvas 2D context unavailable'))
  drawPicture(ctx, card)
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('toBlob returned null'))), 'image/png')
  })
}
