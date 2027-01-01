import { useEffect, useState, useCallback, useRef } from 'react'
import useSWR from 'swr'
import TileCard from '../../../components/TileCard'
import UIcon from '../../../components/ui/UIcon'
import { useAuth } from '../../../context/AuthContext'
import { PurchaseSurface, canSellOnWeb } from '../../../lib/billingMode'
import { dateWord } from '../../../lib/journal-2-0'
import useBrokerWarming from '../hooks/useBrokerWarming'
import BrokerImportingBanner from './BrokerImportingBanner'
import ConfirmModal from './ConfirmModal'
import LoadFailed from './LoadFailed'
import { CancelButton, FormWindow, MainButton } from './formParts'
import f from './formParts.module.css'
import { brokerName, brokerState, broughtWords, isCut, refusedWords, syncCounts } from './trust/brokerWords'
import c from './connectors/connections.module.css'

/**
 * Brokerage connections (SnapTrade) — Settings panel.
 *
 * Flow: consent → SnapTrade Connection Portal (full redirect) → return to
 * /settings?broker=connected → refresh accounts. Premium-gated; status is
 * readable by anyone so the upsell + "not available" states render.
 *
 * Each account is a row: its name (renamed in place), its broker, how it is doing
 * (trust/brokerWords.js, the same words as on the Journal) and whether it syncs.
 */
