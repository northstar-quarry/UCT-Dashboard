/**
 * What a member reads about a note app and its sources, in plain words: how it is doing, what a sync brought, why something was
 * refused, and what connecting one means. The same words in Settings, in the import window and on the Notebook.
 */
import { BUSY_DETAIL } from '../../hooks/useNoteConnectors'
import { ago } from '../trust/brokerWords'

/** Said before every connect, whatever the app needs for it. */
export const oneWay = (label) => `Your ${label} notes come into the Notebook, with their images and files where ${label} allows it. It is one-way: nothing is ever written back to ${label}. You can disconnect at any time, and the notes that came in stay.`
export const iAuthorize = (label) => `I authorize UCT Intelligence to access my ${label} account to import my notes.`

/** Why the server said no. Its own text is a developer's, but for one kind: what cannot be read at all, and why (422). */
export function refused(err, label, otherwise) {
  const { status, detail } = err || {}
  if (status === 409) return BUSY_DETAIL
  if (status === 422 && typeof detail === 'string') return detail
  if (status === 429) return `${label} is busy right now. Try again in a minute.`
  if (status === 502 || status === 503) return `${label} cannot be reached right now. Try again in a few minutes.`
  return otherwise
}

/** { words, level? } of one source. `level`: 3 needs the member, 2 is worth knowing. */
export function sourceState(s) {
  const when = s.lastSyncAt ? ` ${ago(s.lastSyncAt)}` : ''
  if (s.status === 'broken') return { level: 3, words: 'Connect it again: new notes are not coming in' }
  if (s.syncEnabled === false) return { words: 'Syncing is turned off' }
  if (s.queued) return { words: 'Waiting for its turn to sync' }
  if (s.syncing) return { words: 'Syncing now' }
  if (s.lastSyncStatus === 'importing') return { words: s.lastSyncError || 'Still importing' }
  if (s.lastSyncStatus === 'error') return { level: 3, words: `The last sync did not work${when && `, ${when.trim()}`}` }
  if (s.lastSyncStatus === 'warning') return { level: 2, words: `Finished with problems${when}` }
  // Some notes came in and some did not: the server calls that a sync that worked, and says what did not.
  if (s.lastSyncError) return { level: 2, words: `Synced with problems${when}` }
  return { words: when ? `Synced${when}` : 'Not synced yet' }
}

/** "3 new, 1 updated, 40 unchanged" */
export function countWords({ created, updated, skipped, conflicts, sourceDeleted }) {
  const parts = [[created, 'new'], [updated, 'updated'], [skipped, 'unchanged'], [conflicts, conflicts === 1 ? 'conflict' : 'conflicts'], [sourceDeleted, 'removed']]
  return parts.filter(([n]) => n > 0).map(([n, word]) => `${n.toLocaleString('en-US')} ${word}`).join(', ')
}
