// ── The phone app's first-run cards (lane R2, top-tier audit "Queued: onboarding flow") ──────────────────────────────
//
// A NEW member's first open of the iPhone, iPad or Android app: three or four short cards, skippable on every one.
//   1. what UCT gives you
//   2. pick a few tickers to watch (they go on the Flagged list, useFlagged)
//   3. alerts and notifications, explained BEFORE the system asks; the system prompt only follows a press on this
//      card's button, and the button is offered only while push is live and the system has not been asked
//      (AppPushRow's appPushOffer / enableAppPush: one flow for this card and Settings)
//   4. Face ID (or the device's lock), only where the app has the `biometric` capability and the device can do it
//
// WHO SEES IT is decided by the server (/me `onboarding`, api/routers/auth.py _onboarding_due): an account created
// since the cards shipped that has not finished or skipped them, never the App Review demo account or a synthetic one.
// Finished or skipped, it writes `app_onboarding` = "done" (so no device of this account shows it again) and keeps a
// note on this device, so a reload that is still seeded from an older /me answer cannot show it a second time.
//
// ⛔ It never stands in a member's way: nothing shows until the server has answered for THIS member (never from the
// seeded snapshot), a failed check means no card, and Skip, Escape and Back all end it.
// ⛔ It holds the first-run stage while open (firstRunStage.js), so the Compass coach-mark waits behind it.
// Lazy (Layout mounts it through AppOnboardingGate only inside the phone apps): none of it is in the entry chunk.
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import Sheet from './Sheet'
import { useAuth } from '../../context/AuthContext'
import usePreferences from '../../hooks/usePreferences'
import { useFlagged } from '../../hooks/useFlagged'
import { claimFirstRunStage } from '../firstRun/firstRunStage'
import { appPushOffer, enableAppPush } from '../settings/AppPushRow'
import { getBiometricAvailability, hasNativeCapability, haptic, setBiometricLock } from '../../lib/nativeBridge'
import { nativeDeviceWords } from '../../lib/nativeDeviceWords'
import { lockMethodName } from '../../pages/settings/AppLockCard'
import styles from './AppOnboarding.module.css'
import { uct20Leaders } from './onboardingLeaders'

// Lane SR: the watch step's search is its own chunk (the search model and the ranked-search hook), so the cards stay
// small; it loads when the watch card shows. A failed load leaves the starter chips, never a broken card.

const OnboardingWatchSearch = lazy(() => import('./OnboardingWatchSearch').catch(() => ({ default: () => null })))

export const ONBOARDING_PREF = 'app_onboarding'
const LOCAL_KEY = (uid) => `uct.appOnboarding.done.${uid}`
/** How long the device checks (push live? Face ID?) may take before the cards show without what did not answer. */
export const CHECK_WAIT_MS = 2500

/** A few names to start a list with: the index ETFs and the most-watched large caps. */
export const STARTER_TICKERS = Object.freeze(['SPY', 'QQQ', 'NVDA', 'AAPL', 'MSFT', 'AMZN', 'META', 'TSLA', 'AMD', 'GOOGL', 'AVGO', 'PLTR'])

const localDone = (uid) => { try { return !!uid && localStorage.getItem(LOCAL_KEY(uid)) === '1' } catch { return false } }
const noteLocalDone = (uid) => { try { if (uid) localStorage.setItem(LOCAL_KEY(uid), '1') } catch { /* private mode */ } }

const withinWait = (p, fallback) => Promise.race([
  Promise.resolve(p).catch(() => fallback),
  new Promise((r) => { setTimeout(() => r(fallback), CHECK_WAIT_MS) }),
])

/** What this device can offer: { push: bool, lock: null | method name }. Never throws. */
export async function deviceOffers() {
  const [push, avail] = await Promise.all([
    withinWait(appPushOffer(), { offer: false }),
    hasNativeCapability('biometric') ? withinWait(getBiometricAvailability(), null) : null,
  ])
  return { push: !!push?.offer, lock: avail?.available ? lockMethodName(avail.biometryType) : null }
}

export default function AppOnboarding() {
  const { user, onboardingDue, authProvisional } = useAuth()
  const uid = user?.id
  const [closed, setClosed] = useState(() => localDone(uid))
  const due = !!uid && onboardingDue && !authProvisional && !closed
  const [offers, setOffers] = useState(null)   // null until the device checks answer: nothing paints before that

  useEffect(() => {
    if (!due) return undefined
    let live = true
    deviceOffers().then((o) => { if (live) setOffers(o) })
    return () => { live = false }
  }, [due])

  const show = due && offers != null
  useEffect(() => (show ? claimFirstRunStage() : undefined), [show])

  const { setPref } = usePreferences(show)
  const finish = useCallback(() => {
    noteLocalDone(uid)
    setClosed(true)
    // a literal key (not ONBOARDING_PREF) so the preference rails can read which key this writes
    setPref('app_onboarding', 'done')
  }, [uid, setPref])

  if (!show) return null
  return <Cards offers={offers} onDone={finish} />
}

