/**
 * CoachStrip: "What stands out" (P4 B2). One severity-ordered list of rows, each an icon, a sentence, and where there is one a
 * way to it and a way to put it off or close it.
 *
 * What it holds (severity order, most urgent first):
 *   1. active interventions     (overview.interventions)    — dismiss + Compass
 *      (ordered danger → warning → info within the group)
 *   2. broker-review needed     (overview.broker_unreviewed_count) — closed trades
 *   3. nudges (loss/win/stale)  (overview.nudges)           — snooze (nudges.js)
 *   4. unviewed EOD recap       (useJ2UnviewedEOD)          — read + markViewed
 *
 * A trading lock is not one of the rows: DisciplineLockStrip says it, above the board, or above this list where there is none.
 *
 * P0 poller collapse: signals 1–3 used to run THREE separate 60s pollers
 * (useInterventions + useJ2Nudges + /api/j2/broker/unreviewed). They now ride
 * the single Compass-overview payload (the ONE 60s poll TodaySurface already
 * mounts) — get_overview carries `interventions` / `nudges` /
 * `broker_unreviewed_count`, so Today drops to ≤4 recurring requests/user
 * (positions · options · discipline · overview). Dismiss POSTs to the
 * interventions endpoint then refreshes overview (list_active drops dismissed).
 *
 * Calm surface: renders `null` when there is nothing to show — Today must never
 * show an empty coach strip.
 */
