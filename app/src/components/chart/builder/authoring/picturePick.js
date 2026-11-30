// app/src/components/chart/builder/authoring/picturePick.js
//
// ─── ⭐⭐ G1 — A PICTURE OF A CHART FOR ONE CONVERSATION TURN ──────────────────
//
// A member attaches a screenshot (another platform's indicator, a chart they saw) and says
// "build this". The picture rides with THAT turn only, as `{media_type, data}` (base64), and
// the server reads it in the same model call as the words
// (`definition_conversation.picture_of`).
//
// ⛔ NO CLIENT COPY OF THE FILE RULES. The accepted types, the size ceiling and the switch
// live in `api/services/indicator_from_image.py`; a picture the server cannot take comes back
// as a named refusal with the fix in the sentence, and nothing is spent to learn it. The
// `accept` hint below is for the OS file picker, never a gate (the rule `ImageBox.jsx` keeps).

/** A hint for the OS file picker. NOT a gate. */
export const PICTURE_ACCEPT = 'image/png,image/jpeg,image/gif,image/webp'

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
