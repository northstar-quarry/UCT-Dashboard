import { useCallback, useEffect, useState } from 'react'
import useSWR from 'swr'
import TileCard from '../../../components/TileCard'
import ConfirmModal from './ConfirmModal'
import LoadFailed from './LoadFailed'
import CopyRow from './connectors/CopyRow'
import c from './connectors/connections.module.css'

/**
 * Settings → Email to Notebook: the member's private `notes+…@` address, and the one control that retires it.
 *
 * ⛔ THE ADDRESS IS A KEY. Anyone who has it can put notes in this Notebook's Inbox, so the card says so, and a new address is
 * asked about first: the old one stops working at once.
 *
 * ⛔ DARK MEANS ABSENT. While `NOTEBOOK_INBOUND_EMAIL_ENABLED` is off every route answers 404 and this card renders nothing, and
 * nothing BEFORE that answer either: until the first GET says the gate is on, the card cannot know whether the feature exists.
 * But this browser REMEMBERS that it has seen the gate ON (`uct.nb.inboundEmail.gateSeen`, cleared again by a 404), and for a
 * member who has, a failed first read says so instead of making the card vanish from their Settings.
 *
 * ⛔ MINTED ON INTENT, NEVER ON VIEW. GET answers `{"address": null}` until the member creates one; POST creates-or-rotates.
 * Opening Settings to manage a broker must not leave a live key the member never asked for.
 */

export const INBOUND_EMAIL_URL = '/api/j2/inbound-email/address'
const GATE_SEEN_KEY = 'uct.nb.inboundEmail.gateSeen'
function gateSeen() {
  try { return localStorage.getItem(GATE_SEEN_KEY) === '1' } catch { return false }
}
function rememberGate(data) {
  if (data === undefined) return
  try {
    if (data?.dark) localStorage.removeItem(GATE_SEEN_KEY)
    else localStorage.setItem(GATE_SEEN_KEY, '1')
  } catch { /* private mode: the card falls back to the unknown-gate rule */ }
}

export async function inboundEmailFetcher(u) {
  const r = await fetch(u, { credentials: 'include' })
  if (r.status === 404) return { dark: true }
  if (r.status === 402) return { unpaid: true }
  if (!r.ok) throw new Error(String(r.status))
  return r.json()
}

export default function InboundEmailCard() {
  const { data, error, mutate } = useSWR(INBOUND_EMAIL_URL, inboundEmailFetcher, { revalidateOnFocus: false })
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState(null)   // { words, level? }
  const [seenBefore] = useState(gateSeen)
  useEffect(() => { rememberGate(data) }, [data])

  // POST creates the address, or rotates an existing one: the same door for both.
  const post = useCallback(async ({ done, failed }) => {
    setBusy(true); setMessage(null)
    try {
      const res = await fetch(INBOUND_EMAIL_URL, { method: 'POST', credentials: 'include' })
      if (!res.ok) throw new Error(String(res.status))
      await mutate(await res.json(), { revalidate: false })
      setMessage(done && { words: done })
    } catch {
      setMessage({ words: failed, level: 3 })
    } finally {
      setBusy(false)
    }
  }, [mutate])
  const create = () => post({ done: null, failed: 'Could not make your address. Try again.' })
  const rotate = () => post({
    done: 'New address made. The old one no longer works.', failed: 'Could not make a new address. Yours still works. Try again.',
  })

  // No answer yet, or a first answer that was not a 404: the gate is unknown, unless this browser has seen it ON before.
  if (data?.dark) return null
  if (data === undefined && !(error && seenBefore)) return null
  const noAddressYet = !!data && !data.unpaid && !data.address

  return (
    <TileCard icon="upload" title="Email to Notebook">
      <p className={c.lead}>
        Send or forward an email to your private address and it becomes a note in your Notebook&rsquo;s Inbox, with its
        attachments. Keep the address to yourself: anyone who has it can add notes here.
      </p>
      <LoadFailed compact what="your Notebook email address" error={error} onRetry={() => mutate()} />
      {data?.unpaid && <p className={c.lead}>Email to Notebook needs a paid plan.</p>}

      {/* ⛔ Off while the POST is on the wire: it creates OR ROTATES, so a second press would rotate the address the first one
          made, and the address shown would stop working at once. A refusal gives the button back. */}
      {noAddressYet && <div className={c.foot}><button type="button" className={c.btn} disabled={busy} onClick={create}>{busy ? 'Making…' : 'Create my address'}</button></div>}

      {data?.address && (
        <>
          <CopyRow value={data.address} label="Your Notebook email address" what="address" />
          <div className={c.foot}><button type="button" className={`${c.plain} ${c.first}`} disabled={busy} onClick={() => setAsking(true)}>Make a new address</button></div>
        </>
      )}
      {message && <p className={c.said} data-level={message.level} role="status">{message.words}</p>}

      {asking && (
        <ConfirmModal
          title="Make a new address?"
          body="Your current address will stop working immediately. Mail sent to it after this is dropped, not delivered."
          confirmLabel="Make a new address" cancelLabel="Keep this one" tone="danger" onConfirm={rotate} onClose={() => setAsking(false)}
        />
      )}
    </TileCard>
  )
}