import { useCallback, useContext, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import useSWR from 'swr'
import useJ2SelectedAccount from '../hooks/useJ2SelectedAccount'
import useJ2UnviewedEOD from '../hooks/useJ2UnviewedEOD'
import useJ2EODRecaps from '../hooks/useJ2EODRecaps'
import useCompassOverview from '../hooks/useCompassOverview'
import { compassScope } from '../hooks/compassScope'
import { useFeatureFlag } from '../featureFlags'
import CoachRows from './CoachRows'
import { COMPASS_ROUTE } from './coachLock'
import DisciplineLockStrip from './DisciplineLockStrip'
import { nudgeItems, readSnoozed, reviewWords, snooze } from './nudges'
import { BoardPartContext } from '../lib/tabHotkey'
import { dateWord } from '../../../lib/journal-2-0'
import styles from './CoachStrip.module.css'

const TRADES_CLOSED = '/journal/trades?seg=closed'
const TRADES_OPEN = '/journal/trades?seg=open'
const COMPASS = COMPASS_ROUTE
const CONNECTIONS = '/settings?section=connections'

const INTERVENTION_ICON = { danger: 'noEntry', warning: 'warning', info: 'sparkle' }
const SEV_RANK = { danger: 0, warning: 1, info: 2 }

const brokerTrustFetcher = (url) =>
  fetch(url, { credentials: 'include' }).then((r) => (r.ok ? r.json() : { accounts: [] }))

/** What was put aside is one account's: another account starts anew (the key). */
export default function CoachStrip({ accountId: accountIdProp }) {
  const selected = useJ2SelectedAccount()
  const accountId = accountIdProp !== undefined ? accountIdProp : selected.accountId
  return <Strip key={accountId ?? 'all'} accountId={accountId} />
}

function Strip({ accountId }) {
  const onBoard = useContext(BoardPartContext)
  const navigate = useNavigate()

  // ── the union of advisory sources ──────────────────────────────────────────
  // P0 poller collapse: nudges, interventions, and the broker-review count are
  // FOLDED into the single Compass-overview payload (the ONE 60s poll on Today),
  // so CoachStrip no longer runs three separate 60s pollers for them. Read-only
  // on Today: overview's interventions come from list_active (NO rule
  // evaluation), so Today stays a calm, side-effect-free landing.
  const celebrateOn = useFeatureFlag('celebrate')
  const { overview, refresh: refreshOverview } = useCompassOverview(accountId)
  const nudgesState = overview?.nudges ?? null
  const interventions = useMemo(() => overview?.interventions ?? [], [overview])
  const reviewTotal = overview?.broker_unreviewed_count ?? 0

  const { unviewed } = useJ2UnviewedEOD(accountId)
  const { markViewed } = useJ2EODRecaps(accountId)

  // Broker connection health (tokenState). A broken/expiring authorization means
  // the live numbers may be stale — surface a re-auth nudge. Trust is NOT already
  // polled on Today, so fetch it ONCE on mount (NO refreshInterval — this must
  // never become a recurring poller). Same read as useSyncTrust.js; SWR
  // dedups the key across the tab.
  const { data: trustData } = useSWR('/api/j2/broker/trust', brokerTrustFetcher, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  })

  // Dismiss an intervention: POST to the dismiss endpoint, then refresh the
  // overview (list_active filters dismissed rows, so it drops on the next
  // fetch). Optimistic local removal keeps the row from lingering until then.
  const dismissIntervention = useCallback((id) => {
    if (!id) return
    const scope = compassScope(accountId)
    refreshOverview(
      (cur) => (cur
        ? { ...cur, interventions: (cur.interventions || []).filter((x) => x.id !== id) }
        : cur),
      { revalidate: false },
    )
    fetch(`/api/j2/accounts/${scope}/coach/interventions/${id}/dismiss`, {
      method: 'POST', credentials: 'include',
    }).catch(() => { /* best-effort */ }).finally(() => { refreshOverview() })
  }, [accountId, refreshOverview])

  // ── local dismiss state ─────────────────────────────────────────────────────
  const [snoozed, setSnoozed] = useState(() => readSnoozed(accountId))
  const [reviewDismissed, setReviewDismissed] = useState(false)
  const [eodDismissed, setEodDismissed] = useState(false)

  const snoozeNudge = useCallback((key) => setSnoozed((prev) => snooze(accountId, key, prev)), [accountId])

  const openTo = useCallback((to, onOpen) => {
    if (onOpen) { try { onOpen() } catch { /* swallow */ } }
    navigate(to)
  }, [navigate])

  // First broker account whose authorization is broken/expiring → re-auth nudge.
  const brokenBroker = useMemo(() => {
    const accts = trustData?.accounts
    if (!Array.isArray(accts)) return null
    const bad = accts.find(
      (a) => a?.tokenState === 'broken' || a?.tokenState === 'expiring' || a?.status === 'broken',
    )
    return bad ? (bad.brokerageName || 'Your broker') : null
  }, [trustData])

  // ── build the severity-ordered row list ─────────────────────────────────────
  const items = useMemo(() => {
    const out = []

    // 1. active interventions — danger → warning → info.
    if (Array.isArray(interventions)) {
      const sorted = [...interventions].sort(
        (a, b) => (SEV_RANK[a.severity] ?? 1) - (SEV_RANK[b.severity] ?? 1),
      )
      sorted.forEach((iv) => {
        const sev = SEV_RANK[iv.severity] !== undefined ? iv.severity : 'warning'
        out.push({
          key: `iv-${iv.id}`,
          kind: 'intervention',
          sev,
          icon: INTERVENTION_ICON[sev] || 'warning',
          message: iv.message,
          to: COMPASS,
          openLabel: 'Open Compass',
          action: {
            label: 'Dismiss',
            ariaLabel: 'Dismiss intervention',
            onClick: () => { dismissIntervention(iv.id) },
          },
        })
      })
    }

    // 1b. broker connection re-auth (trust). A broken/expiring authorization
    // undermines the live numbers, so it sits high — just under interventions.
    if (brokenBroker) {
      out.push({
        key: 'broker-reauth',
        kind: 'reauth',
        sev: 'warning',
        icon: 'warning',
        message: `${brokenBroker} has to be connected again. Until then new trades may be missing.`,
        to: CONNECTIONS,
        openLabel: 'Connect again',
      })
    }

    // 2. broker-review needed (count folded into the overview payload).
    if (reviewTotal > 0 && !reviewDismissed) {
      out.push({
        key: 'broker-review',
        kind: 'review',
        sev: 'warning',
        icon: 'edit',
        message: reviewWords(reviewTotal),
        to: TRADES_CLOSED,
        openLabel: 'Add setups',
        action: {
          label: 'Dismiss',
          ariaLabel: 'Dismiss broker-review nudge',
          onClick: () => setReviewDismissed(true),
        },
      })
    }

    // 3. nudges (loss / win / stale) — snooze-gated.
    nudgeItems(nudgesState, snoozed).forEach((n) => out.push({
      key: `nudge-${n.key}`,
      kind: 'nudge',
      sev: n.sev,
      icon: n.icon,
      message: n.message,
      ...(n.key === 'stale' ? { to: TRADES_OPEN, openLabel: 'Show positions' } : {}),
      action: { label: 'Snooze 1 hour', ariaLabel: n.snoozeName, onClick: () => snoozeNudge(n.key) },
    }))

    // 4. unviewed EOD recap (least urgent).
    if (unviewed && !eodDismissed) {
      const day = unviewed.day || unviewed.metadata?.day
      const markThisViewed = () => { Promise.resolve(markViewed(unviewed.id)).catch(() => {}) }
      out.push({
        key: 'eod',
        kind: 'eod',
        sev: 'info',
        icon: 'compass',
        message: day ? `Compass wrote up ${dateWord(day)}.` : 'Compass wrote up your last session.',
        to: `${COMPASS}?part=day`,
        openLabel: 'Read recap',
        onOpen: markThisViewed,
        action: {
          label: 'Dismiss',
          ariaLabel: 'Dismiss EOD recap',
          onClick: () => { markThisViewed(); setEodDismissed(true) },
        },
      })
    }

    // 5. celebrations (P6-7) — positive success rows, appended last (least
    // urgent, purely affirmative). Each is a once-per achievement from the
    // overview payload: goal hit, win streak, clean discipline day, 100%-
    // adherence trade. Flag-gated. The existing win-streak caution row (euphoria
    // warning) is complementary, not contradictory, so both may coexist.
    if (celebrateOn && Array.isArray(overview?.celebrations)) {
      overview.celebrations.forEach((c) => {
        if (!c || !c.key || !c.message) return
        out.push({
          key: `celebration-${c.key}`,
          kind: 'celebration',
          sev: 'success',
          icon: 'star-fill',
          message: c.message,
        })
      })
    }

    return out
  }, [
    interventions, brokenBroker, reviewTotal, reviewDismissed, nudgesState,
    snoozed, unviewed, eodDismissed, dismissIntervention, snoozeNudge, markViewed,
    celebrateOn, overview,
  ])

  return (
    <>
      {!onBoard && <DisciplineLockStrip accountId={accountId} />}
      {/* Calm surface: nothing to show → render nothing. */}
      {items.length > 0 && (
        <div className={`${styles.strip} ${onBoard ? '' : styles.card}`} data-testid="coach-strip" role="region" aria-label="What stands out">
          <CoachRows items={items} onOpen={openTo} />
        </div>
      )}
    </>
  )
}