export default function BrokerConnectionsCard() {
  const { isPaid, startCheckout } = useAuth()
  const { warming, broker: warmingBroker } = useBrokerWarming()
  // That hook asks for the state again and again while the page is open, this card only when something was done in it. The time of the last
  // look for new trades is taken from there (a cache read): "Trades checked 4 minutes ago" would grow old although the looks go on.
  const { data: polled } = useSWR('/api/j2/broker/status', null)
  const [status, setStatus] = useState(null)
  const [readError, setReadError] = useState(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [connecting, setConnecting] = useState(false)   // the consent window is open ('again': for an account that is here)
  // Disconnect asks in the page (ConfirmModal), never a native window.confirm: the phone shells cannot show one,
  // and the destructive half (also delete what was imported) is a separate, unticked choice inside the same dialog.
  const [confirmDisconnect, setConfirmDisconnect] = useState(false)
  const [purgeTrades, setPurgeTrades] = useState(false)
  const [error, setError] = useState(null)
  const [said, setSaid] = useState(null)            // what the last sync brought
  const [dupFlags, setDupFlags] = useState(null)    // null = not loaded

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/j2/broker/status', { credentials: 'include' })
      if (!r.ok) throw new Error(`${r.status}`)
      setStatus(await r.json())
      setReadError(null)
    } catch (e) {
      setReadError(e)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  // Returning from the SnapTrade portal → import the just-connected accounts.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (params.get('broker') !== 'connected') return
    // An account that was deleted here comes back when its member makes that very connection, not when one that is here is connected again.
    const made = params.get('again') ? null : params.get('connection_id')
    let cancelled = false
    ;(async () => {
      setBusy(true)
      const failed = 'Your broker is connected, but the first import did not work. Press Sync now to try again.'
      try {
        const rr = await fetch(`/api/j2/broker/accounts/refresh${made ? `?connection=${encodeURIComponent(made)}` : ''}`, {
          method: 'POST', credentials: 'include',
        })
        if (!rr.ok) {
          setError(refusedWords(rr.status, 'Your accounts did not come in. Connect your broker again.'))
        } else {
          // First connect → full historical backfill; show what landed.
          const r = await fetch('/api/j2/broker/sync?full=1', { method: 'POST', credentials: 'include' })
          if (r.ok) setSaid(broughtWords(syncCounts(await r.json())))
          else setError(refusedWords(r.status, failed))
        }
      } catch {
        setError(failed)
      }
      params.delete('broker')
      params.delete('again')
      const qs = params.toString()
      window.history.replaceState({}, '', window.location.pathname + (qs ? `?${qs}` : ''))
      if (!cancelled) { await load(); setBusy(false) }
    })()
    return () => { cancelled = true }
  }, [load])

  // Self-heal: connection exists but ZERO accounts are mapped on our side —
  // the stranded state left behind when a portal return never reached this
  // card's handler. Import the accounts once on sight. One that was deleted
  // here stays away (service.refresh_accounts), but another may have come.
  const autoRefreshed = useRef(false)
  useEffect(() => {
    if (autoRefreshed.current) return
    if (!status?.connected || (status.accounts || []).length > 0) return
    const params = new URLSearchParams(window.location.search)
    if (params.get('broker') === 'connected') return // return-effect owns this
    autoRefreshed.current = true
    ;(async () => {
      setBusy(true)
      try {
        const r = await fetch('/api/j2/broker/accounts/refresh', {
          method: 'POST', credentials: 'include',
        })
        if (r.ok) {
          const sr = await fetch('/api/j2/broker/sync?full=1&force=1', { method: 'POST', credentials: 'include' })
          if (sr.ok) setSaid(broughtWords(syncCounts(await sr.json())))
        }
      } catch { /* status reload below still reflects reality */ }
      await load()
      setBusy(false)
    })()
  }, [status, load])

  const toggleSync = async (acct) => {
    setError(null)
    try {
      const r = await fetch(`/api/j2/broker/accounts/${acct.id}`, {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ syncEnabled: !acct.syncEnabled }),
      })
      if (!r.ok) throw new Error(`${r.status}`)
    } catch {
      setError(`Couldn't turn syncing ${acct.syncEnabled ? 'off' : 'on'} for ${acct.accountName || brokerName(acct)}. Try again.`)
    }
    load()
  }

  const syncNow = async () => {
    setBusy(true); setError(null); setSaid(null)
    const failed = 'The sync did not work. Try again in a few minutes.'
    try {
      // full=1 re-fetches ALL history (catches activities SnapTrade backfilled
      // after the first sync, e.g. options); force=1 also bypasses the cooldown.
      // A sync asks only about the accounts that are here. With none yet, they are asked for first, as the card says.
      const none = !(status?.accounts || []).length
      const asked = none ? await fetch('/api/j2/broker/accounts/refresh', { method: 'POST', credentials: 'include' }) : null
      const r = asked && !asked.ok ? asked : await fetch('/api/j2/broker/sync?full=1&force=1', { method: 'POST', credentials: 'include' })
      if (r.ok) setSaid(broughtWords(syncCounts(await r.json())))
      else setError(refusedWords(r.status, failed))
    } catch {
      setError(failed)
    }
    await load()
    setBusy(false)
  }

  const loadDups = async () => {
    setError(null)
    try {
      const r = await fetch('/api/j2/broker/dup-flags', { credentials: 'include' })
      if (!r.ok) throw new Error(`${r.status}`)
      setDupFlags((await r.json()).flags || [])
    } catch {
      setError("Couldn't load the trades that may be there twice. Try again.")
    }
  }

  const resolveDup = async (id, action) => {
    setError(null)
    try {
      const r = await fetch(`/api/j2/broker/dup-flags/${id}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      })
      if (!r.ok) throw new Error(`${r.status}`)
    } catch {
      setError("Couldn't save that. Both trades are still there. Try again.")
      return
    }
    await loadDups()
    load()
  }

  const disconnect = async () => {
    setBusy(true); setError(null); setSaid(null)
    try {
      const r = await fetch('/api/j2/broker/connections', {
        method: 'DELETE',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ purgeTrades }),
      })
      if (!r.ok) throw new Error(`${r.status}`)
      setDupFlags(null)
    } catch {
      setError("Couldn't disconnect. Your brokers are still connected. Try again.")
    }
    await load()
    setBusy(false)
  }

  // ── Render states ──────────────────────────────────────────────────────────

  const card = (inside) => <TileCard icon="link" title="Brokerage connections">{inside}</TileCard>

  if (loading) return card(<p className={c.lead}>Loading…</p>)

  // in the phone apps a locked feature is not drawn (App Store 3.1.1 / 3.1.3(b), owner decision 2026-12-22)
  if (!isPaid && !canSellOnWeb()) return null
  if (!isPaid) {
    return card(
      <>
        <p className={c.lead}>Connect your broker and your trades, positions and balances come into the Journal by themselves. Broker sync is a premium feature.</p>
        <PurchaseSurface>
          <div className={c.foot}><button type="button" className={c.main} onClick={() => startCheckout?.()}>Upgrade to connect</button></div>
        </PurchaseSurface>
      </>
    )
  }

  if (!status) return card(<LoadFailed compact what="the state of your broker connections" error={readError} onRetry={load} />)
  if (status.snaptradeConfigured === false) return card(<p className={c.lead}>Connecting a broker is not possible right now. You can import a CSV file in the Journal.</p>)

  const looks = new Map((polled?.accounts || []).map((a) => [a.id, a.fillsCheckedAt]))
  const accounts = (status.accounts || []).map((a) => ({ ...a, fillsCheckedAt: looks.get(a.id) ?? a.fillsCheckedAt }))
  const deleted = status.accountsDeletedHere || 0
  const twice = status.dupFlagsPending || 0

  return card(
    <>
      {warming && <BrokerImportingBanner broker={warmingBroker} />}
      {readError && <LoadFailed compact stale what="the state of your broker connections" error={readError} onRetry={load} />}
      {error && <p className={c.said} data-level="3" role="alert">{error}</p>}

      {!status.connected ? (
        <>
          <p className={c.lead}>Connect a broker once, and every trade, position and balance comes into your Journal by itself.</p>
          <div className={c.foot}><button type="button" className={c.main} disabled={busy} onClick={() => setConnecting(true)}>Connect a broker</button></div>
        </>
      ) : (
        <>
          {accounts.length === 0 && (
            <p className={c.lead}>
              {busy ? 'Bringing in your accounts…'
                : deleted > 0 ? `You deleted your broker’s account${deleted > 1 ? 's' : ''} here. Disconnect and connect again to bring ${deleted > 1 ? 'them' : 'it'} back.`
                  : 'Your broker is connected, but no account has come in yet. Press Sync now to ask again.'}
            </p>
          )}
          <ul className={c.rows}>
            {accounts.map((a) => (
              <AccountRow key={a.id} account={a} busy={busy} onToggle={() => toggleSync(a)} onConnect={() => setConnecting('again')} onSaved={load} />
            ))}
            {twice > 0 && dupFlags === null && (
              <li className={c.row}>
                <p className={`${c.who} ${c.note}`}>{twice} {twice === 1 ? 'trade' : 'trades'} may be there twice: logged by you and sent by your broker.</p>
                <button type="button" className={c.btn} onClick={loadDups}>Look at {twice === 1 ? 'it' : 'them'}</button>
              </li>
            )}
            {dupFlags?.length > 0 && (
              <li className={c.row}><p className={`${c.who} ${c.note}`}>These look like the same trade, once logged by you and once sent by your broker. “Keep one” keeps your broker&rsquo;s and moves your notes to it.</p></li>
            )}
            {dupFlags?.map((d) => (
              <li key={d.id} className={c.row}>
                <div className={c.who}>
                  <span className={c.name}>{d.broker.symbol}</span>
                  <span className={c.note}>{d.broker.side ? `${d.broker.side}, ` : ''}<span data-private="short">{Number(d.broker.shares).toLocaleString('en-US')}</span> shares. {twiceDays(d)}</span>
                </div>
                <div className={c.acts}>
                  <button type="button" className={c.btn} aria-label={`Keep one ${d.broker.symbol} trade`} onClick={() => resolveDup(d.id, 'merge')}>Keep one</button>
                  <button type="button" className={c.btn} aria-label={`Keep both ${d.broker.symbol} trades`} onClick={() => resolveDup(d.id, 'dismiss')}>Keep both</button>
                </div>
              </li>
            ))}
            {dupFlags?.length === 0 && <li className={c.row}><p className={c.note}>No trade is there twice any more.</p></li>}
          </ul>
          <div className={c.foot}>
            <button type="button" className={c.btn} disabled={busy} onClick={syncNow}>{busy ? 'Syncing…' : 'Sync now'}</button>
            <button type="button" className={c.btn} disabled={busy} onClick={() => setConnecting(true)}>Connect another</button>
            {/* With no account here the words above say how it stands: "Up to date, nothing new" beside them is no answer. */}
            {said && !busy && accounts.length > 0 && <p className={c.said} role="status">{said}</p>}
            <button type="button" className={c.plain} disabled={busy} onClick={() => { setPurgeTrades(false); setConfirmDisconnect(true) }}>Disconnect</button>
          </div>
        </>
      )}

      {connecting && <ConnectWindow again={connecting === 'again'} onClose={() => setConnecting(false)} />}
      {confirmDisconnect && (
        <ConfirmModal
          title="Disconnect all brokers?"
          body={
            <>
              <p>New trades stop coming in. The trades that came in stay in your Journal, unless you tick the box.</p>
              <label className={f.tick} style={{ marginTop: 14 }}>
                <input type="checkbox" checked={purgeTrades} onChange={(e) => setPurgeTrades(e.target.checked)} />
                <span className={f.tickWords}>Also delete all trades and positions that came from a broker. Those you moved out of your broker’s account stay. This can’t be undone.</span>
              </label>
            </>
          }
          confirmLabel={purgeTrades ? 'Disconnect and delete' : 'Disconnect'}
          tone="danger"
          onConfirm={disconnect}
          onClose={() => setConfirmDisconnect(false)}
        />
      )}
    </>
  )
}

function twiceDays({ manual, broker }) {
  const [mine, theirs] = [manual, broker].map((t) => dateWord(t?.entry_date?.slice(0, 10)))
  return mine === theirs ? `Both opened on ${mine}.` : `You logged it on ${mine}, your broker has ${theirs}.`
}

/** One broker account. Its name IS the linked Journal account's name, so a new one follows it everywhere. */
function AccountRow({ account: a, busy, onToggle, onConnect, onSaved }) {
  const [draft, setDraft] = useState(null)   // the new name while it is typed
  const [wrong, setWrong] = useState('')
  const saving = useRef(false)
  const name = a.accountName || brokerName(a)
  const facts = [name !== brokerName(a) && brokerName(a), a.accountType && String(a.accountType).toLowerCase(), a.isPaper && 'paper account'].filter(Boolean)
  const state = brokerState(a)

  // As on the Accounts page (tabs/AccountsTab.jsx): the field closes once the name is saved. One that could not be stays in it, with the
  // reason under it. (Until 2026-12-31 the field closed first, and a name that was taken had to be typed again.)
  const cancel = () => { setDraft(null); setWrong('') }
  const save = async () => {
    const next = draft.trim()
    if (!next || next === (a.accountName || '')) { cancel(); return }
    if (saving.current) return
    saving.current = true
    try {
      const r = await fetch(`/api/j2/accounts/${a.j2AccountId}`, {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: next }),
      })
      if (!r.ok) { setWrong(r.status === 409 ? `You already have an account named “${next}”.` : `Couldn't rename ${name}. Try again.`); return }
      cancel()
      onSaved()
    } catch {
      setWrong(`Couldn't rename ${name}. Try again.`)
    } finally {
      saving.current = false
    }
  }

  return (
    <li className={c.row}>
      <div className={c.who}>
        {draft == null ? (
          <span className={c.name}>
            {name}
            {a.j2AccountId && (
              <button type="button" className={c.icon} title="Rename" aria-label={`Rename ${name}`} onClick={() => setDraft(a.accountName || '')}>
                <UIcon name="edit" size={13} gold={false} />
              </button>
            )}
          </span>
        ) : (
          <input
            className={c.input} value={draft} autoFocus maxLength={60} aria-label="Account nickname" aria-invalid={wrong ? true : undefined}
            onChange={(e) => { setDraft(e.target.value); setWrong('') }} onBlur={save}
            onKeyDown={(e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') { e.stopPropagation(); cancel() } }}
          />
        )}
        <span className={c.note}>
          {facts.length > 0 && <span>{facts.join(', ')}</span>}
          <span data-level={state.level || undefined}>{state.words}</span>
        </span>
      </div>
      {isCut(a)
        ? <button type="button" className={c.main} disabled={busy} onClick={onConnect}>Connect again</button>
        : <label className={c.tick}><input type="checkbox" checked={!!a.syncEnabled} onChange={onToggle} aria-label={`Sync ${name}`} />Sync</label>}
      {wrong && <p className={c.said} data-level="3" role="alert">{wrong}</p>}
    </li>
  )
}

/** What a member agrees to before the broker's own login opens. */
function ConnectWindow({ again, onClose }) {
  const [agreed, setAgreed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')

  const go = async () => {
    setBusy(true)
    setProblem('')
    const failed = 'The connection could not be started. Try again.'
    try {
      const r = await fetch('/api/j2/broker/connect', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          consent: true,
          // section=connections is LOAD-BEARING: this card owns the
          // ?broker=connected return handling and only mounts inside the
          // Connections section of the sectioned Settings page. Without it
          // the return lands on Account, nothing imports the new accounts,
          // and the connection looks dead (Webull incident 2026-07-15).
          customRedirect: `${window.location.origin}/settings?section=connections&broker=connected${again ? '&again=1' : ''}`,
        }),
      })
      if (!r.ok) { setProblem(refusedWords(r.status, failed)); setBusy(false); return }
      const { redirectUri } = await r.json()
      window.location.href = redirectUri  // hand off to SnapTrade's portal
    } catch {
      setProblem(failed)
      setBusy(false)
    }
  }

  return (
    <FormWindow title="Connect a broker" onClose={onClose} problem={problem}
      foot={<><CancelButton onClick={onClose} /><MainButton disabled={!agreed || busy} onClick={go}>{busy ? 'Opening…' : 'Continue to broker login'}</MainButton></>}>
      <ul className={c.points}>
        <li>It is read only: nobody can place a trade through it.</li>
        <li>Your positions, balances and past trades come in, and new trades follow by themselves.</li>
        <li>You sign in at your broker through SnapTrade. We never see your login.</li>
        <li>You can disconnect at any time. The trades that came in stay in your Journal.</li>
      </ul>
      <label className={f.tick}>
        <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
        <span className={f.tickWords}>I authorize UCT Intelligence to access my brokerage data read-only via SnapTrade.</span>
      </label>
    </FormWindow>
  )
}
