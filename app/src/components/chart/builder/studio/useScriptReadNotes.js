// app/src/components/chart/builder/studio/useScriptReadNotes.js
//
// ⭐ (2026-12-28) WHAT THE CHART COULD NOT HAND THE PROGRAM IT DRAWS: a read with no data here, with the server's reason
// (`inspect/jsInspection.readNotesOf`). ONE asker for the two places that say it: under the Code tab's status, and on
// the Chat's card of the program drawn on the chart. A read still on its way is asked again (`READ_NOTES_TRIES` times,
// `READ_NOTES_MS` apart); the answer is kept WITH the source it is about and given for that source only, so a note
// about the last program is never shown under the next one.
import { useEffect, useState } from 'react'
import { READ_NOTES_LATE_MS, READ_NOTES_MS, READ_NOTES_TRIES } from './scriptCodeWords'

const notesOf = (r) => (r && Array.isArray(r.notes) ? r.notes.filter((n) => typeof n === 'string' && n) : [])

/**
 * @param {((source: string) => Promise<{pending: boolean, notes: string[]}>)|null} readNotes  the dock's asker
 * @param {string} source  the program on the chart
 * @param {boolean} on     false while what is shown is NOT that program (the member is typing over it)
 * @returns {string[]} the notes for `source`, [] until they are known
 */
export function useScriptReadNotes(readNotes, source, on = true) {
  const [unread, setUnread] = useState({ source: null, notes: [] })
  useEffect(() => {
    if (!on || typeof readNotes !== 'function' || typeof source !== 'string' || !source) return undefined
    let live = true
    let tries = 0
    let id = null
    const ask = async () => {
      let r = null
      try { r = await readNotes(source) } catch { r = null }
      if (!live) return
      tries += 1
      if (r && r.pending && tries < READ_NOTES_TRIES) { id = setTimeout(ask, READ_NOTES_MS); return }
      // (2026-12-31) still pending at the last try: what is late, by name (or nothing), until it arrives
      setUnread({ source, notes: notesOf(r) })
      if (r && r.pending && notesOf(r).length) id = setTimeout(ask, READ_NOTES_LATE_MS)
    }
    id = setTimeout(ask, READ_NOTES_MS)
    return () => { live = false; clearTimeout(id) }
  }, [source, on, readNotes])
  return on && unread.source === source ? unread.notes : []
}
