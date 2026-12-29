import { useCallback, useEffect, useRef, useState } from 'react'
import TileCard from '../../../components/TileCard'
import ConfirmModal from './ConfirmModal'
import LoadFailed from './LoadFailed'
import { notebookFlag } from '../lib/offline/notebookFlags'
import { noteShareEndpoint, SHARE_LINKS_ENDPOINT } from '../lib/noteShareLink'
import { PUBLISH_ENDPOINT, publishUndoneMs } from '../lib/notePublishLink'
import { NOTEBOOK_EVENTS, trackNotebookEvent } from '../lib/notebookTelemetry'
import c from './connectors/connections.module.css'

/**
 * Settings → Sharing & publishing (wave 8, lane 8B; ruling D-B8's second door).
 *
 * Every share link and every published page the member has not revoked: its note or folder,
 * when it was made, and whether it works and until when. **Revoke** on every row, which asks first,
 * **Update** on a published folder (the only way a folder page GROWS: ruling D-B6).
 *
 * ⛔ DARK MEANS ABSENT: it renders nothing unless the auth payload latched
 * `j2_share_links_enabled` or `notebook_publish_enabled` ON (ruling D-B9); a tab that has not
 * heard from the server reads as off. Each section shows only while its own gate is on.
 *
 * ⛔ NOT PLAN-GATED, ON PURPOSE (ruling D-B3): a member whose plan lapsed can still see and
 * take down every public link here. Creating one is what is paid, in the editor.
 */
async function requestJson(url, opts = {}) {
  const res = await fetch(url, { credentials: 'include', ...opts })
  let body = null
  try { body = await res.json() } catch { body = null }
  if (!res.ok) throw new Error(String(res.status))
  return body || {}
}

const day = (iso) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

// Why an address shows nothing while nobody revoked it.
const OFF_WORDS = {
  'note in trash': 'Not live, the note is in Trash',
  'note archived': 'Not live, the note is archived',
  'note deleted': 'Not live, the note was deleted',
  'folder deleted': 'Not live, the folder was deleted',
}
function State({ of: x }) {
  if (x.state === 'active') return <span>{x.expiresAt ? `Live until ${day(x.expiresAt)}` : 'Live, no end date'}</span>
  return <span data-level="2">{x.state === 'expired' ? `Expired ${day(x.expiresAt)}`.trim() : OFF_WORDS[x.state] || 'Not live'}</span>
}

export default function SharingCard() {
  const shareOn = notebookFlag('j2_share_links_enabled') === true
  const publishOn = notebookFlag('notebook_publish_enabled') === true
  if (!shareOn && !publishOn) return null
  return (
    <TileCard icon="link" title="Sharing & publishing">
      <SharingList shareOn={shareOn} publishOn={publishOn} />
    </TileCard>
  )
}

