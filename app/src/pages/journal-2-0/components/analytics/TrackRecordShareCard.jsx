/**
 * The public track record: a page anyone with the link can read (figures, dollars, the equity line, recent trades: owner
 * decision), so this says what is on it before the member turns it on. A new link stops the old one at once and turning it
 * off takes the page away, so both ask first. The address comes from lib/trackRecordLink.js, as the route does.
 */
import { useState } from 'react'
import useMobileSWR from '../../../../hooks/useMobileSWR'
import MenuButton from '../../board/MenuButton'
import Waiting from '../../board/Waiting'
import { buildTrackRecordUrl } from '../../lib/trackRecordLink'
import ConfirmModal from '../ConfirmModal'
import LoadFailed, { SaveFailed } from '../LoadFailed'
import Toast from '../Toast'
import p from './parts.module.css'
import s from './TrackRecordShareCard.module.css'

const URL = '/api/j2/track-record-link'
const fetcher = (url) => fetch(url, { credentials: 'include' }).then((r) => {
  if (!r.ok) throw new Error(`${r.status}`)
  return r.json()
})

const ASK = {
  POST: { title: 'Make a new link?', body: 'The link you have now stops working at once, for everyone you gave it to. The page stays the same.', confirmLabel: 'Make a new link', tone: 'primary', done: 'New link made.', failed: 'The new link could not be made. The one you have still works.' },
  DELETE: { title: 'Turn the page off?', body: 'Nobody can open it any more. You can make a new link later.', confirmLabel: 'Turn it off', tone: 'danger', done: 'The page is off.', failed: 'The page could not be turned off. The link still works: try again.' },
}

export default function TrackRecordShareCard() {
  const { data, error, isLoading, mutate } = useMobileSWR(URL, fetcher, { revalidateOnFocus: false, refreshInterval: 0 })
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState(null)   // 'POST' | 'DELETE'
  const [failed, setFailed] = useState(null)
  const [said, setSaid] = useState(null)

  const call = async (method, { done = null, failedText }) => {
    setAsking(null)
    setBusy(true)
    setFailed(null)
    try {
      const r = await fetch(URL, { method, credentials: 'include' })
      if (!r.ok) throw new Error(`${r.status}`)
      mutate(await r.json(), { revalidate: false })
      setSaid(done)
    } catch {
      setFailed(failedText)
    } finally {
      setBusy(false)
    }
  }
  const link = data?.token ? buildTrackRecordUrl(data.token) : null
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link)
      setSaid('Link copied.')
    } catch {
      setSaid('Your browser did not let us copy it. Copy the link in the field.')
    }
  }

  return (
    <div className={s.wrap}>
      <p className={p.text}>A page anyone with the link can read: the figures of your share trades, their P&amp;L in dollars, the equity line and the latest of them. Your option trades, your email and your accounts are never on it.</p>
      {error && !data && <LoadFailed what="your public link" error={error} onRetry={mutate} />}
      {isLoading && !data && <Waiting kind="line" />}
      {data && !data.enabled && <button type="button" className={p.btn} disabled={busy} onClick={() => call('POST', { failedText: 'The link could not be made. Try again.' })}>{busy ? 'Making it…' : 'Create my public link'}</button>}
      {data?.enabled && (
        <div className={s.row}>
          <input readOnly value={link || ''} onFocus={(e) => e.target.select()} aria-label="Public track record URL" />
          <button type="button" className={p.btn} onClick={copy}>Copy link</button>
          <a className={p.btn} href={link} target="_blank" rel="noreferrer">Open</a>
          <MenuButton
            label="Options for the public link" className={p.icon} testId="track-menu"
            items={[
              { label: 'Make a new link', icon: 'refresh', off: busy, run: () => setAsking('POST') },
              { label: 'Turn the page off', icon: 'eyeOff', danger: true, off: busy, run: () => setAsking('DELETE') },
            ]}
          />
        </div>
      )}
      {failed && <SaveFailed message={failed} onDismiss={() => setFailed(null)} />}
      {asking && (
        <ConfirmModal
          title={ASK[asking].title} body={ASK[asking].body} confirmLabel={ASK[asking].confirmLabel} tone={ASK[asking].tone}
          onConfirm={() => call(asking, { done: ASK[asking].done, failedText: ASK[asking].failed })} onClose={() => setAsking(null)}
        />
      )}
      <Toast message={said} onDismiss={() => setSaid(null)} />
    </div>
  )
}
