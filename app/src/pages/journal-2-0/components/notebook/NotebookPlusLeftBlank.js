// "New note" and "Quick note" make the note before it opens (the editor needs its id), so one that is left with nothing
// in it stayed behind as an empty "Untitled". It goes to the Trash again. A lazy chunk: asked for only when a blank note
// that nothing was put in has just been left (tabs/NotebookTab.jsx).
// ⛔ ANY DOUBT KEEPS THE NOTE: words this device has not sent yet, a device or a server that could not be asked, a copy on
// the server that was written to since the note was made, or the note being on screen again.
import { checkUnsentWork } from '../../lib/noteBatch'
import { forgetLastNote } from '../../lib/captureTargets'

const blank = (v) => typeof v !== 'string' || !v.trim()
const none = (v) => !v || Object.keys(v).length === 0

/** Whether the server's copy is still the empty note that was made: no write since, and nothing in it. `named`: it was made with a title
 *  and a ticker ("Save to Notebook"), which say nothing about what was put in. */
export function isStillBlank(note, made, named = false) {
  return Boolean(note && made && made.updatedAt) && note.updatedAt === made.updatedAt
    && (named || (blank(note.title) && !note.ticker)) && blank(note.bodyPlain) && !note.heroImageUrl && !note.isFavorite && !note.locked
    && !note.dailyDate && none(note.tags) && none(note.propertiesJson)
}

const onScreen = (id) => {
  const at = new URLSearchParams(window.location.search)
  return at.get('note') === id || at.get('side') === id
}

/** Trash the blank note `made` (the note as its create returned it) if nothing was ever put in it. Never throws.
 *  @returns {Promise<'gone' | 'open' | 'kept'>} `open`: still blank, but the address names it, so it may be left again. */
export async function removeIfLeftBlank(made, { check = checkUnsentWork, isOnScreen = onScreen, named = false } = {}) {
  const url = `/api/j2/notes/${encodeURIComponent(made?.id || '')}`
  try {
    const { unsent, unchecked } = await check([made.id])
    if (unsent.size || unchecked.size) return 'kept'
    const res = await fetch(url, { credentials: 'include' })
    if (!res.ok || !isStillBlank((await res.json())?.note, made, named)) return 'kept'
    if (isOnScreen(made.id)) return 'open'
    if (!(await fetch(url, { method: 'DELETE', credentials: 'include' })).ok) return 'kept'
    forgetLastNote(made.id)      // or a price saved from a chart next would go into it
    return 'gone'
  } catch {
    return 'kept'
  }
}