function Cards({ offers, onDone }) {
  const words = useMemo(() => nativeDeviceWords(), [])
  const steps = useMemo(() => ['welcome', 'watch', 'alerts', ...(offers.lock ? ['lock'] : [])], [offers.lock])
  const [at, setAt] = useState(0)
  const step = steps[at]
  const last = at === steps.length - 1
  const next = () => (last ? onDone() : setAt(at + 1))

  return (
    <Sheet open onClose={onDone} variant="fullscreen" ariaLabel="Welcome to UCT Intelligence" className={styles.panel}>
      <div className={styles.wrap} data-testid="app-onboarding" data-step={step}>
        <div className={styles.top}>
          <ol className={styles.dots} aria-label={`Step ${at + 1} of ${steps.length}`}>
            {steps.map((s, i) => <li key={s} className={i === at ? styles.dotOn : styles.dot} aria-hidden="true" />)}
          </ol>
          {!last && <button type="button" className={styles.skip} onClick={onDone}>Skip</button>}
        </div>
        <div className={styles.card}>
          {step === 'welcome' && <Welcome />}
          {step === 'watch' && <Watch />}
          {step === 'alerts' && <Alerts offer={offers.push} words={words} />}
          {step === 'lock' && <Lock method={offers.lock} />}
        </div>
        <button type="button" className={styles.next} onClick={next}>{last ? 'Start using UCT' : 'Next'}</button>
      </div>
    </Sheet>
  )
}

function Welcome() {
  return (
    <>
      <h1 className={styles.h1}>Welcome to UCT Intelligence</h1>
      <p className={styles.lead}>What you need before the open and through the session, in one app.</p>
      <ul className={styles.points}>
        <li><b>The Morning Wire</b> before the bell: the tape, the setups and the plan.</li>
        <li><b>UCT 20</b>: the leaders worth your attention, with their levels.</li>
        <li><b>Charts</b> with breadth, flow and your own lines.</li>
        <li><b>Price alerts</b> that find you when a level breaks.</li>
      </ul>
    </>
  )
}

function Watch() {
  const { isFlagged, toggle: toggleFlag } = useFlagged()
  // the symbols this card has offered or the member has searched: "N on your list" counts those now flagged
  const [seen, setSeen] = useState(() => new Set(STARTER_TICKERS))
  const toggle = (s) => { setSeen((prev) => (prev.has(s) ? prev : new Set(prev).add(s))); toggleFlag(s) }
  const picked = [...seen].filter((s) => isFlagged(s)).length
  const [leaders, setLeaders] = useState(null)   // null: not asked · 'busy' · string[] (what was added)
  const addLeaders = async () => {
    setLeaders('busy')
    const syms = await uct20Leaders()
    const added = syms.filter((s) => !isFlagged(s))
    for (const s of added) toggle(s)
    if (added.length) haptic('selection')
    setLeaders(syms.length ? added : [])
  }
  return (
    <>
      <h1 className={styles.h1}>Pick a few to watch</h1>
      <p className={styles.lead}>Search for the names you follow, or tap a few below. They go on your Flagged list, on Charts and in your widgets. Change them any time.</p>
      <Suspense fallback={null}><OnboardingWatchSearch isFlagged={isFlagged} toggle={toggle} /></Suspense>
      <button type="button" className={`${styles.action} ${styles.preset}`} onClick={addLeaders} disabled={leaders === 'busy'}
        data-testid="onboarding-uct20">{leaders === 'busy' ? 'Adding…' : 'Add the UCT 20 leaders'}</button>
      {Array.isArray(leaders) && (
        <p className={styles.small} role="status">{leaders.length ? `Added ${leaders.join(', ')}.` : 'The UCT 20 list could not be read right now, or every leader is already on your list.'}</p>
      )}
      <div className={styles.chips} role="group" aria-label="Tickers to watch">
        {STARTER_TICKERS.map((s) => (
          <button key={s} type="button" className={isFlagged(s) ? styles.chipOn : styles.chip} aria-pressed={isFlagged(s)}
            onClick={() => { toggle(s); haptic('selection') }}>{s}</button>
        ))}
      </div>
      <p className={styles.small} aria-live="polite">{picked ? `${picked} on your list` : 'You can skip this and add them later.'}</p>
    </>
  )
}

function Alerts({ offer, words }) {
  const [res, setRes] = useState(null)
  const [busy, setBusy] = useState(false)
  const turnOn = async () => {
    if (busy) return
    setBusy(true)
    try { setRes(await enableAppPush(words)) } finally { setBusy(false) }
  }
  return (
    <>
      <h1 className={styles.h1}>Alerts that reach you</h1>
      <p className={styles.lead}>Set a price alert from any chart. When it goes off, the bell shows it
        {offer ? `, and with notifications on it reaches this ${words.device} even when UCT is closed.` : '.'}</p>
      {offer && res?.state !== 'on' && (
        <>
          <button type="button" className={styles.action} onClick={turnOn} disabled={busy}>Turn on notifications</button>
          <p className={styles.small}>Your {words.device} asks you next. You can change it any time in Settings.</p>
        </>
      )}
      {res?.state === 'on' && <p className={styles.ok} role="status">Notifications are on.</p>}
      {res && res.state !== 'on' && res.text && <p className={styles.small} role="status">{res.text}</p>}
      {!offer && <p className={styles.small}>You can turn on notifications any time in Settings.</p>}
    </>
  )
}

function Lock({ method }) {
  const [on, setOn] = useState(false)
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const Method = `${method.charAt(0).toUpperCase()}${method.slice(1)}`
  const turnOn = async () => {
    if (busy) return
    setBusy(true)
    const r = await setBiometricLock(true)
    setBusy(false)
    if (r?.on === true) { setOn(true); setMsg('') } else setMsg('Not turned on. You can do it any time in Settings, App lock.')
  }
  return (
    <>
      <h1 className={styles.h1}>Lock UCT with {method}</h1>
      <p className={styles.lead}>Ask for {method} each time UCT opens and after a minute away. {Method} stays on this device: UCT never receives it.</p>
      {on
        ? <p className={styles.ok} role="status">{Method} is on.</p>
        : <button type="button" className={styles.action} onClick={turnOn} disabled={busy}>Use {method}</button>}
      {msg && <p className={styles.small} role="status">{msg}</p>}
    </>
  )
}
