// app/src/components/chart/builder/authoring/picturePick.js
//
// ─── ⭐⭐ G1 — A PICTURE OF A CHART FOR ONE CONVERSATION TURN ──────────────────
//
// A member attaches a screenshot (another platform's indicator, a chart they saw) and says
// "build this". The picture rides with THAT turn only, as `{media_type, data}` (base64), and
// the server reads it in the same model call as the words
// (`definition_conversation.picture_of`).
//
// ⛔ THE SERVER DECIDES WHAT IS SENT. The accepted types, the size ceiling and the switch live in
// `api/services/indicator_from_image.py`, and `pictureBody` sends whatever it is handed: a picture the server
// cannot take is still the server's to refuse.
//
// (2026-12-21, member-experience audit item 12) BUT A MEMBER IS TOLD WHY, BEFORE THE TURN. A picture the door
// cannot read does not refuse the turn: the door builds from the words alone and says only that the picture could
// not be read. So a file of the wrong kind, or one over the size the door reads, was a turn spent with no reason
// given. `pictureProblem` says the reason when the file is picked, pasted or dropped, and such a file is not
// attached. Its two numbers are the server's, held equal by `tests/test_picture_pick_client.py`.

/** The picture types the door reads (`indicator_from_image.MEDIA_TYPES`). */
export const PICTURE_TYPES = Object.freeze(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
/** The largest picture the door reads, in bytes (`indicator_from_image.MAX_IMAGE_BYTES`). */
export const PICTURE_MAX_BYTES = 5 * 1024 * 1024
/** A hint for the OS file picker. */
export const PICTURE_ACCEPT = PICTURE_TYPES.join(',')
/** Said when the browser could not read the file at all. */
export const PICTURE_UNREADABLE = 'That file could not be read as a picture.'

const shortName = (file) => {
  const n = String((file && file.name) || '').trim()
  return n ? `“${n.length > 40 ? `${n.slice(0, 37)}...` : n}”` : 'That file'
}
const megabytes = (bytes) => {
  const mb = bytes / (1024 * 1024)
  return `${mb >= 10 ? Math.round(mb) : Math.ceil(mb * 10) / 10} MB`
}

/**
 * Why this file cannot be attached, as `{code, text}`, or null when the door can read it.
 * `type`: not one of `PICTURE_TYPES`. `size`: over `PICTURE_MAX_BYTES`. `empty`: nothing in it.
 */
export function pictureProblem(file) {
  if (!file || typeof file !== 'object') return { code: 'empty', text: PICTURE_UNREADABLE }
  const type = String(file.type || '').toLowerCase()
  if (!PICTURE_TYPES.includes(type)) {
    return { code: 'type', text: `${shortName(file)} is not a picture the UCT Agent can read, so it was not attached. Use a PNG, JPEG, GIF or WebP picture, such as a screenshot.` }
  }
  const size = Number(file.size)
  if (size === 0) return { code: 'empty', text: `${shortName(file)} is empty, so it was not attached.` }
  if (size > PICTURE_MAX_BYTES) {
    return { code: 'size', text: `${shortName(file)} is ${megabytes(size)}, and the UCT Agent reads pictures up to ${megabytes(PICTURE_MAX_BYTES)}, so it was not attached. Crop it to the indicator, or save it smaller, then attach it again.` }
  }
  return null
}

/**
 * The picture file a paste carries, or null. Pasted TEXT always wins: a copy from a spreadsheet or a web page
 * carries a picture of the text beside the text, and the member meant the words.
 */
export function pastedPictureFile(clipboard) {
  if (!clipboard) return null
  let text = ''
  try { text = typeof clipboard.getData === 'function' ? String(clipboard.getData('text/plain') || '') : '' } catch { text = '' }
  if (text.trim()) return null
  const files = [...(clipboard.files || [])]
  for (const it of [...(clipboard.items || [])]) {
    if (it && it.kind === 'file' && typeof it.getAsFile === 'function') { const f = it.getAsFile(); if (f && !files.includes(f)) files.push(f) }
  }
  return files.find((f) => f && String(f.type || '').toLowerCase().startsWith('image/')) || null
}

/** Is something being dragged over that holds a file (so the dock should take the drop)? */
export function dragHoldsFile(dataTransfer) {
  const types = dataTransfer && dataTransfer.types ? [...dataTransfer.types] : []
  return types.includes('Files')
}

/** The file a drop carries (the first one; any kind, so a wrong kind is explained and never opened by the browser). */
export function droppedFile(dataTransfer) {
  const files = dataTransfer && dataTransfer.files ? [...dataTransfer.files] : []
  return files[0] || null
}

/**
 * One file from the picker, a paste or a drop, as the turn's picture: `{picture}` when it can be attached, else
 * `{problem}`, the sentence the member reads. Never throws.
 */
export async function takePicture(file, Reader = globalThis.FileReader) {
  const problem = pictureProblem(file)
  if (problem) return { picture: null, problem: problem.text }
  const picture = await readPicture(file, Reader)
  return picture ? { picture, problem: '' } : { picture: null, problem: `${PICTURE_UNREADABLE} Try attaching it again.` }
}

/** The picture as an address a thumbnail can show, or '' for anything that is not one of the door's picture types. */
export function pictureThumb(picture) {
  if (!picture || !PICTURE_TYPES.includes(picture.media_type) || typeof picture.data !== 'string' || !picture.data) return ''
  return `data:${picture.media_type};base64,${picture.data}`
}

/** `data:<type>;base64,<data>` as the turn's picture, or null when it is not one. */
export function pictureFromDataUrl(dataUrl, name = '') {
  const m = /^data:([^;,]+);base64,(.+)$/s.exec(String(dataUrl || ''))
  if (!m) return null
  return { name: String(name || 'picture').slice(0, 80), media_type: m[1], data: m[2] }
}

/** Read a picked file as the turn's picture. Resolves null when it cannot be read. */
export function readPicture(file, Reader = globalThis.FileReader) {
  return new Promise((resolve) => {
    if (!file || typeof Reader !== 'function') { resolve(null); return }
    const reader = new Reader()
    reader.onload = () => resolve(pictureFromDataUrl(reader.result, file.name))
    reader.onerror = () => resolve(null)
    try { reader.readAsDataURL(file) } catch { resolve(null) }
  })
}

/** The picture as the request carries it (`{media_type, data}`), or null: nothing else is sent. */
export function pictureBody(picture) {
  if (!picture || typeof picture !== 'object') return null
  if (typeof picture.media_type !== 'string' || !picture.media_type) return null
  if (typeof picture.data !== 'string' || !picture.data) return null
  return { media_type: picture.media_type, data: picture.data }
}