function SharingList({ shareOn, publishOn }) {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [shares, setShares] = useState([])
  const [pubs, setPubs] = useState([])
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState(null)   // { share } or { page }: about to be revoked
  const [said, setSaid] = useState(null)       // { words, level? }
  // ⛔ Final review M-1: Revoke REMOVES its own row, and the button that held focus goes with it. Focus then goes to the list
  // (named, so a screen reader says what it is and how many rows remain), or, when that was the last row, to the sentence that
  // says there are none.
  const listRef = useRef(null)
  const emptyRef = useRef(null)

  const load = useCallback(async () => {
    try {
      const body = await requestJson(publishOn ? PUBLISH_ENDPOINT : SHARE_LINKS_ENDPOINT)
      setShares(shareOn && Array.isArray(body.shares) ? body.shares : [])
      setPubs(publishOn && Array.isArray(body.publications) ? body.publications : [])
      setError(null)
    } catch (e) {
      setError(e)
    } finally {
      setLoading(false)
    }
  }, [shareOn, publishOn])

  useEffect(() => { load() }, [load])

  const run = async (fn, otherwise) => {
    if (busy) return
    setBusy(true); setSaid(null)
    try { setSaid({ words: await fn() }) } catch { setSaid({ words: otherwise, level: 3 }) } finally { setBusy(false) }
  }

  const revokeShare = (s) => run(async () => {
    await requestJson(noteShareEndpoint(s.noteId), { method: 'DELETE' })
    setShares((prev) => prev.filter((x) => x.token !== s.token))
    return `Link to "${s.title || 'Untitled'}" revoked. It no longer works.`
  }, `Couldn't revoke the link to "${s.title || 'Untitled'}". It still works. Try again.`)

  const revokePub = (p) => run(async () => {
    await requestJson(`${PUBLISH_ENDPOINT}/${encodeURIComponent(p.slug)}`, { method: 'DELETE' })
    setPubs((prev) => prev.filter((x) => x.slug !== p.slug))
    const undoneMs = publishUndoneMs(p)
    if (undoneMs != null) trackNotebookEvent(NOTEBOOK_EVENTS.TRUST_INCIDENT, { kind: 'publish_undone', ms: undoneMs })
    return `"${p.name}" unpublished. The page no longer works.`
  }, `Couldn't unpublish "${p.name}". The page still works. Try again.`)

  const updatePub = (p) => run(async () => {
    const b = await requestJson(`${PUBLISH_ENDPOINT}/${encodeURIComponent(p.slug)}/refresh`, { method: 'POST' })
    const next = b.publication || {}
    setPubs((prev) => prev.map((x) => (x.slug === p.slug ? { ...x, ...next } : x)))
    const n = typeof next.memberCount === 'number' ? next.memberCount : p.memberCount
    return `"${p.name}" updated. The page now shows ${n} ${n === 1 ? 'note' : 'notes'}.`
  }, `Couldn't update "${p.name}". The page shows what it showed before. Try again.`)

  if (loading) return <p className={c.lead} role="status">Loading…</p>
  if (error) return <LoadFailed compact what="your share links and published pages" error={error} onRetry={load} />

  const { share, page } = asking || {}
  return (
    <>
      <p className={c.lead}>
        Anyone with one of these addresses can read the note or folder without signing in, until you revoke it.
      </p>
      {shares.length + pubs.length === 0 ? (
        <p ref={emptyRef} tabIndex={-1} className={c.lead}>You have no share links or published pages.</p>
      ) : (
        <ul ref={listRef} tabIndex={-1} className={c.rows} aria-label="Your share links and published pages">
          {shares.map((s) => (
            <li key={`s:${s.token}`} className={c.row}>
              <div className={c.who}>
                <span className={c.name}>{s.title || 'Untitled'}</span>
                <span className={c.note}>
                  <span>Share link</span><State of={s} /><span>Made {day(s.createdAt)}</span>
                  {/* Which live links show account figures, at a glance. */}
                  <span data-share-pnl={s.hidePnl === true ? 'hidden' : 'shown'}>
                    {s.hidePnl === true ? 'P&L widgets and images hidden' : 'P&L widgets and images shown'}
                  </span>
                </span>
              </div>
              <button type="button" className={c.plain} disabled={busy} onClick={() => setAsking({ share: s })}
                aria-label={`Revoke the share link to "${s.title || 'Untitled'}"`}>
                Revoke
              </button>
            </li>
          ))}
          {pubs.map((p) => (
            <li key={`p:${p.slug}`} className={c.row}>
              <div className={c.who}>
                <span className={c.name}>{p.name}</span>
                <span className={c.note}>
                  <span>{p.kind === 'folder' ? 'Published folder' : 'Published note'}</span><State of={p} /><span>Made {day(p.createdAt)}</span>
                  {p.kind === 'folder' && typeof p.memberCount === 'number' && <span>{`${p.memberCount} of up to ${p.memberCap || 500} notes`}</span>}
                </span>
                {p.kind === 'folder' && <span className={c.note}>A note added to the folder appears when you update the page.</span>}
              </div>
              <div className={c.acts}>
                {p.kind === 'folder' && (
                  <button type="button" className={c.btn} disabled={busy} onClick={() => updatePub(p)}
                    aria-label={`Update the published folder "${p.name}"`}>
                    Update
                  </button>
                )}
                <button type="button" className={c.plain} disabled={busy} onClick={() => setAsking({ page: p })}
                  aria-label={`Revoke the published ${p.kind === 'folder' ? 'folder' : 'note'} "${p.name}"`}>
                  Revoke
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className={c.said} data-level={said?.level} role="status" aria-live="polite">{said?.words}</p>

      {asking && (
        <ConfirmModal
          title={<span className={c.asked}>{share ? `Revoke the link to “${share.title || 'Untitled'}”?` : `Take “${page.name}” off the web?`}</span>}
          body={`The address stops working at once, for everybody who has it. ${page?.kind === 'folder' ? 'The folder and its notes stay' : 'The note stays'} in your Notebook.`}
          confirmLabel="Revoke" tone="danger" onConfirm={() => (share ? revokeShare(share) : revokePub(page))}
          onClose={() => setAsking(null)} fallbackFocus={() => listRef.current || emptyRef.current}
        />
      )}
    </>
  )
}
