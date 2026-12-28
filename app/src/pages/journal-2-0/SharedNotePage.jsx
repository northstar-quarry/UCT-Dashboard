import { useParams } from 'react-router-dom'
import { SHARED_NOTE_ENDPOINT } from './lib/noteShareLink'
import ReadOnlyNote from './public/ReadOnlyNote'
import PublicPage from './public/PublicPage'
import usePublicRead from './public/usePublicRead'

/**
 * 🔴 THE FAR END OF A NOTE SHARE LINK — public, read-only, shell-less.
 *
 * Renders the sanitized payload from `GET /api/j2/shared/{token}` through the ONE public
 * rendering (`public/ReadOnlyNote.jsx`, shared with published pages). What reaches this
 * page was decided by the server's ONE reducer
 * (`api/services/journal_two/public_note_payload.py`, share mode): no note ids, no other
 * notes' titles, no file attachments, and the market-data line where the owner's legal
 * sign-off says a vendor's content may not be shown. Attachment URLs arrive already
 * rewritten to the token-scoped proxy.
 *
 * ⛔ The page makes NO request but the payload (and the payload's own proxied images).
 * A `noteLink` arrives as plain text, which is what keeps `NoteLinkView` — and its
 * `/api/j2/notes/link-targets` read with the VIEWER's cookie — off this page
 * (rail: SharedNotePage.publicRequests.test.jsx).
 */
// One sentence for every dead link: unknown, revoked, expired, trashed, archived and switched off all answer the same 404 on
// the server, so the page cannot (and must not) say which.
const GONE = {
  title: 'This link is no longer available', why: 'It may have expired, or the note may have been unshared or removed.', testId: 'shared-note-gone',
}

export default function SharedNotePage() {
  const { token } = useParams()
  const read = usePublicRead(`${SHARED_NOTE_ENDPOINT}/${encodeURIComponent(token || '')}`)
  const note = read.body?.note
  return (
    <PublicPage read={read.status === 'ok' && !note ? { ...read, status: 'gone' } : read} gone={GONE} title={note?.title || 'Untitled'} made="Written in" testId="shared-note">
      <ReadOnlyNote note={note} />
    </PublicPage>
  )
}
