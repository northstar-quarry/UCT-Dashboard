/**
 * ConnectedAppsCard — Settings panel for the note apps: one row per app, with its sources under it once it is connected.
 *
 * What a row says (an app that cannot be connected has none, also one that is only open to some members: `isProviderShown`):
 *   - not connected                               -> Connect, which opens the app's connect window (ConnectWindow.jsx)
 *   - connected                                   -> Disconnect, which asks first, and a SourceRow per source
 *   - connected, but no longer set up for them    -> "Sync off": Sync now and the switch would fail, Disconnect works
 *
 * Coming back from an app's own sign-in: the server sends the browser here with `?connector=<app>&connected=1` (the connection is
 * made: read again) or `connected=0&reason=…` (it is not: say what to do, never the reason itself). Both leave the address clean.
 */
import { Suspense, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import TileCard from '../../../../components/TileCard'
import { SkeletonLine } from '../../../../components/Skeleton'
import { useAuth } from '../../../../context/AuthContext'
import { PurchaseSurface, canSellOnWeb } from '../../../../lib/billingMode'
import lazy from '../../../../utils/lazyWithRetry'
import useNoteConnectors, { NOTE_CONNECTOR_PROVIDERS, isProviderShown } from '../../hooks/useNoteConnectors'
import ConfirmModal from '../ConfirmModal'
import LoadFailed from '../LoadFailed'
import { ENEX_IMPORT_HREF, EVERNOTE_PLAN_RETURN } from './evernoteCopy'
import SourceRow from './SourceRow'
import c from './connections.module.css'
import styles from './ConnectedAppsCard.module.css'

// Opens on a press and nowhere else on this page, so /settings does not download it with the card (its size budget:
// docs/test-data/phone-perf-budgets.json).
const ConnectWindow = lazy(() => import('./ConnectWindow'))

/** What a sign-in at an app left in the address: did it connect, and if not, why. */
function readReturn() {
  const params = new URLSearchParams(window.location.search)
  const connector = params.get('connector')
  const connected = params.get('connected')
  return connector && (connected === '1' || connected === '0') ? { connector, connected: connected === '1', reason: params.get('reason') || '' } : null
}

const labelOf = (key) => NOTE_CONNECTOR_PROVIDERS.find((p) => p.key === key)?.label || 'That app'

/** Why a sign-in at an app ended without a connection. */
function returnWords({ connector, reason }) {
  const label = labelOf(connector)
  if (reason === 'oauth_state') return `Connecting ${label} didn't finish in this browser. Press Connect below to start again here.`
  if (reason === 'access_denied') return `${label} is not connected, because access was not allowed there. Press Connect to try again.`
  return `${label} could not be connected. Try again in a few minutes.`
}

export default function ConnectedAppsCard() {
  const { isPaid, startCheckout } = useAuth()
  const connectors = useNoteConnectors()
  const { providers, enabled, isLoading, error, refresh } = connectors
  const [connecting, setConnecting] = useState(null)   // the app whose connect window is open
  const [asking, setAsking] = useState(null)           // the app about to be disconnected
  const [failed, setFailed] = useState(null)           // the app that could not be disconnected
  const [cameBack] = useState(readReturn)
  const returned = cameBack && !cameBack.connected ? cameBack : null
  const healed = useRef(false)

  useEffect(() => {
    if (healed.current || !cameBack) return
    healed.current = true
    const params = new URLSearchParams(window.location.search)
    for (const key of ['connector', 'connected', 'reason']) params.delete(key)
    const qs = params.toString()
    window.history.replaceState({}, '', window.location.pathname + (qs ? `?${qs}` : ''))
    if (cameBack.connected) refresh()
  }, [cameBack, refresh])

  const card = (inside) => <TileCard icon="link" title="Connected apps"><div className={styles.section}>{inside}</div></TileCard>
  // Nobody moves years of writing into a place they cannot leave, so this stands before the asking.
  const leave = <span data-testid="export-reassurance">Your notes are never locked in: you can export the whole Notebook as markdown, with attachments, at any time.</span>

  // in the phone apps a locked feature is not drawn (App Store 3.1.1 / 3.1.3(b), owner decision 2026-12-22)
  if (!isPaid && !canSellOnWeb()) return null
  if (!isPaid) {
    return card(
      <>
        <p className={c.lead}>Connect Roam, Craft, Notion or Obsidian and your notes come into the Notebook by themselves. {leave} Connecting a note app is a premium feature.</p>
        <PurchaseSurface><div className={c.foot}><button type="button" className={c.main} onClick={() => startCheckout?.()}>Upgrade to connect</button></div></PurchaseSurface>
      </>
    )
  }
  if (isLoading) return card(<div role="status" aria-label="Loading…"><SkeletonLine width="60%" height={13} /><SkeletonLine width="45%" height={13} /></div>)

  // A failed read knows of no app at all.
  const known = NOTE_CONNECTOR_PROVIDERS.some((p) => providers[p.key].configured || providers[p.key].connected)
  if (error && !known) return card(<LoadFailed compact what="the state of your connected apps" error={error} onRetry={refresh} />)

  const disconnect = async () => {
    setFailed(null)
    try { await connectors.disconnect(asking.key) } catch { setFailed(asking) }
  }
  const shown = NOTE_CONNECTOR_PROVIDERS.filter(({ key }) => isProviderShown(key, providers[key]) && (providers[key].configured || providers[key].connected))
  // An Evernote account that may not sync: what that means, and the import such an account CAN use. Only for Evernote itself.
  const plan = returned?.connector === 'evernote' && returned.reason === 'evernote_plan'

  return (
    <>
      {card(
        <>
          <p className={c.lead}>
            {shown.length === 0 ? 'No note app can be connected right now. You can import a file in the Notebook.'
              : <>Connect a note app once: your whole library comes in, and later changes follow by themselves. {leave}</>}
          </p>
          {error && <LoadFailed compact stale what="the state of your connected apps" error={error} onRetry={refresh} />}
          {failed && <p className={c.said} data-level="3" role="alert">Couldn&rsquo;t disconnect {failed.label}. It is still connected. Try again.</p>}
          {returned && (plan
            ? <p className={styles.offerNotice} role="status" data-testid="oauth-return-notice">{EVERNOTE_PLAN_RETURN}{' '}<Link to={ENEX_IMPORT_HREF} className={styles.offerLink}>Import an .enex export</Link></p>
            : <p className={c.said} data-level="2" role="status" data-testid="oauth-return-notice">{returnWords(returned)}</p>)}
          {/* Without it a connected app looks healthy and nothing ever comes in. */}
          {enabled === false && shown.length > 0 && <p className={c.said} data-testid="sync-paused-notice">Syncing in the background is paused right now: new notes come in when you press Sync now.</p>}
          {shown.length > 0 && <ul className={c.rows}>
            {shown.map((p) => {
              const { configured, connected, sources } = providers[p.key]
              return (
                <li key={p.key} className={c.row} data-provider={p.key} data-testid={`connector-tile-${p.key}`}>
                  <div className={c.who}>
                    <span className={c.name}>
                      {p.label}
                      {/* The gap is only drawn, so a reader of the screen gets its comma. */}
                      {p.beta && <><span className="sr-only">, </span><span className={styles.beta}>Beta</span></>}
                    </span>
                    {connected && !configured && (
                      <span className={c.note} data-testid={`sync-off-${p.key}`}>
                        <span className={styles.statusPill}>Sync off</span>
                        <span>Your imported notes stay here, and you can disconnect.</span>
                      </span>
                    )}
                    {connected && configured && sources.length === 0 && <span className={c.note}>Connected. Nothing has come in yet.</span>}
                  </div>
                  {connected ? <button type="button" className={c.plain} aria-label={`Disconnect ${p.label}`} onClick={() => setAsking(p)}>Disconnect</button>
                    : <button type="button" className={c.btn} aria-label={`Connect ${p.label}`} onClick={() => setConnecting(p)}>Connect</button>}
                  {connected && sources.map((s) => (
                    <SourceRow
                      key={s.id} source={s} providerLabel={p.label} syncOff={!configured}
                      onSync={(source) => connectors.syncSource(source.id)}
                      onLoadLog={(source) => connectors.getSourceLog(source.id)}
                      onTogglePause={(source) => connectors.updateSource(source.id, { syncEnabled: !source.syncEnabled })}
                      onReconnect={() => setConnecting(p)}
                    />
                  ))}
                </li>
              )
            })}
          </ul>}
        </>
      )}
      {connecting && <Suspense fallback={null}><ConnectWindow app={connecting} connectors={connectors} onClose={() => setConnecting(null)} /></Suspense>}
      {asking && (
        <ConfirmModal
          title={`Disconnect ${asking.label}?`}
          body={`New notes stop coming in${providers[asking.key].sources.length > 1 ? ` from all ${providers[asking.key].sources.length} sources` : ''}. The notes that came in stay in your Notebook.`}
          confirmLabel="Disconnect" tone="danger" onConfirm={disconnect} onClose={() => setAsking(null)}
        />
      )}
    </>
  )
}
