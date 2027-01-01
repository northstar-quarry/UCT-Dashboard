/**
 * How the member's brokers are doing, in one line: what matters most (brokerWords.js) with "Sync now" beside it. Opened, it
 * tells each account in turn, what the last syncs brought, the trades that may be there twice, and the screenshots that lost
 * their trade. Connecting and disconnecting is done in the Settings.
 *
 * Not shown for an account kept by hand, nor without a broker. `everywhere` (the Accounts page) shows it whichever account is
 * chosen, and says how to connect a broker when there is none.
 */
import { useState } from 'react'
import { Link } from 'react-router-dom'
import useSWR from 'swr'
import UIcon from '../../../../components/ui/UIcon'
import { formatET } from '../../../../utils/timeAgo'
import { useIsPaid } from '../../../../context/AuthContext'
import { canSellOnWeb } from '../../../../lib/billingMode'
import LoadFailed from '../LoadFailed'
import Waiting from '../../board/Waiting'
import useJ2SelectedAccount from '../../hooks/useJ2SelectedAccount'
import useSyncTrust from '../../hooks/useSyncTrust'
import LostScreenshots from './LostScreenshots'
import { CONNECTIONS, brokerFacts, brokerName, brokerState, brokersState, broughtWords, cadenceWords, isCut, syncWords } from './brokerWords'
import p from '../pageParts.module.css'
import s from './SyncTrustCenter.module.css'

const PAST = 3
const statusFetcher = (url) =>
  fetch(url, { credentials: 'include' }).then((r) => (r.ok ? r.json() : {}))

export default function SyncTrustCenter({ onSynced, everywhere = false }) {
  const { account } = useJ2SelectedAccount()
  const { trust, syncLog, orphans, reattach, syncNow, error, refresh, logLoading, logError, refreshLog } = useSyncTrust()
  const { data: statusData } = useSWR('/api/j2/broker/status', statusFetcher, { revalidateOnFocus: false, shouldRetryOnError: false })
  const isPaid = useIsPaid()
  const [open, setOpen] = useState(false)
  const [allPast, setAllPast] = useState(false)
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState(null)      // what a sync the member asked for brought: { words, level }

  if (!everywhere && account?.balanceSource === 'manual') return null
  if (!trust) {
    // A member without a broker has nothing to miss here, so a failed read is said only where one is expected.
    const expected = everywhere || account?.balanceSource === 'broker'
    return error && expected ? <LoadFailed compact what="the state of your broker connection" error={error} onRetry={refresh} /> : null
  }
  if (!trust.anyBroker) {
    // In the phone apps a feature the member has no plan for is not drawn.
    if (!everywhere || statusData?.snaptradeConfigured === false || (!isPaid && !canSellOnWeb())) return null
    return (
      <section className={s.box} data-everywhere="" aria-label="Broker sync">
        <div className={s.line}>
          <span className={s.words}>Connect your broker and your trades come in by themselves.</span>
          <Link className={p.btn} to={CONNECTIONS}>Connect a broker</Link>
        </div>
      </section>
    )
  }

  // The first import of a new connection has a line of its own over the page (BrokerImportingBanner).
  const accounts = everywhere ? trust.accounts || [] : (trust.accounts || []).filter((a) => !a.warming || isCut(a))
  if (accounts.length === 0) return null

  const many = accounts.length > 1
  const state = brokersState(accounts)
  const twice = statusData?.dupFlagsPending || 0
  const toSort = twice + orphans.length
  // Opened, each account tells its own state: the line over them only counts them.
  const words = said || (open && many ? null : state)
  const canSync = accounts.some((a) => !isCut(a) && a.syncEnabled !== false)

  const handleSyncNow = async () => {
    setBusy(true)
    setSaid(null)
    try {
      setSaid({ level: 0, words: broughtWords(await syncNow() || {}) })
      onSynced?.()
    } catch (e) {
      console.error('Broker sync failed:', e)
      setSaid({ level: 2, words: 'The sync did not work. Try again in a few minutes' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className={s.box} data-everywhere={everywhere || undefined} aria-label="Broker sync">
      <div className={s.line}>
        <button type="button" className={s.head} aria-expanded={open} onClick={() => setOpen(!open)}>
          <UIcon name="chevronRight" size={13} gold={false} />
          <span className={s.name}>{open && many ? `${accounts.length} broker accounts` : state.name}</span>
        </button>
        <span className={s.words} role={words?.level === 3 ? 'alert' : 'status'} data-level={words?.level || undefined} data-private={words?.money || undefined}>
          {busy ? 'Asking your broker…' : words?.words}
        </span>
        {toSort > 0 && !open && <button type="button" className={s.quietBtn} onClick={() => setOpen(true)}>{toSort} to sort out</button>}
        {state.connect && <Link className={p.btn} to={CONNECTIONS}>Connect again</Link>}
        {canSync && <button type="button" className={p.btn} onClick={handleSyncNow} disabled={busy}>{busy ? 'Syncing…' : 'Sync now'}</button>}
      </div>

      {open && (
        <div className={s.details}>
          <ul className={s.rows}>
            {accounts.map((a) => {
              const st = brokerState(a)
              const facts = brokerFacts(a).filter((x) => x.words !== st.words)
              return (
                <li key={a.brokerAccountId} className={s.account}>
                  {many && <p className={s.accountHead}><span className={s.name}>{brokerName(a)}</span> <span className={s.words} data-level={st.level || undefined} data-private={st.money || undefined}>{st.words}</span></p>}
                  <p className={s.facts}>{facts.map((x) => <span key={x.words} data-private={x.money || undefined}>{x.words}</span>)}</p>
                </li>
              )
            })}
          </ul>
          {twice > 0 && (
            <p className={s.note}>{twice} {twice === 1 ? 'trade' : 'trades'} may be there twice: logged by you and sent by your broker. <Link className={p.link} to={CONNECTIONS}>Look at {twice === 1 ? 'it' : 'them'}</Link></p>
          )}
          <div>
            <h4 className={s.label}>Past syncs</h4>
            {logError ? <LoadFailed compact what="the past syncs" error={logError} onRetry={refreshLog} /> : logLoading ? <Waiting kind="line" />
              : syncLog.length === 0 ? <p className={p.quiet}>No sync has run yet.</p> : (
              <ul className={s.past}>
                {(allPast ? syncLog : syncLog.slice(0, PAST)).map((row, i) => (
                  <li key={`${row.startedAt}-${i}`}><time dateTime={row.startedAt}>{formatET(row.startedAt) || '—'}</time><span data-level={row.status === 'error' ? 2 : undefined}>{syncWords(row)}</span></li>
                ))}
              </ul>
            )}
            {!allPast && syncLog.length > PAST && <button type="button" className={s.quietBtn} onClick={() => setAllPast(true)}>Show all {syncLog.length}</button>}
          </div>
          {orphans.length > 0 && <LostScreenshots orphans={orphans} onAttach={reattach} />}
          <p className={s.note}>{cadenceWords(trust.syncCadence)} <Link className={p.link} to={CONNECTIONS}>Manage connections</Link></p>
        </div>
      )}
    </section>
  )
}
