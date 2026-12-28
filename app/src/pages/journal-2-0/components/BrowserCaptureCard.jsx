import { useState } from 'react'
import useSWR from 'swr'
import TileCard from '../../../components/TileCard'
import ConfirmModal from './ConfirmModal'
import LoadFailed from './LoadFailed'
import c from './connectors/connections.module.css'

/**
 * Browser Capture connections — the member's revoke door (§16).
 *
 * ⛔ THIS IS THE REVOCATION THAT COUNTS. "Forget this connection" inside the
 * extension only clears the extension's own copy; the credential stays valid
 * server-side, so a stolen copy would still work. Disconnecting HERE marks the
 * row revoked and every capture with it fails on the next request. The
 * distinction is stated in both places rather than left for a member to
 * discover, because a revoke that quietly did not revoke is worse than no
 * button at all.
 *
 * Revocation is per credential: it logs nobody out, rotates no shared secret,
 * and touches no other device.
 */

const URL = '/api/j2/capture/connections'

/**
 * The extension's Chrome Web Store page. The listing is UNLISTED (published 2026-09-26, item
 * `kpogeikeoejgkefdcjdpeoonmbiflnlk`), so this link is the only way a member finds it: the
 * store's search does not show an unlisted item. The same id is pinned server-side in
 * `CAPTURE_EXTENSION_IDS` (api/services/journal_two/capture_auth.py), so a renamed or
 * re-published item needs BOTH changed.
 */
export const CAPTURE_EXTENSION_ID = 'kpogeikeoejgkefdcjdpeoonmbiflnlk'
export const CAPTURE_INSTALL_URL = `https://chromewebstore.google.com/detail/uct-browser-capture/${CAPTURE_EXTENSION_ID}`

const fetcher = (u) => fetch(u, { credentials: 'include' }).then((r) => {
  if (!r.ok) throw new Error(String(r.status))
  return r.json()
})

function when(iso) {
  if (!iso) return null
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric',
  })
}

export default function BrowserCaptureCard() {
  const { data, error, isLoading, mutate } = useSWR(URL, fetcher, { revalidateOnFocus: false })
  const [asking, setAsking] = useState(null)   // the browser about to be disconnected
  const [failed, setFailed] = useState(null)   // the one that could not be
  const connections = data?.connections || []

  const disconnect = async () => {
    setFailed(null)
    try {
      const res = await fetch(`${URL}/${encodeURIComponent(asking.id)}`, { method: 'DELETE', credentials: 'include' })
      if (!res.ok) throw new Error(String(res.status))
      await mutate()
    } catch {
      setFailed(asking)
    }
  }
  const install = (words) => <a href={CAPTURE_INSTALL_URL} target="_blank" rel="noopener noreferrer" className={c.link}>{words}</a>

  return (
    <TileCard icon="link" title="Browser Capture">
      <p className={c.lead}>
        Save links and passages from any page into your Notebook. It cannot read your notes, see your trades or sign in as you.
        {data && (connections.length === 0
          ? <> {install('Install the UCT Browser Capture extension')} for Chrome and choose Connect in it.</>
          : <> On another computer? {install('Get the extension')}.</>)}
      </p>
      {isLoading && <p className={c.lead}>Loading…</p>}
      <LoadFailed compact what="your browser connections" error={error} onRetry={() => mutate()} />
      {failed && <p className={c.said} data-level="3" role="alert">Couldn&rsquo;t disconnect {failed.label}. It can still save to your Notebook. Try again.</p>}
      <ul className={c.rows}>
        {connections.map((x) => (
          <li key={x.id} className={c.row} data-testid="browser-capture-connection">
            <div className={c.who}>
              <span className={c.name}>{x.label}</span>
              {/* Enough to tell two installations apart and disconnect the right one: a date the member recognises, never the key. */}
              <span className={c.note}>
                {when(x.createdAt) && <span>Connected {when(x.createdAt)}</span>}
                <span>{x.lastUsedAt ? `Last used ${when(x.lastUsedAt)}` : 'Not used yet'}</span>
                {x.expired ? <span data-level="2">Expired, connect it again in the extension</span> : when(x.expiresAt) && <span>Works until {when(x.expiresAt)}</span>}
              </span>
            </div>
            <button type="button" className={c.plain} aria-label={`Disconnect ${x.label}`} onClick={() => setAsking(x)}>Disconnect</button>
          </li>
        ))}
      </ul>

      {asking && (
        <ConfirmModal
          title={<span className={c.asked}>{`Disconnect ${asking.label}?`}</span>}
          body="That browser can no longer save to your Notebook. What it saved stays, and you can connect it again from the extension."
          confirmLabel="Disconnect" tone="danger" onConfirm={disconnect} onClose={() => setAsking(null)}
        />
      )}
    </TileCard>
  )
}
