import { createContext, useContext, useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react'
import { setCurrentAccountId } from '../pages/journal-2-0/lib/offline/currentAccount'
import { clearIntroSeen } from '../components/intro/introStorage'
import { latchNotebookFlags, FLAG_FALLBACKS } from '../pages/journal-2-0/lib/offline/notebookFlags'
import { latchRuntimePanePermission } from '../lib/runtimePanePermission'
import { setUnauthorizedHandler } from '../hooks/livePriceStore'
import { setRecoveryAuthCheck } from '../lib/recoveryRegistry'
import { publishPrefsUser } from '../lib/prefsSession'
import { noteBootUser, setSignedInHint, takeBootMe } from '../lib/bootFetch'
import { clearBoardSnapshot, reconcileBoardSnapshot } from '../lib/boardSnapshot'
import { readAuthSnapshot, writeAuthSnapshot, clearAuthSnapshot, noteAuthSeedFailure, authSeedWindowLeft, AUTH_PROVISIONAL_RETRY_MS } from '../lib/authSnapshot'
import { clearCachedDefinitions } from '../lib/userDefsForget'
import { readFeatureStatus } from '../components/featureStatus/featureStatus'
import { readResearchDepth } from '../pages/research/depth/researchDepthFlags'
import { readResearchNotices } from '../pages/research/notices/researchNoticeFlags'
import { readMemberInterestSurfaces } from '../lib/memberInterest'
import { readCalendarDepth } from '../pages/calendar/depth/calendarDepthFlags'
import { fetchRiding503, failureDetail } from '../lib/retryAfter503'
import { clearOfflinePages, forgetAppMember, sessionRecover, sessionSignOut } from '../lib/nativeBridge'
import { ownerIs, adoptMemberStorage, sealMemberStorageLazy, notePageMember, reloadForNewMember } from '../lib/persistence/memberOwner'
import { unregisterThisDevice } from '../lib/appPush'
import { BillingUnavailableError, billingMode, setBillingModes } from '../lib/billingMode'

export const AuthContext = createContext(null)

// ⛔⛔ ANOTHER TAB CAN CHANGE WHO THIS TAB IS. The session is one cookie per browser: sign in as B
// in tab 2 and tab 1 still believes it is A, while every request it sends now carries B's cookie —
// so tab 1's preference writes (and any held merge it replays) land in B's account (a shared
// computer). Two cheap re-checks of /api/auth/me, committed through setUser so the member-change
// publication below fires: a `storage` ping that this provider writes on every sign-in / sign-out
// (other tabs receive it; the writing tab does not), and the tab becoming visible again
// (throttled to once per AUTH_RECHECK_MIN_MS).
export const AUTH_PING_KEY = 'uct.auth.ping'
export const AUTH_RECHECK_MIN_MS = 30000
function pingOtherTabs() {
  try { localStorage.setItem(AUTH_PING_KEY, `${Date.now()}:${Math.random().toString(36).slice(2, 8)}`) } catch { /* storage blocked: the visibility re-check still covers it */ }
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [plan, setPlan] = useState('free')
  const [subscription, setSubscription] = useState(null)
  // full-access trial: { active, days_left } from the auth responses.
  // Drives the trial banner AND counts toward isPaid (full-access equivalence).
  const [trial, setTrial] = useState(null)
  // Whether an annual Stripe price is configured (pricing page honest copy).
  const [annualAvailable, setAnnualAvailable] = useState(false)
  // Joystick hub preview kill switch, read per request by the backend and carried
  // on every auth payload (see api/routers/auth.py::_access_payload).
  // ⛔ DEFAULTS TRUE. A backend too old to send the field, or a payload that failed
  // to parse, must not silently hide a shipped feature — only an explicit `false`
  // from the server kills it. `=== false` below, never a truthiness test.
  const [hubPreviewEnabled, setHubPreviewEnabled] = useState(true)
  // Study (Courses tab): STUDY_ENABLED is a kill switch — unset/absent reads ON, only an explicit false hides it.
  const [studyEnabled, setStudyEnabled] = useState(true)
  // Default FALSE, mirroring the server's off-by-default enablement gate:
  // an unset flag, a failed fetch, or the pre-settle first render must all
  // read as "not enabled" so the tab can never flash into view unreleased.
  const [researchTechnicalTabEnabled, setResearchTechnicalTabEnabled] = useState(false)
  // Research "Flow" tab (A13 Wave B). Default FALSE, same reason as the
  // Technical tab above: an unset flag, a failed fetch, or the pre-settle
  // first render must all read as "not enabled".
  const [researchFlowTabEnabled, setResearchFlowTabEnabled] = useState(false)
  // Research "Decision Record" tab (TERM-088). Default FALSE, same enablement
  // polarity: an unset flag, a failed fetch, or the pre-settle first render
  // must all read as "not enabled".
  const [decisionRecordEnabled, setDecisionRecordEnabled] = useState(false)
  const [tickerHistoryEnabled, setTickerHistoryEnabled] = useState(false)
  // The chart's Team history panel (TSDR archive): WISDOM_TICKER_HISTORY_ENABLED + WISDOM_ARCHIVE_ENABLED.
  const [wisdomTickerHistoryEnabled, setWisdomTickerHistoryEnabled] = useState(false)
  // The nav's Trader Archive entry (WISDOM_ARCHIVE_ENABLED, the archive routes' own 404 gate).
  const [wisdomArchiveEnabled, setWisdomArchiveEnabled] = useState(false)
  const [deskArchiveTab, setDeskArchiveTab] = useState(false)
  const [addressSpaceEnabled, setAddressSpaceEnabled] = useState(false)
  const [optionsChainEnabled, setOptionsChainEnabled] = useState(false)
  const [optionsVolSurfaceEnabled, setOptionsVolSurfaceEnabled] = useState(false)
  const [optionsBacktestEnabled, setOptionsBacktestEnabled] = useState(false)
  const [seasonalityEnabled, setSeasonalityEnabled] = useState(false)
  // Lane R2: /me's `onboarding` -- a NEW member's account that has not seen the phone app's first-run cards
  // (api/routers/auth.py _onboarding_due; components/mobile/AppOnboarding.jsx). False until the server says true.
  const [onboardingDue, setOnboardingDue] = useState(false)
  const [filingBlacklineEnabled, setFilingBlacklineEnabled] = useState(false)
  // COV-02/03: the Screener's Options view. Present in the payload ONLY when on.
  const [optionsScreenerEnabled, setOptionsScreenerEnabled] = useState(false)
  // O12: the IVH / STRS terminal panels' own switches. Present in the payload ONLY when on.
  const [ivHistoryEnabled, setIvHistoryEnabled] = useState(false)
  const [optionsStrategyScreensEnabled, setOptionsStrategyScreensEnabled] = useState(false)
  // COV-05 / COV-07 / COV-09 (RM-L19): three dark Research tabs, default FALSE.
  const [researchPeopleEnabled, setResearchPeopleEnabled] = useState(false)
  const [estimateHistoryEnabled, setEstimateHistoryEnabled] = useState(false)
  const [filingsFeedEnabled, setFilingsFeedEnabled] = useState(false)
  // Research > Depth: one boolean per surface, all false until the payload says otherwise.
  const [researchDepth, setResearchDepth] = useState(() => readResearchDepth(null))
  // Research notices under the header (lane R: D-9/D-11/D-12): one boolean per surface.
  const [researchNotices, setResearchNotices] = useState(() => readResearchNotices(null))
  // D-9 UC-1 consumers outside Research (Breadth drill, Screener, Wire): one boolean each.
  const [memberInterestSurfaces, setMemberInterestSurfaces] = useState(() => readMemberInterestSurfaces(null))
  // Calendar depth (Lane R): one boolean per surface, all false until the payload says otherwise.
  const [calendarDepth, setCalendarDepth] = useState(() => readCalendarDepth(null))
  const [cohortsWithdrawn, setCohortsWithdrawn] = useState([])
  // RM-N11 item 4's client half: the EFFECTIVE cohort list `_access_payload`
  // serves (`rollout_gate.client_cohorts` -- kill switch evaluated first, so a
  // switched-off cohort is simply absent). Default EMPTY: the pre-settle render,
  // a failed fetch and an old server all read as "in no cohort". First consumer:
  // the UCT Terminal shell (`pages/terminal/terminalGate.js`).
  const [cohorts, setCohorts] = useState([])
  // S7 filing watch. Default FALSE like the Technical tab: an enablement
  // gate must never default to exposed while the payload is still loading.
  const [s7FilingWatchEnabled, setS7FilingWatchEnabled] = useState(false)
  // Auto Structures (AUTO_STRUCTURES_ENABLED): present in the payload ONLY for an
  // admin while the flag is on; absent reads as false (enablement polarity).
  const [autoStructuresEnabled, setAutoStructuresEnabled] = useState(false)
  // Auto Structures for MEMBERS (AUTO_STRUCTURES_MEMBERS_ENABLED): present ONLY for a paid
  // non-admin while both flags are on; trusted tier only (the server filters the rows).
  const [autoStructuresMembersEnabled, setAutoStructuresMembersEnabled] = useState(false)
  const [chartIqEnabled, setChartIqEnabled] = useState(false)
  // Textbook support / resistance (AUTO_STRUCTURES_SR_ENABLED + MEMBER_SR_ROUND): present ONLY beside
  // one of the two keys above while the released S/R layer exists for this account's scope
  // (autoStructuresGate.levelsSrAvailable; a chart's own toggle reads the payload's `levels_sr`).
  const [levelsSrEnabled, setLevelsSrEnabled] = useState(false)
  // TERM-077 — watchlist "copy or link, chosen at import". Enablement gate,
  // default FALSE; the server sends the key only when it is on.
  const [watchlistCopyOrLinkEnabled, setWatchlistCopyOrLinkEnabled] = useState(false)
  // COV-10 — a /charts Watchlist widget subscribes to its group's scan, frozen or
  // tracking. Enablement gate, default FALSE; the key rides the payload only when on.
  const [chartsListSubscribeEnabled, setChartsListSubscribeEnabled] = useState(false)
  // Lane R (client-only, key on the payload only when on): COV-10 colour groups E-H on
  // /charts, and FT-046 per-surface how-to checklists. Enablement gates, default FALSE.
  const [chartsExtraGroupsEnabled, setChartsExtraGroupsEnabled] = useState(false)
  const [howToChecklistsEnabled, setHowToChecklistsEnabled] = useState(false)
  // FA/EE on FMP for the /research Financials + Estimates tabs. Default FALSE.
  const [researchFmpDepthEnabled, setResearchFmpDepthEnabled] = useState(false)
  // Breadth Data Charts V2 increments (DC-2 §2). Default FALSE, same enablement
  // polarity and the same reason. ⭐ These REPLACE the build-time
  // `VITE_BREADTH_CHARTS_V2_ENABLED`: baked into the bundle, a flip was a rebuild,
  // a rollback was a deploy, and a per-owner preview was inexpressible because
  // there is only one bundle. The server also accepts `admin`, which is why the
  // value arrives already resolved for THIS user — the client is told yes or no
  // and never re-derives it from a role it would have to keep in step.
  const [breadthDcV22Enabled, setBreadthDcV22Enabled] = useState(false)
  const [breadthDcV23Enabled, setBreadthDcV23Enabled] = useState(false)
  const [screenerFocusLayoutEnabled, setScreenerFocusLayoutEnabled] = useState(false)
  const [screenerNewTodayEnabled, setScreenerNewTodayEnabled] = useState(false)
  const [screenerFocusPhoneEnabled, setScreenerFocusPhoneEnabled] = useState(false)
  // The Screener as a customizable widget board (SCREENER_SCAN_BOARD_ENABLED; desktop only).
  const [screenerScanBoardEnabled, setScreenerScanBoardEnabled] = useState(false)
  // The Terminal's new shell, boards in tabs (TERMINAL_BOARD_TABS_ENABLED): present and true only
  // when the server says it is on for this viewer; anything else draws today's shell.
  const [terminalBoardTabsEnabled, setTerminalBoardTabsEnabled] = useState(false)
  const [journalWorkspaceEnabled, setJournalWorkspaceEnabled] = useState(false)
  const [screenerLayoutGalleryEnabled, setScreenerLayoutGalleryEnabled] = useState(false)
  const [screenerScanBoardTabletEnabled, setScreenerScanBoardTabletEnabled] = useState(false)
  const [screenerWorkspaceEnabled, setScreenerWorkspaceEnabled] = useState(false)
  // TERM-039 — member-facing feature status (the Support strip + the Beta mark).
  // ⛔ DEFAULTS NULL, which every surface renders as "not available" — never as an
  // empty list, because "we could not say" and "nothing is here" are different facts.
  const [featureStatus, setFeatureStatus] = useState(null)
  // ⛔ WAVE K KEEPS NO REACT STATE FOR THE NOTEBOOK'S FLAGS, deliberately.
  // They are LATCHED for the life of the tab (`notebookFlags.js`), so they can
  // never change — and a `useState` that can never change is a second copy of a
  // value that already has one authority, which is how the two halves drift.
  // The Notebook asks `notebookFlag()`; nothing re-renders on a flag.

  /**
   * ⛔⛔ ONE MAP, FOUR PATHS. Every server-served flag is applied here and only
   * here: the initial `/api/auth/me` (and every `refetch` through it), login,
   * the TOTP second factor, and signup.
   *
   * ⚰️ This said "signup, login, refresh and the initial /api/auth/me" — wrong
   * twice, and a comment naming a mechanism is a claim about a run. `refetch` IS
   * the /me path, so that list double-counted one seat and omitted the real
   * fourth, the second factor. An auditor would have hunted a "refresh" seat
   * that does not exist and left `verifyTotp` unexamined.
   *
   * ⚰️ It was four hand-copied blocks of three lines. Adding Wave K's flags
   * would have made it four blocks of SEVEN — and the failure mode of that
   * shape is silent: a flag wired into three paths and missed in the fourth
   * works everywhere except the one entry point nobody tested, which is
   * typically signup. `K-R10` asserts every flag reaches all four paths.
   *
   * ⛔ EACH TEST IS WRITTEN OUT, not generalised to truthiness. `!== false` and
   * `=== true` are DIFFERENT DEFAULTS on purpose (kill switch vs enablement
   * gate) and collapsing them to `!!` would silently flip a polarity —
   * `lesson_chosen_with_nullish_consumed_with_truthiness`.
   */
  const SERVER_FLAGS = [
    ['hub_preview_enabled', (d) => d.hub_preview_enabled !== false, setHubPreviewEnabled],
    // Study: same kill-switch polarity as the hub (spec 2026-10-17 §13.2 T10).
    ['study_enabled', (d) => d.study_enabled !== false, setStudyEnabled],
    ['research_technical_tab_enabled', (d) => d.research_technical_tab_enabled === true, setResearchTechnicalTabEnabled],
    ['research_flow_tab_enabled', (d) => d.research_flow_tab_enabled === true, setResearchFlowTabEnabled],
    ['decision_record_enabled', (d) => d.decision_record_enabled === true, setDecisionRecordEnabled],
    ['ticker_history_enabled', (d) => d.ticker_history_enabled === true, setTickerHistoryEnabled],
    ['wisdom_ticker_history_enabled', (d) => d.wisdom_ticker_history_enabled === true, setWisdomTickerHistoryEnabled],
    ['wisdom_archive_enabled', (d) => d.wisdom_archive_enabled === true, setWisdomArchiveEnabled],
    ['desk_archive_tab', (d) => d.desk_archive_tab === true, setDeskArchiveTab],
    ['address_space_enabled', (d) => d.address_space_enabled === true, setAddressSpaceEnabled],
    ['options_chain_enabled', (d) => d.options_chain_enabled === true, setOptionsChainEnabled],
    ['options_vol_surface_enabled', (d) => d.options_vol_surface_enabled === true, setOptionsVolSurfaceEnabled],
    ['options_backtest_enabled', (d) => d.options_backtest_enabled === true, setOptionsBacktestEnabled],
    ['seasonality_enabled', (d) => d.seasonality_enabled === true, setSeasonalityEnabled],
    ['onboarding', (d) => d.onboarding === true, setOnboardingDue],
    // COV-04: the key rides the payload ONLY when on; absent reads as false.
    ['filing_blackline_enabled', (d) => d.filing_blackline_enabled === true, setFilingBlacklineEnabled],
    // COV-02/03: same form -- the key rides the payload ONLY when on; absent reads as false.
    ['options_screener_enabled', (d) => d.options_screener_enabled === true, setOptionsScreenerEnabled],
    // O12: same form -- each key rides the payload ONLY when on; absent reads as false.
    ['iv_history_enabled', (d) => d.iv_history_enabled === true, setIvHistoryEnabled],
    ['options_strategy_screens_enabled', (d) => d.options_strategy_screens_enabled === true, setOptionsStrategyScreensEnabled],
    ['research_people_enabled', (d) => d.research_people_enabled === true, setResearchPeopleEnabled],
    ['estimate_history_enabled', (d) => d.estimate_history_enabled === true, setEstimateHistoryEnabled],
    ['filings_feed_enabled', (d) => d.filings_feed_enabled === true, setFilingsFeedEnabled],
    ['cohorts', (d) => (Array.isArray(d.cohorts) ? d.cohorts.filter((c) => typeof c === 'string') : []), setCohorts],
    // Research > Depth: several keys, each present only when on (researchDepthFlags.js).
    ['research_depth', readResearchDepth, setResearchDepth],
    // Research notices: several keys, each present only when on (researchNoticeFlags.js).
    ['research_notices', readResearchNotices, setResearchNotices],
    // D-9 member-interest consumers: same form (lib/memberInterest.js).
    ['member_interest_surfaces', readMemberInterestSurfaces, setMemberInterestSurfaces],
    // Calendar depth (Lane R): same form (calendarDepthFlags.js).
    ['calendar_depth', readCalendarDepth, setCalendarDepth],
    ['cohorts_withdrawn', (d) => (Array.isArray(d.cohorts_withdrawn) ? d.cohorts_withdrawn : []), setCohortsWithdrawn],
    ['s7_filing_watch_enabled', (d) => d.s7_filing_watch_enabled === true, setS7FilingWatchEnabled],
    ['breadth_dc_v2_2_enabled', (d) => d.breadth_dc_v2_2_enabled === true, setBreadthDcV22Enabled],
    ['breadth_dc_v2_3_enabled', (d) => d.breadth_dc_v2_3_enabled === true, setBreadthDcV23Enabled],
    ['screener_focus_layout_enabled', (d) => d.screener_focus_layout_enabled === true, setScreenerFocusLayoutEnabled],
    ['screener_new_today_enabled', (d) => d.screener_new_today_enabled === true, setScreenerNewTodayEnabled],
    ['screener_focus_phone_enabled', (d) => d.screener_focus_phone_enabled === true, setScreenerFocusPhoneEnabled],
    ['screener_scan_board_enabled', (d) => d.screener_scan_board_enabled === true, setScreenerScanBoardEnabled],
    ['terminal_board_tabs_enabled', (d) => d.terminal_board_tabs_enabled === true, setTerminalBoardTabsEnabled],
    ['journal_workspace_enabled', (d) => d.journal_workspace_enabled === true, setJournalWorkspaceEnabled],
    ['screener_layout_gallery_enabled', (d) => d.screener_layout_gallery_enabled === true, setScreenerLayoutGalleryEnabled],
    ['screener_scan_board_tablet_enabled', (d) => d.screener_scan_board_tablet_enabled === true, setScreenerScanBoardTabletEnabled],
    ['screener_workspace_enabled', (d) => d.screener_workspace_enabled === true, setScreenerWorkspaceEnabled],
    ['watchlist_copy_or_link_enabled', (d) => d.watchlist_copy_or_link_enabled === true, setWatchlistCopyOrLinkEnabled],
    ['charts_list_subscribe_enabled', (d) => d.charts_list_subscribe_enabled === true, setChartsListSubscribeEnabled],
    ['charts_extra_groups_enabled', (d) => d.charts_extra_groups_enabled === true, setChartsExtraGroupsEnabled],
    ['how_to_checklists_enabled', (d) => d.how_to_checklists_enabled === true, setHowToChecklistsEnabled],
    ['research_fmp_depth_enabled', (d) => d.research_fmp_depth_enabled === true, setResearchFmpDepthEnabled],
    ['auto_structures_enabled', (d) => d.auto_structures_enabled === true, setAutoStructuresEnabled],
    ['auto_structures_members_enabled', (d) => d.auto_structures_members_enabled === true, setAutoStructuresMembersEnabled],
    ['chart_iq_enabled', (d) => d.chart_iq_enabled === true, setChartIqEnabled],
    ['levels_sr_enabled', (d) => d.levels_sr_enabled === true, setLevelsSrEnabled],
    // Not a boolean: the server's derived list. `readFeatureStatus` returns null for
    // anything it cannot vouch for, so a missing field reads as "not measured".
    ['feature_status', readFeatureStatus, setFeatureStatus],
  ]

  const applyServerFlags = (data) => {
    for (const [, read, set] of SERVER_FLAGS) set(read(data || {}))
    // the phone apps' billing mode (lib/billingMode.js): fails closed to 'none' when absent
    try { setBillingModes(data?.billing?.app_modes) } catch { /* never breaks the auth path */ }
    // ⛔ The Notebook LATCHES its own answer for the life of the tab (K-R9).
    // This call is what feeds the latch; the latch decides whether to take it.
    //
    // ⛔⛔ DERIVED FROM `FLAG_FALLBACKS`, NEVER RE-TYPED HERE. This was four
    // hand-copied keys, and a fifth (`notebook_door_guard`, Q1 fix 6's rollback
    // lever) would have had to be added in this file as well as the module that
    // already owns the list — the second-authority-over-one-value defect, in
    // the file K-R10 exists to keep honest. A key added to the module now
    // arrives here the day it lands.
    latchNotebookFlags(Object.fromEntries(
      Object.keys(FLAG_FALLBACKS).map((k) => [k, (data || {})[k]]),
    ))
    // ⭐ GT (D1) — the per-member runtime-pane permission, LATCHED per tab like
    // the Notebook's flags (`runtimePaneGate.js`). No React state: the chart
    // engine asks `runtimePaneEnabled()`, which reads the latch.
    latchRuntimePanePermission(data)
  }
  const [loading, setLoading] = useState(true)
  // R2 (2026-08-22 stress repro): a TRANSIENT failure on session validation
  // (5xx, or the fetch itself threw) must never read as "logged out" — only a
  // definitive answer from the backend (ok, or a 4xx rejection) may decide
  // auth state. True only when the INITIAL /api/auth/me could not answer for
  // a transient reason; AuthGuard renders its splash + auto-retries on it
  // instead of bouncing to /login.
  const [authTransient, setAuthTransient] = useState(false)
  // ⚡ (2026-11-30, lib/authSnapshot.js) the member is SEEDED from the last /me answer this browser kept, so a warm reload
  // renders while /me is on its way (a deploy held it 21.7 s): true until /me has answered definitively. A rejection
  // clears the member (AuthGuard: /login), another member's answer replaces it, a transient failure keeps it and asks again.
  const [authProvisional, setAuthProvisional] = useState(false)
  const provisionalRef = useRef(false)
  const seededAtRef = useRef(0)

  // Mirror of `user` for fetchUser's transient branch. fetchUser is a stable
  // useCallback([]) — reading the `user` state inside it would be a stale
  // closure, so the ref tracks the last committed value instead.
  const userRef = useRef(null)
  useEffect(() => { userRef.current = user }, [user])
  // ⛔⛔ THE SINGLE WRITER of the out-of-React account id. Six client call sites
  // advance a note's server revision and must record it in the durable landed
  // ring or the drain forks the member's note (measured 2026-09-12); two of them
  // are plain lib functions that cannot call a hook. This is the ONE place the
  // signed-in user is established, so it is the one place that publishes it.
  // ⛔ Clearing on sign-out is not optional: a stale id points a write at the
  // PREVIOUS member's IndexedDB store.
  useEffect(() => { setCurrentAccountId(user?.id ?? null) }, [user])
  // ⛔⛔ And the same for the PREFERENCES hook's module state (held merges, re-read series, write
  // backoff, origin tags) and its cached preferences: sign-out is not a reload, and a merge held
  // for one member must never replay into the next member's account. Published once auth has
  // ANSWERED, so boot's `null` before /api/auth/me is not read as a sign-out.
  useEffect(() => { if (!loading) publishPrefsUser(user?.id ?? null) }, [user, loading])

  const fetchUser = useCallback(async () => {
    // The backend did not ANSWER (>=500, or fetch threw). Distinct from a
    // 401/403, which is the backend answering "no".
    const transientFailure = () => {
      // (re-review of #3518, W1) a seeded page's failed /me starts the window's clock in the record: a reload sees it
      if (provisionalRef.current) noteAuthSeedFailure()
      if (!userRef.current) {
        // Initial load: we don't KNOW yet — flag it rather than committing
        // user=null-as-logged-out.
        setAuthTransient(true)
      }
      // A refetch blip with a user already in state: keep the user and ALL
      // plan state untouched — a 503 must not log anyone out.
      return { plan: 'free', role: null, transient: true }
    }
    try {
      // The first check takes the request main.jsx started as the page loaded (lib/bootFetch.js), so it
      // is not one round trip behind the first render. Missing, stale or failed: fetch as always.
      const boot = takeBootMe()
      const bootRes = boot ? await boot : null
      const res = bootRes || await fetch('/api/auth/me')
      const fromBoot = !!bootRes && res === bootRes
      if (res.ok) {
        const data = await res.json()
        if (fromBoot) noteBootUser(data.user?.id ?? null)
        // ⛔⛔ (Lane O1) this browser's member data becomes THIS member's before anything renders for them, and BEFORE the
        // auth record below is rewritten (it is the legacy owner's evidence). Another member held in this page: reload.
        // (a change of owner loads the swap first; if it cannot load, this is a transient failure: nothing is shown)
        await adoptMemberStorage(data.user?.id ?? null)
        if (notePageMember(data.user?.id ?? null)) reloadForNewMember()
        // ⭐ (2026-11-29, /charts first open) the member is published BEFORE React renders them. The readers gated on
        // the user (usePreferences(!loading && !!user), the board) mount in the commit that sets it, and SWR fetches
        // from a layout effect, which runs before this provider's passive effect below: with the member unpublished
        // the preferences fetcher refused (and consumed) the boot answer and asked again, ~160-230 ms of every open
        // (AuthContext.bootPrefs.test.jsx). The effect below still publishes on every committed change; this is the
        // same value, earlier.
        publishPrefsUser(data.user?.id ?? null)
        setSignedInHint(!!data.user)
        // ⛔ (2026-11-29) the device's copy of a board is only ever this member's: another member's goes now, before any
        // board can render (lib/boardSnapshot.js)
        reconcileBoardSnapshot(data.user?.id ?? null)
        // the answer is the authority from here: kept for the next warm reload (or deleted, naming nobody)
        writeAuthSnapshot(data)
        provisionalRef.current = false
        setAuthProvisional(false)
        setUser(data.user)
        setPlan(data.plan)
        setSubscription(data.subscription || null)
        setTrial(data.trial || null)
        setAnnualAvailable(!!(data.billing && data.billing.annual_available))
        applyServerFlags(data)
        setAuthTransient(false)
        return { plan: data.plan, role: data.user?.role }
      } else if (res.status >= 500) {
        return transientFailure()
      } else {
        // Definitive rejection — 401/403 (and every other 4xx, unchanged
        // from today's behavior): logged out, and any transient flag clears.
        if (fromBoot) noteBootUser(null)
        // (iOS PR-10) inside the phone app a dropped cookie is not a sign-out: the shell re-signs in with its device
        // credential and reloads the page (at most once a minute; a no-op in a browser and when the feature is dark)
        if (res.status === 401) sessionRecover()
        // (Lane X12) a session the device guard ended says why; the sign-in page tells the member (lazy: not in the entry)
        if (res.status === 401) await import('../lib/signedOutReason').then((m) => m.noteSignedOutReason(res), () => {})
        publishPrefsUser(null)
        setSignedInHint(false)
        // ⛔ a seeded member is never left on screen once auth has said no
        clearAuthSnapshot()
        provisionalRef.current = false
        setAuthProvisional(false)
        clearCachedDefinitions()     // (2026-11-26) the member's kept definitions list is forgotten (`lib/userDefsForget.js`)
        setUser(null)
        setPlan('free')
        setSubscription(null)
        setTrial(null)
        setAuthTransient(false)
        // ⛔ (Lane O1) nobody is signed in: the member data on this device is sealed to its owner, never left for the next
        // (after the member is cleared: nothing waits on the swap's chunk to leave the screen)
        try { await sealMemberStorageLazy() } catch { /* the next member's arrival seals it before they render */ }
        return { plan: 'free', role: null }
      }
    } catch {
      return transientFailure()
    } finally {
      setLoading(false)
    }
  }, [])

  // ⚡ (2026-11-30) the seed, in a layout effect: committed before the first paint, so the shell never shows the splash
  // for a member this browser holds. The fields are set as /me's success sets them (setUser etc. + applyServerFlags).
  useLayoutEffect(() => {
    const data = readAuthSnapshot()
    if (!data?.user) return
    provisionalRef.current = true
    seededAtRef.current = Date.now()
    // ⛔ (Lane O1) never seeded over ANOTHER account's data on this browser: /me answers first, and the swap runs then
    if (!ownerIs(data.user.id)) return
    notePageMember(data.user.id)
    publishPrefsUser(data.user.id)
    // a record is only ever written for a member who may enter (lib/authSnapshot.js): the verification state is not kept
    data.user = { ...data.user, email_verified: true }
    setUser(data.user)
    setPlan(data.plan)
    setAnnualAvailable(false)
    setTrial(data.trial?.active ? { active: true } : null)
    try { applyServerFlags(data) } catch { /* a flag the seed cannot carry stays at its default */ }
    setAuthProvisional(true)
    setLoading(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => { fetchUser() }, [fetchUser])
  // ⛔ (review of #3518, S1) the seed's window is BOUNDED: no definitive /me answer within AUTH_PROVISIONAL_MAX_MS of the
  // seed (a long outage, a hung request) and it ends. The member is cleared, and AuthGuard shows its splash while /me is
  // asked again; the record itself stays (the member may well be signed in: only /me can say).
  const [seedEnded, setSeedEnded] = useState(false)
  useEffect(() => {
    if (!authProvisional) return undefined
    const t = setTimeout(() => {
      if (!provisionalRef.current) return
      // a /me that hung the whole window (no failure to note) spends it too, from the seed: a reload does not seed again
      noteAuthSeedFailure({ now: seededAtRef.current })
      provisionalRef.current = false
      setAuthProvisional(false)
      setUser(null)
      setPlan('free')
      setAuthTransient(true)
      setSeedEnded(true)
    }, authSeedWindowLeft())
    return () => clearTimeout(t)
  }, [authProvisional])
  // a seeded member whose /me could not answer (a deploy, a blip): asked again until it does, the seed kept meanwhile;
  // and after the window, until /me answers at all
  useEffect(() => {
    if (!authProvisional && !(seedEnded && authTransient)) return undefined
    const t = setInterval(() => { fetchUser() }, AUTH_PROVISIONAL_RETRY_MS)
    return () => clearInterval(t)
  }, [authProvisional, seedEnded, authTransient, fetchUser])

  // OI-17 follow-up: livePriceStore's poll has no session context of its own — a
  // 401 there means the session died mid-poll, and only AuthContext can turn that
  // into a real definitive check. Re-running fetchUser here is exactly `retryAuth`:
  // a genuine 401 flips `user` to null and AuthGuard redirects to /login (the
  // visible signal that was missing); a false alarm (a momentary blip on that one
  // endpoint) leaves the session untouched, same as any other transient failure.
  useEffect(() => {
    setUnauthorizedHandler(() => { fetchUser() })
    return () => setUnauthorizedHandler(null)
  }, [fetchUser])

  // The cross-tab re-check (see AUTH_PING_KEY above). It asks /me WHO this cookie is and commits
  // (through fetchUser) only when the answer is a different member, or none: the same member costs
  // one GET and re-renders nothing (fetchUser would hand every `user`-keyed effect a new object).
  // A transient failure changes nothing.
  const recheckIdentity = useCallback(async () => {
    let id
    try {
      const res = await fetch('/api/auth/me')
      if (res.status >= 500) return
      id = res.ok ? ((await res.json())?.user?.id ?? null) : null
    } catch { return }
    if (id !== (userRef.current?.id ?? null)) fetchUser()
  }, [fetchUser])
  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    let lastVisibleCheck = 0
    const onStorage = (e) => { if (e.key === AUTH_PING_KEY) recheckIdentity() }
    const onVisible = () => {
      if (typeof document === 'undefined' || document.visibilityState !== 'visible') return
      const now = Date.now()
      if (now - lastVisibleCheck < AUTH_RECHECK_MIN_MS) return
      lastVisibleCheck = now
      recheckIdentity()
    }
    window.addEventListener('storage', onStorage)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('storage', onStorage)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [recheckIdentity])

  // Recovery after a wake or a network return (lib/recovery.js, desktop plan 6.4): sign-in is
  // re-checked FIRST (the same identity check as above: a dropped session signs out, the same member
  // costs one GET and re-renders nothing), then the live streams reconnect. For every member.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    setRecoveryAuthCheck(recheckIdentity)
    // The coordinator loads after boot, so it is not on the page's first-open bytes.
    let uninstall = null
    let gone = false
    import('../lib/recovery').then((m) => { if (!gone) uninstall = m.appRecovery().install() }).catch(() => {})
    return () => { gone = true; uninstall?.(); setRecoveryAuthCheck(null) }
  }, [recheckIdentity])

  // ⭐ login / logout ride a deploy drain's 503 + Retry-After (lib/retryAfter503.js): the member never resubmits
  // because a container was restarting. verifyTotp does not (see there).
  const login = async (email, password) => {
    const res = await fetchRiding503('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    })
    if (!res.ok) {
      throw new Error(await failureDetail(res, 'Login failed'))
    }
    const data = await res.json()
    // 2FA accounts don't get a session from the password alone — the caller
    // shows the code step and finishes via verifyTotp.
    if (data.requires_totp) return data
    await adoptMemberStorage(data.user?.id ?? null)   // (Lane O1) see fetchUser
    if (notePageMember(data.user?.id ?? null)) reloadForNewMember()
    setUser(data.user)
    pingOtherTabs()
    setPlan(data.plan)
    setTrial(data.trial || null)
    setAnnualAvailable(!!(data.billing && data.billing.annual_available))
    applyServerFlags(data)
    return data
  }

  // Second half of a 2FA login: the challenge token from login() plus a
  // 6-digit authenticator code (or a backup code) → real session.
  const verifyTotp = async (challengeToken, code) => {
    // ⛔ NOT ridden (unlike login / logout): a verify the drain cancelled may already have spent a one-time backup
    // code, so a silent retry could answer "invalid code". A 503 shows the honest restarting message instead.
    const res = await fetch('/api/auth/login/totp-verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ challenge_token: challengeToken, code }),
    })
    if (!res.ok) {
      const e = new Error(await failureDetail(res, 'Verification failed'))
      e.status = res.status
      throw e
    }
    const data = await res.json()
    await adoptMemberStorage(data.user?.id ?? null)   // (Lane O1) see fetchUser
    if (notePageMember(data.user?.id ?? null)) reloadForNewMember()
    setUser(data.user)
    pingOtherTabs()
    setPlan(data.plan)
    setTrial(data.trial || null)
    setAnnualAvailable(!!(data.billing && data.billing.annual_available))
    applyServerFlags(data)
    return data
  }

  const signup = async (email, password, displayName, referralCode) => {
    const body = { email, password, display_name: displayName }
    if (referralCode) body.referral_code = referralCode
    const res = await fetch('/api/auth/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!res.ok) {
      const err = await res.json()
      throw new Error(err.detail || 'Signup failed')
    }
    const data = await res.json()
    await adoptMemberStorage(data.user?.id ?? null)   // (Lane O1) see fetchUser
    if (notePageMember(data.user?.id ?? null)) reloadForNewMember()
    setUser(data.user)
    pingOtherTabs()
    setPlan(data.plan)
    setTrial(data.trial || null)
    setAnnualAvailable(!!(data.billing && data.billing.annual_available))
    applyServerFlags(data)
    return data
  }

  const logout = async () => {
    // ⛔ (review of #3518, S2) the device forgets the member FIRST, synchronously: a sign-out held by a deploy and a tab
    // closed meanwhile must never leave the member seeded on a shared device
    clearAuthSnapshot()
    clearBoardSnapshot()   // (2026-11-29) the member's board copy never outlives their session on this device
    // (2026-12-02) ...nor the kept definitions list: only the 401 path forgot it; a pressed sign-out left it in storage
    clearCachedDefinitions()
    setSignedInHint(false)
    provisionalRef.current = false
    setAuthProvisional(false)
    // ⛔⛔ (Lane O1) the member's data on this device is sealed to them (moved to their vault) before the sign-out is sent:
    // the next account to sign in here never reads it, and this member gets it back when they return
    try { await sealMemberStorageLazy() } catch { /* the next member's arrival seals it before they render */ }
    // (iOS PR-10) inside the phone app the shell revokes its "stay signed in" credential BEFORE the logout request, while
    // the cookie still works, then wipes its Keychain; a no-op in a browser. After the synchronous forgetting above (AS10:
    // the device forgets the member before anything is awaited). Bounded: a shell that never answers cannot hold it.
    await Promise.race([sessionSignOut(), new Promise((r) => setTimeout(r, 2000))])
    // (owner decision D4) ...and the app icon forgets them too: no unread count, no symbols in the long-press menu.
    // Fire-and-forget no-ops outside a shell with the capability.
    forgetAppMember()
    // (uct-ios v11, lane R3) ...and its offline copy of their pages (Today, lists, last chart) goes. Again after the
    // logout request below, so a save that raced this one cannot outlive the sign-out. A no-op without the capability.
    clearOfflinePages()
    // (iOS PR-9) ...and this iPhone stops receiving the member's alerts (a shared phone). Same bound, same no-op rules.
    await Promise.race([unregisterThisDevice(), new Promise((r) => setTimeout(r, 2000))])
    await fetchRiding503('/api/auth/logout', { method: 'POST' })
    clearOfflinePages()
    // (review of #3733) ...and AGAIN here: while the request was out the member was still the list's owner
    // (useUserDefinitions `_defsCacheOwner`), so a list read answering in that window (a mount, the 15 s poll, a mutate)
    // wrote the kept list back. From setUser(null) on nobody owns it and nothing writes it
    clearCachedDefinitions()
    setUser(null)
    pingOtherTabs()
    setPlan('free')
    setTrial(null)
    clearIntroSeen()
  }

  const startCheckout = async (billing = 'monthly') => {
    // ⛔ the second safety net behind every PurchaseSurface: the app never opens a checkout it may not show
    if (billingMode() !== 'web') throw new BillingUnavailableError()
    const res = await fetch('/api/auth/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ plan: billing === 'annual' ? 'annual' : 'monthly' }),
    })
    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      throw new Error(err.detail || 'Failed to create checkout session')
    }
    const data = await res.json()
    window.location.href = data.checkout_url
  }

  const openPortal = async () => {
    if (billingMode() !== 'web') throw new BillingUnavailableError()
    const res = await fetch('/api/auth/portal', { method: 'POST' })
    if (!res.ok) throw new Error('Failed to create portal session')
    const data = await res.json()
    window.location.href = data.portal_url
  }

  // Single source of truth for "is this a paying user" — gates every
  // API-cost feature (Compass, voice, read-aloud). Mirrors the backend
  // is_paid_or_trial() chokepoint: admin OR paid plan OR active trial.
  // Admins always pass; trial users get full feature access.
  const isPaid = user?.role === 'admin'
    || ['pro', 'premium', 'lifetime'].includes(plan)
    || !!(trial && trial.active)

  return (
    <AuthContext.Provider value={{ authProvisional, user, plan, isPaid, subscription, trial, annualAvailable, hubPreviewEnabled, studyEnabled, researchTechnicalTabEnabled, researchFlowTabEnabled, decisionRecordEnabled, tickerHistoryEnabled, wisdomTickerHistoryEnabled, wisdomArchiveEnabled, deskArchiveTab, addressSpaceEnabled, optionsChainEnabled, optionsVolSurfaceEnabled, optionsBacktestEnabled, seasonalityEnabled, onboardingDue, filingBlacklineEnabled, researchDepth, researchNotices, memberInterestSurfaces, calendarDepth, cohorts, researchPeopleEnabled, estimateHistoryEnabled, filingsFeedEnabled, optionsScreenerEnabled, ivHistoryEnabled, optionsStrategyScreensEnabled, cohortsWithdrawn, s7FilingWatchEnabled, breadthDcV22Enabled, breadthDcV23Enabled, screenerFocusLayoutEnabled, screenerNewTodayEnabled, screenerFocusPhoneEnabled, screenerScanBoardEnabled, terminalBoardTabsEnabled, journalWorkspaceEnabled, screenerLayoutGalleryEnabled, screenerScanBoardTabletEnabled, screenerWorkspaceEnabled, watchlistCopyOrLinkEnabled, chartsListSubscribeEnabled, chartsExtraGroupsEnabled, howToChecklistsEnabled, researchFmpDepthEnabled, autoStructuresEnabled, autoStructuresMembersEnabled, chartIqEnabled, levelsSrEnabled, featureStatus, loading, authTransient, login, verifyTotp, signup, logout, startCheckout, openPortal, refetch: fetchUser, retryAuth: fetchUser }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within AuthProvider')
  return ctx
}

/**
 * Safe paid-status read for gating API-cost UI (Compass, voice, read-aloud).
 * Returns isPaid from context, but defaults to `true` when no AuthProvider is
 * mounted — that only happens in isolated component tests, never in the real
 * app (AuthProvider wraps the root). The authoritative cost protection is the
 * backend 402 gate; this hook only decides whether to render the affordance.
 */
export function useIsPaid() {
  const ctx = useContext(AuthContext)
  return ctx ? ctx.isPaid : true
}
