/**
 * Journal 2.0 — Notebook import: post-migration ticker enrichment.
 * Spec: docs/superpowers/specs/2026-09-01-notebook-migration-program-design.md §8.1
 *
 * The offer: "We found N notes mentioning tickers. Want the live chart on
 * them?" Three exports, each a thin wrapper over an EXISTING endpoint —
 * nothing here invents a new mutation channel:
 *  - scanForTickers(noteIds)         -> POST /api/j2/notes/enrichment/scan (new, read-only)
 *  - addChartEmbed(noteId, ticker)   -> POST /api/j2/notes/{id}/embeds (shipped: "Send to Journal")
 *  - removeChartEmbeds(noteId, ids)  -> GET + PUT /api/j2/notes/{id} (shipped: the editor's own save path)
 *
 * ⛔⛔ Reversibility is real, not cosmetic: every chart node carries an id of
 * its own (`attrs.embedId`), so the undo reads the note as it is NOW, takes
 * exactly those nodes out and writes the rest back.
 * ⚰️ It wrote each note back to the body from before a chart instead. With two
 * charts in one note, undone in the order they went in, the second write put
 * the first chart back; and whatever the note had gained since (words from
 * another device, links a second import connected) was written over.
 */
import { usableBaseline } from '../offline/baseline'
import { settleNoteWrite } from '../offline/settleNoteWrite'
import { notebookSchemaHeaders } from '../notebookSchema'
import { buildWidgetEmbedAttrs } from '../widgetEmbedCore'

/**
 * @param {string[]} noteIds
 * @returns {Promise<{candidates: Array<{id: string, title: string, tickers: string[]}>, scanned: number, truncated: boolean}>}
 */
export async function scanForTickers(noteIds) {
  if (!noteIds || noteIds.length === 0) return { candidates: [], scanned: 0, truncated: false }
  const res = await fetch('/api/j2/notes/enrichment/scan', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ noteIds }),
  })
  if (!res.ok) throw new Error(`ticker scan failed (HTTP ${res.status})`)
  return res.json()
}

/**
 * Appends a live chart embed for `ticker` to `noteId`.
 * @returns {Promise<string>} that chart's own id, which `removeChartEmbeds` below takes
 */
export async function addChartEmbed(noteId, ticker) {
  const attrs = buildWidgetEmbedAttrs('chart', { symbol: ticker }, { mode: 'live' })
  const res = await fetch(`/api/j2/notes/${noteId}/embeds`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ attrs }),
  })
  if (!res.ok) {
    let detail = null
    try {
      const body = await res.json()
      detail = typeof body?.detail === 'string' ? body.detail : null
    } catch {
      // non-JSON body — fall back to the bare status
    }
    throw new Error(detail ? `HTTP ${res.status}: ${detail}` : `HTTP ${res.status}`)
  }
  const data = await res.json()
  // ⛔⛔ THE APPEND MOVED THE REVISION — LAND IT. An enrichment run appends to
  // many notes at once, so an unlanded revision here is not one fork, it is one
  // per enriched note the member had unsent work in.
  await settleNoteWrite(noteId, data.note)
  return attrs.embedId
}

/**
 * Takes the charts `embedIds` (what `addChartEmbed` answered) out of one note
 * again, in one write. Everything else in the note stays as it is now; if it
 * changes between the read and the write, the server refuses the write.
 */
export async function removeChartEmbeds(noteId, embedIds) {
  const got = await fetch(`/api/j2/notes/${noteId}`, { credentials: 'include' })
  if (!got.ok) throw new Error(`could not undo (HTTP ${got.status})`)
  const { note } = await got.json()
  const content = note?.bodyJson?.content
  if (!Array.isArray(content)) throw new Error('could not undo (the note could not be read)')
  const kept = content.filter((n) => !(n?.type === 'widgetEmbed' && embedIds.includes(n.attrs?.embedId)))
  if (kept.length === content.length) return   // the member took them out already
  const base = usableBaseline(note.updatedAt)
  const res = await fetch(`/api/j2/notes/${noteId}`, {
    method: 'PUT',
    credentials: 'include',
    // ⛔ S1/H14: a body write declares the schema this bundle can read, or the
    // server refuses this undo on any note carrying a wave-5 type.
    headers: { 'Content-Type': 'application/json', ...(await notebookSchemaHeaders()) },
    body: JSON.stringify({ bodyJson: { ...note.bodyJson, content: kept }, baseUpdatedAt: base || undefined }),
  })
  if (!res.ok) throw new Error(`could not undo (HTTP ${res.status})`)
  // ⛔ The undo is a write like any other: it advanced the revision too.
  await settleNoteWrite(noteId, res)
}
