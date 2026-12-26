// The bytes of a report's picture (Release 3 spec C4). In the capture's lazy chunk (shot/pageShot.js re-exports the
// two the panel needs, so the panel reaches this file through one dynamic import).
//
// ⛔ A PICTURE NEVER LEAVES AS IT CAME. A page capture is encoded here; a file the member chose is REDRAWN through a
// canvas (its EXIF, its place and its camera never leave the device); and a picture with the member's boxes on it is
// flattened, so a "Hide" box is black pixels in the file and never data sent beside it.
// ⛔ WHY 900 KB: with the multipart wrapper the request stays under the front door's replay limit (1 MB,
// api/front_app.py REPLAY_BODY_MAX), so an upload can be replayed across a deploy.

export const ENCODE = Object.freeze({ MAX_BYTES: 900 * 1024, MAX_EDGE: 2000, MAX_PIXELS: 3_000_000, MAX_SCALE: 1.5 })
/** WebP first; the same steps in JPEG where the browser has no WebP encoder. */
export const QUALITIES = Object.freeze([0.82, 0.7, 0.55, 0.4])
/** What "Choose a picture" takes. */
export const CHOSEN_TYPES = Object.freeze(['image/png', 'image/jpeg', 'image/webp'])
export const HIGHLIGHT_INK = '#ffd60a'
export const HIDE_INK = '#000'

/** How many canvas pixels one CSS pixel becomes: never more than the screen has, than 1.5, than 2000 px on the long
 *  side, or than 3 million pixels in all. (1440 x 900 at 1x: 1. 2560 x 1440 at 1x: 0.78.) */
export function fitScale(w, h, dpr) {
  const width = Math.max(1, Number(w) || 1)
  const height = Math.max(1, Number(h) || 1)
  return Math.min(Number(dpr) > 0 ? Number(dpr) : 1, ENCODE.MAX_SCALE, ENCODE.MAX_EDGE / Math.max(width, height),
    Math.sqrt(ENCODE.MAX_PIXELS / (width * height)))
}

function newCanvas(w, h) {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(w))
  canvas.height = Math.max(1, Math.round(h))
  return canvas
}

const toBlob = (canvas, type, quality) => new Promise((resolve) => {
  try { canvas.toBlob((blob) => resolve(blob || null), type, quality) } catch { resolve(null) }
})

/** One run down the quality steps in one type: { blob } when a step fits, { other: true } when the browser answers
 *  in another type than asked (it has no encoder for this one), {} when nothing fits. */
async function ladder(canvas, type) {
  for (const quality of QUALITIES) {
    const blob = await toBlob(canvas, type, quality)
    if (!blob) return {}
    if (blob.type !== type) return { other: true }
    if (blob.size <= ENCODE.MAX_BYTES) return { blob }
  }
  return {}
}

async function encodeOnce(canvas) {
  let type = 'image/webp'
  let step = await ladder(canvas, type)
  if (step.other) {
    type = 'image/jpeg'
    step = await ladder(canvas, type)
  }
  return step.blob ? { blob: step.blob, type } : null
}

/** A canvas as the picture's bytes: { blob, type }, 900 KB at most, or null when it cannot be made that small. */
export async function encodeCanvas(canvas) {
  if (!canvas || !canvas.width || !canvas.height) return null
  const first = await encodeOnce(canvas)
  if (first) return first
  // still too big: once more at three quarters of its size
  let smaller = null
  try {
    smaller = newCanvas(canvas.width * 0.75, canvas.height * 0.75)
    smaller.getContext('2d').drawImage(canvas, 0, 0, smaller.width, smaller.height)
  } catch { return null }
  return encodeOnce(smaller)
}

/** A blob or a file as something a canvas can draw: { source, width, height, close }. Throws when it is no picture. */
async function decode(blob) {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' })
      return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => { try { bitmap.close?.() } catch { /* gone */ } } }
    } catch { /* an engine without the option, or a file it cannot read: the <img> way below says which */ }
  }
  const url = URL.createObjectURL(blob)
  try {
    const img = new Image()
    img.decoding = 'async'
    img.src = url
    await img.decode()
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => {} }
  } finally { URL.revokeObjectURL(url) }
}

/**
 * A file the member chose, redrawn: { blob, type, width, height }, or null when it is not a picture we can use
 * (CHOSEN_BAD). At most 2000 px on a side and 3 million pixels. Never throws.
 */
export async function normalizeChosen(file) {
  if (!file || !CHOSEN_TYPES.includes(file.type)) return null
  let picture = null
  try {
    picture = await decode(file)
    if (!picture.width || !picture.height) return null
    const fit = Math.min(1, ENCODE.MAX_EDGE / Math.max(picture.width, picture.height),
      Math.sqrt(ENCODE.MAX_PIXELS / (picture.width * picture.height)))
    const canvas = newCanvas(picture.width * fit, picture.height * fit)
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#fff'          // a see-through PNG gets paper behind it (JPEG has no see-through)
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(picture.source, 0, 0, canvas.width, canvas.height)
    const out = await encodeCanvas(canvas)
    return out ? { blob: out.blob, type: out.type, width: canvas.width, height: canvas.height } : null
  } catch { return null } finally { picture?.close() }
}

/** A frame `t` pixels thick just inside the rectangle (x0, y0) to (x1, y1). */
function frame(ctx, x0, y0, x1, y1, t, ink) {
  const w = x1 - x0
  const h = y1 - y0
  if (w <= 0 || h <= 0) return
  const side = Math.max(1, Math.min(t, Math.floor(Math.min(w, h) / 2) || 1))
  ctx.fillStyle = ink
  ctx.fillRect(x0, y0, w, side)
  ctx.fillRect(x0, y1 - side, w, side)
  ctx.fillRect(x0, y0 + side, side, h - 2 * side)
  ctx.fillRect(x1 - side, y0 + side, side, h - 2 * side)
}

/**
 * The bytes that are uploaded: the picture with the member's boxes drawn INTO it, in the order they were made.
 *   hide       a solid black rectangle, rounded out to whole pixels
 *   highlight  a yellow line max(3, round(width / 400)) px thick with a 1 px black line outside it
 * No boxes: the same blob comes back (no second encode). Null when the flattened picture cannot be made: the caller
 * then uploads NOTHING (never the picture without its boxes). Never throws.
 */
export async function flattenPicture(blob, boxes) {
  if (!blob) return null
  if (!Array.isArray(boxes) || boxes.length === 0) return blob
  let picture = null
  try {
    picture = await decode(blob)
    const W = picture.width
    const H = picture.height
    if (!W || !H) return null
    const canvas = newCanvas(W, H)
    const ctx = canvas.getContext('2d')
    ctx.drawImage(picture.source, 0, 0, W, H)
    const line = Math.max(3, Math.round(W / 400))
    for (const b of boxes) {
      const x0 = Math.max(0, Math.floor(b.x * W))
      const y0 = Math.max(0, Math.floor(b.y * H))
      const x1 = Math.min(W, Math.ceil((b.x + b.w) * W))
      const y1 = Math.min(H, Math.ceil((b.y + b.h) * H))
      if (b.tool === 'hide') {
        ctx.fillStyle = HIDE_INK
        ctx.fillRect(x0, y0, x1 - x0, y1 - y0)
      } else {
        frame(ctx, x0 - 1, y0 - 1, x1 + 1, y1 + 1, 1, '#000')
        frame(ctx, x0, y0, x1, y1, line, HIGHLIGHT_INK)
      }
    }
    const out = await encodeCanvas(canvas)
    return out ? out.blob : null
  } catch { return null } finally { picture?.close() }
}
