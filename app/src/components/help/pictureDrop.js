// Pictures that arrive without a press of a button: pasted from the clipboard, or dropped as files (2026-12-26).
// One watcher, on the panel's own element. Never the document: a paste or a drop anywhere else is the page's own.
// The report form hands what arrives to its picture row (PictureRow.jsx addFile: what "Choose a picture" does); a
// conversation hands it to its reply box (Conversations.jsx).
//
// ⛔ PASTED WORDS ARE LEFT ALONE. A clipboard that carries words (text/plain) is a paste of words, whatever rides
// with it (cells copied from a spreadsheet come with a picture of themselves): the box takes it as it always did.
// The one exception is words that only NAME the picture beside them: "Copy image" in Firefox puts the image's address
// on the clipboard with the image, and a picture file copied in a folder comes with its file name. That paste is the
// picture (wordsNameThePicture, below).
// ⛔ A FILE DROPPED ON THE PANEL NEVER LEAVES THE PAGE. A browser opens a dropped file in the tab when nothing takes
// it, and the member's words would go with the page. A file over the panel is always answered: taken where a
// picture can be added, refused (the "no" cursor) where it cannot.

const kindsOf = (dt) => { try { return Array.from(dt?.types || []) } catch { return [] } }
/** Is this a drag of files (from a folder, the desktop)? A drag of text or of a link is not ours. */
const carriesFiles = (dt) => kindsOf(dt).includes('Files')

const isImage = (f) => String(f?.type || '').startsWith('image/')
const PICTURE_NAME = /\.(png|jpe?g|gif|webp|bmp|heic|heif|avif|tiff?)$/i

/**
 * Do the words on a clipboard only name the picture that rides with them? One line that is an address, the file's
 * own name, or a picture file's name, beside an image, with no table in the clipboard's HTML. Cells copied from a
 * spreadsheet come as a table (and with tabs or line breaks between them), so they stay words.
 */
export function wordsNameThePicture(words, files, html = '') {
  const line = String(words || '').trim()
  if (!line || line.length > 2048 || /[\r\n\t]/.test(line)) return false
  if (!(files || []).some(isImage)) return false
  if (/<table[\s>]/i.test(String(html || ''))) return false
  if (/^(https?:\/\/|data:image\/|blob:|file:\/\/)\S+$/i.test(line)) return true
  return (files || []).some((f) => f?.name && f.name === line) || (PICTURE_NAME.test(line) && line.length <= 255)
}

/** The files a paste carries; [] when it is a paste of words, or of nothing we take. */
export function pastedFiles(clipboard) {
  if (!clipboard) return []
  const read = (kind) => { try { return String(clipboard.getData?.(kind) || '') } catch { return '' } }
  const fromItems = Array.from(clipboard.items || [])
    .filter((i) => i && i.kind === 'file')
    .map((i) => { try { return i.getAsFile() } catch { return null } })
    .filter(Boolean)
  const files = fromItems.length ? fromItems : Array.from(clipboard.files || [])
  const words = read('text/plain')
  if (words.trim() && !wordsNameThePicture(words, files, read('text/html'))) return []
  return files
}

/** The one picture among files: the first image; without one, the first file (the row's own checks then say, in
 *  its own words, that it is not a picture it takes). */
export const firstPicture = (files) => (files || []).find((f) => String(f?.type || '').startsWith('image/')) || (files || [])[0] || null

/**
 * Watches `el` for pictures pasted in it or dropped on it. Returns the function that stops it.
 *   accepts()        may a picture be added right now?
 *   onFiles(files, via)   the files, and how they came: 'paste' | 'drop'
 *   onOver(on)       a file is being dragged over the element and would be taken (true), or no longer is (false)
 */
export function watchPictures(el, { accepts, onFiles, onOver } = {}) {
  if (!el || typeof el.addEventListener !== 'function') return () => {}
  const can = () => { try { return accepts?.() === true } catch { return false } }
  // enter and leave fire for every child the file crosses: it has left only once it is over none of them
  let inside = []
  let over = false
  const setOver = (next) => {
    if (next === over) return
    over = next
    onOver?.(next)
  }

  const onPaste = (e) => {
    const files = pastedFiles(e.clipboardData)
    if (!files.length || !can()) return
    e.preventDefault()
    e.stopPropagation()         // taken here: a listener on the page (Compass's own picture box) does not take it too
    onFiles?.(files, 'paste')
  }
  const onEnter = (e) => {
    if (!carriesFiles(e.dataTransfer)) return
    e.preventDefault()
    e.stopPropagation()
    inside = inside.filter((n) => n !== e.target && el.contains(n))
    inside.push(e.target)
    setOver(can())
  }
  const onMove = (e) => {
    if (!carriesFiles(e.dataTransfer)) return
    e.preventDefault()          // without this the browser never offers the drop, and opens the file instead
    e.stopPropagation()
    const ok = can()
    try { e.dataTransfer.dropEffect = ok ? 'copy' : 'none' } catch { /* a read-only transfer */ }
    setOver(ok)
  }
  const onLeave = (e) => {
    if (!carriesFiles(e.dataTransfer)) return
    inside = inside.filter((n) => n !== e.target && el.contains(n))
    if (!inside.length) setOver(false)
  }
  const onDrop = (e) => {
    if (!carriesFiles(e.dataTransfer)) return
    e.preventDefault()
    e.stopPropagation()         // the page under the panel has its own answers to a dropped file
    inside = []
    setOver(false)
    const files = Array.from(e.dataTransfer.files || [])
    if (files.length && can()) onFiles?.(files, 'drop')
  }

  el.addEventListener('paste', onPaste)
  el.addEventListener('dragenter', onEnter)
  el.addEventListener('dragover', onMove)
  el.addEventListener('dragleave', onLeave)
  el.addEventListener('drop', onDrop)
  return () => {
    el.removeEventListener('paste', onPaste)
    el.removeEventListener('dragenter', onEnter)
    el.removeEventListener('dragover', onMove)
    el.removeEventListener('dragleave', onLeave)
    el.removeEventListener('drop', onDrop)
    setOver(false)
  }
}

/** The attribute a panel carries while a file is over it and would be taken: its stylesheet draws the outline. */
export const DROP_MARK = 'data-report-drop'
/** Puts the mark on `el`, or takes it off. */
export function markDrop(el, on) {
  if (!el) return
  if (on) el.setAttribute(DROP_MARK, '')
  else el.removeAttribute(DROP_MARK)
}
