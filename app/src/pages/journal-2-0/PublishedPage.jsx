import { Link, useParams } from 'react-router-dom'
import { PUBLISHED_ENDPOINT, publishedPath } from './lib/notePublishLink'
import UIcon from '../../components/ui/UIcon'
import ReadOnlyNote from './public/ReadOnlyNote'
import PublicPage from './public/PublicPage'
import usePublicRead from './public/usePublicRead'
import styles from './SharedNotePage.module.css'

/**
 * 🔴 THE FAR END OF A PUBLISHED NOTE OR FOLDER — public, read-only, shell-less (wave 8, lane 8B).
 *
 * `/p/:slug` is a published note, or a published folder's index; `/p/:slug/n/:pid` is one note
 * inside a published folder (`pid` is the note's id WITHIN the publication, never a member's
 * note id). Both are routed in App.jsx outside AuthGuard: a stranger is never sent to a login.
 *
 * What reaches this page was decided by the server's ONE reducer
 * (`api/services/journal_two/public_note_payload.py`, publish mode): no Ask answers, no
 * citation chips, no properties, tags or ticker, no file attachments, no other notes' titles or
 * ids (a link to another note of the SAME published folder arrives as a link to its page), the
 * market-data line where the owner's legal sign-off says a vendor's content may not be shown,
 * and no author identity. It renders through the same `public/ReadOnlyNote.jsx` a share link
 * does, so the two public surfaces cannot drift into two renderings.
 *
 * ⛔ The page says `noindex` and `no-referrer` in every state (PublicPageMeta); the server
 * says it too, in headers, on the HTML and on every API response.
 */
// One sentence for every dead page: unknown, unpublished, expired, trashed, archived and switched off all answer the same 404
// on the server.
const GONE = {
  title: 'This page is no longer available', why: 'It may have expired, or been unpublished or removed.', testId: 'published-page-gone',
}

export default function PublishedPage() {
  const { slug, pid } = useParams()
  const at = `${PUBLISHED_ENDPOINT}/${encodeURIComponent(slug || '')}`
  const read = usePublicRead(pid ? `${at}/n/${encodeURIComponent(pid)}` : at)
  const data = read.body
  const folder = data?.kind === 'folder' && Array.isArray(data.notes)
  const known = folder || (data?.kind === 'note' && data.note)
  return (
    <PublicPage read={read.status === 'ok' && !known ? { ...read, status: 'gone' } : read} gone={GONE}
      title={folder ? (data.title || 'Published notes') : (data?.note?.title || 'Untitled')} made="Published with" testId="published-page">
      {folder
        ? <FolderIndex slug={slug} title={data.title} notes={data.notes} />
        : (
          <>
            {data?.folder && (
              <nav className={styles.crumbs} aria-label="Published folder">
                <Link className={styles.crumbLink} to={data.folder.path || publishedPath(slug)}>
                  <UIcon name="chevronLeft" size={16} gold={false} /> {data.folder.title}
                </Link>
              </nav>
            )}
            <ReadOnlyNote note={data?.note} />
          </>
        )}
    </PublicPage>
  )
}

function FolderIndex({ slug, title, notes }) {
  return (
    <div className={styles.column}>
      <h1 className={styles.title}>{title || 'Published notes'}</h1>
      {notes.length === 0 ? (
        <p className={styles.subtitle}>This folder has no published notes yet.</p>
      ) : (
        <ul className={styles.index} aria-label={`Notes in ${title || 'this folder'}`}>
          {notes.map((n) => (
            <li key={n.pid} className={styles.indexItem}>
              <Link className={styles.indexLink} to={publishedPath(slug, n.pid)}>{n.title || 'Untitled'}</Link>
              {n.updatedAt && <span className={styles.indexDate}>{dateText(n.updatedAt)}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function dateText(iso) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `Updated ${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`
}
