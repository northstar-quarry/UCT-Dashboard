// Lane O1 (2026-12-20) — ONE ACCOUNT'S DATA PER BROWSER. See memberScope.js for the design.
//
// Two halves:
//   * the swap itself: account A's member data on this browser never appears for account B after sign-out/sign-in, or
//     after a session that died; A gets it back; a browser from before this module hands its data to nobody unproven.
//   * THE AUDIT, as a rail: every member-data key the persistence census knows (kinds state / work / cache, in
//     localStorage, sessionStorage and IndexedDB) carries a verdict below. A new key with no verdict is red, by name.
import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  OWNER_KEY, VAULT_PREFIX, UNCLAIMED, MEMBER_LOCAL_KEYS, MEMBER_LOCAL_PREFIXES, MEMBER_SESSION_KEYS, isMemberKey,
  reconcileMemberStorage, sealMemberStorage, ownsLiveStorage, legacyOwnerEvidence,
} from './memberScope'
import { notePageMember, adoptMemberStorage, __resetMemberScopeForTests } from './memberOwner'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const MANIFEST = JSON.parse(readFileSync(path.join(HERE, 'persistenceManifest.json'), 'utf8'))

// A's data on the device, one key of each kind of member data
const A_DATA = {
  'uct-chart-drawings': '{"NVDA":[{"id":"a1"}]}',
  'uct-chart-tracings': '{"v":1,"tracings":[{"id":"sA"}]}',
  'uct_flagged_pending': '[{"sym":"AAPL","op":"add","seq":1}]',
  'study.outbox': '[{"answer":"A"}]',
  'study.daily.2026-12-19': '{"score":9}',
  'uct.agent.conversation': '[{"role":"user","text":"A private question"}]',
  'uct.j2.notedraft.17': 'A unsaved draft',
  'uct.terminal.size.v1': '{"account":250000}',
  'uct.typedHistory': '["ASTS"]',
}
const put = (o) => { for (const [k, v] of Object.entries(o)) localStorage.setItem(k, v) }
const visible = () => Object.fromEntries(Object.keys(A_DATA).map((k) => [k, localStorage.getItem(k)]))
const noneOfA = () => Object.fromEntries(Object.keys(A_DATA).map((k) => [k, null]))

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); __resetMemberScopeForTests() })

describe('the swap: account A\'s data never appears for account B on the same browser', () => {
  it('S1 A signs out, B signs in: B sees none of it; A signs in again: all of it is back', () => {
    reconcileMemberStorage('A')
    put(A_DATA)
    sealMemberStorage()
    expect(visible()).toEqual(noneOfA())
    reconcileMemberStorage('B')
    expect(visible()).toEqual(noneOfA())
    expect(ownsLiveStorage('B')).toBe(true)
    localStorage.setItem('uct.typedHistory', '["B_ONLY"]')    // B's own
    sealMemberStorage()
    reconcileMemberStorage('A')
    expect(visible()).toEqual(A_DATA)
    sealMemberStorage()
    reconcileMemberStorage('B')
    expect(localStorage.getItem('uct.typedHistory')).toBe('["B_ONLY"]')
  })

  it('S2 no sign-out (the session died, /me names B next): A\'s data is sealed to A on B\'s arrival', () => {
    reconcileMemberStorage('A')
    put(A_DATA)
    reconcileMemberStorage('B')
    expect(visible()).toEqual(noneOfA())
    expect(localStorage.getItem(`${VAULT_PREFIX}A:uct.agent.conversation`)).toContain('A private question')
  })

  it('S3 the same member back: what their tabs wrote after the sign-out is kept, the rest restored', () => {
    reconcileMemberStorage('A')
    put(A_DATA)
    sealMemberStorage()
    localStorage.setItem('uct.typedHistory', '["WRITTEN_AFTER_SIGN_OUT"]')
    reconcileMemberStorage('A')
    expect(localStorage.getItem('uct.typedHistory')).toBe('["WRITTEN_AFTER_SIGN_OUT"]')
    expect(localStorage.getItem('study.outbox')).toBe(A_DATA['study.outbox'])
  })

  it('S4 ...but written after A signed out and before B arrived, it is A\'s, not B\'s', () => {
    reconcileMemberStorage('A')
    sealMemberStorage()
    localStorage.setItem('uct.typedHistory', '["A_LATE_WRITE"]')   // a dying tab of A's
    reconcileMemberStorage('B')
    expect(localStorage.getItem('uct.typedHistory')).toBeNull()
    expect(localStorage.getItem(`${VAULT_PREFIX}A:uct.typedHistory`)).toBe('["A_LATE_WRITE"]')
  })

  it('S5 a browser from before this module, whose records name A: its data is A\'s and never B\'s', () => {
    put(A_DATA)
    localStorage.setItem('uct_flagged_owner', 'A')
    expect(legacyOwnerEvidence()).toBe('A')
    reconcileMemberStorage('B')
    expect(visible()).toEqual(noneOfA())
    sealMemberStorage()
    reconcileMemberStorage('A')
    expect(visible()).toEqual(A_DATA)
  })

  it('S5b ...whose per-account keys name only A: A\'s; a second account\'s key anywhere: nobody\'s', () => {
    put(A_DATA)
    localStorage.setItem('uct-restore-points:A', '[]')
    localStorage.setItem('uct.agent.welcomed.anon', '1')        // signed out: names nobody
    expect(legacyOwnerEvidence()).toBe('A')
    localStorage.setItem('uct.desk.v1:C:board1', '{}')
    expect(legacyOwnerEvidence()).toBeNull()
  })

  it('S6 ...whose records name nobody (or disagree): sealed UNCLAIMED, handed to nobody who signs in next', () => {
    put(A_DATA)
    localStorage.setItem('uct.meSnapshot.v1', JSON.stringify({ userId: 'A' }))
    localStorage.setItem('uct.boardSnapshot.v1', JSON.stringify({ userId: 'C' }))   // the records disagree
    expect(legacyOwnerEvidence()).toBeNull()
    reconcileMemberStorage('B')
    expect(visible()).toEqual(noneOfA())
    sealMemberStorage()
    reconcileMemberStorage('A')
    expect(visible()).toEqual(noneOfA())
    expect(localStorage.getItem(`${VAULT_PREFIX}${UNCLAIMED}:study.outbox`)).toBe(A_DATA['study.outbox'])
  })

  it('S7 a tab\'s member drafts (sessionStorage) are cleared when the owner changes, kept for the same owner', () => {
    reconcileMemberStorage('A')
    sessionStorage.setItem('uct.authoring.drafts.v1', 'A draft')
    reconcileMemberStorage('A')
    expect(sessionStorage.getItem('uct.authoring.drafts.v1')).toBe('A draft')
    reconcileMemberStorage('B')
    expect(sessionStorage.getItem('uct.authoring.drafts.v1')).toBeNull()
  })

  it('S8 device settings and market caches are not touched', () => {
    reconcileMemberStorage('A')
    localStorage.setItem('study.sfx.muted', '1')
    localStorage.setItem('barspack.version', '42')
    reconcileMemberStorage('B')
    expect(localStorage.getItem('study.sfx.muted')).toBe('1')
    expect(localStorage.getItem('barspack.version')).toBe('42')
  })

  it('S9 the page reloads when a DIFFERENT member arrives in a page that held one (in-memory copies)', async () => {
    expect(notePageMember('A')).toBe(false)
    expect(notePageMember('A')).toBe(false)
    expect(notePageMember(null)).toBe(false)
    expect(notePageMember('B')).toBe(true)
    await adoptMemberStorage('B')
    expect(localStorage.getItem(OWNER_KEY)).toBe('B')
  })
})

// ─── THE AUDIT (PR body: the storage-key table) ─────────────────────────────────────────────────
// sealed      moved with its account by memberScope (localStorage) or cleared on a change of owner (sessionStorage)
// per-account the key itself names the account (or an id only that account can see): another account never reads it
// own-owner   the module keeps its own owner check and deletes it for anyone else / on sign-out
// device      not member data (market data, device UI state, one-time tips)
const AUDIT = {
  sealed: [
    'uct-chart-drawings', 'uct-chart-tracings', 'uct_flagged', 'uct_leaders', 'uct.agent.conversation', 'uct.aisearch.saved',
    'uct.aisearch.handoff', 'uct.jw.lastNote', 'uct.charts.watchlist.lastList.v1', 'breadth_scan_reviewed_v1',
    'charts_mobile_sym', 'uct.charts.mobileRecents', 'uct.typedHistory', 'uct.terminal.history', 'uct.terminal.recentFunctions',
    'uct.groups.recents', 'uct.activity.sym', 'uct.desk.article.progress', 'desk_video_progress', 'uct.tfHabit.v1',
    'uct.j2.firstReport.seen', 'uct.j2.revengeDismissed', 'uct.j2.notedraft.*', 'uct.nb.tickerSuggest.no.*', 'readaloud.pos.*',
    'study.*', 'study.blitz.best', 'study.blitz.tutorialSeen', 'study.daily.*', 'study.daily.streak', 'study.earnings.best',
    'study.greeks.best', 'study.history.best', 'study.howto.*', 'study.match.best.*', 'study.mistake.best', 'study.outbox',
    'study.payoff.best', 'study.sectors.best', 'study.set.cache', 'study.size.best', 'study.survive.best', 'study.tf.best',
    'study.ticket.best',
    // sessionStorage
    'uct.agent.activeDraft', 'uct.agent.lastSaved', 'uct.authoring.drafts.v1', 'uct.j2.askInsert.pending', 'uct.review.session',
    'uct.terminal.revertLayout', 'uct.screener.named',
  ],
  'per-account': [
    'uct_notebook_*/conflicts', 'uct_notebook_*/notes', 'uct_notebook_*/outbox', 'compass.eod_spoken.*.*',
    'compass.weekly_spoken.*.*', 'compass.tradereview_spoken.*', 'uct-restore-points:*', 'uct.agent.welcomed.*',
    'uct.agent.welcomed.1', 'uct.agent.welcomed.anon', 'uct.charts.watchlist.lastList.v1.u*', 'uct.desk.v1:*:*',
    'uct.j2.nudges.dismissed.*', 'uct.nb.widgetDraft.*', 'uct.nb.widgetDraft.me', 'uct.nb.widgetUses.*',
    'uct.screener.landingSeed:*', 'uct.screener.lastScreen:*', 'uct.support.seen.*', 'uct.indicators.history.v1:*',
    'uct.nb.kindOfferApplied.*', 'uct.nb.kindOfferApplied.anon', 'uct.memberVault:*:*', 'uct.memberVault:~unclaimed:*',
    'uct.appOnboarding.done.*', // lane R2: the key is the member's id; it only ever says "this account finished them"
    'uct.j2.dayWords.*.*',      // words typed on a day's page that are not sent yet: the key is the member's id and the day
  ],
  'own-owner': ['uct.boardSnapshot.v1', 'uct.meSnapshot.v1', 'uct.userDefinitions.v1', 'uct.communityGate.v1', 'uct.layoutDockWidth.v1',
    // Support page drafts (pages/support/supportDrafts.js): stored with the member's id, read back only for that id,
    // deleted when anyone else arrives and at sign-out (the page's own listener, and hooks/useSupportUnread.js)
    'uct.support.drafts.v1'],
  device: [
    'uct_bars_v1/bars', 'uct_server_columns_v1/entries', 'barspack.hotVersion', 'barspack.lightSeed', 'barspack.lightVersion',
    'barspack.seed', 'barspack.version', 'breadthpack.seed', 'breadthpack.version', 'intradaypack.seed', 'intradaypack.version',
    'tipo:*', 'tmeta:*', 'uct.breadth.dates.v1', 'uct.breadth.dates.v1.nasdaq', 'uct.breadth.dates.v1.nyse',
    'uct.breadth.dates.v1.us', 'uct.breadth.recent.v1', 'uct.breadth.recent.v1.nasdaq', 'uct.breadth.recent.v1.nyse',
    'uct.breadth.recent.v1.us', 'uct.dayGainShape.v1', 'uct.deviceStore.expiredDNow', 'uct.deviceStore.files',
    'uct.deviceStore.firstSeedD', 'uct.deviceStore.firstSeedNow', 'uct.deviceStore.lastRun', 'uct.deviceStore.manifest',
    'uct.deviceStore.staleSince', 'uct.deviceWM', 'uct.etfSymbols.v1', 'uct.lastGood.v1:*', 'uct.secondaryNeeds.v1',
    'uct.themePerf.v1', 'uct.tickerUniverse', 'uct.tickerUniverse.common', 'uct.tickerUniverse.etfs', 'uct.appTheme.v1',
    'breadth_collapsed_cols', 'desk_section', 'desk_video_pos', 'hub.lastSection', 'j2_perf_tx_open', 'modelbook_panel_tab',
    'uct_intro_last_et_day', 'uct_intro_last_full_et_day', 'uct_intro_seen_v1', 'uct_massive_tune_collapsed', 'uct.agent.open',
    'uct.chart.drawtools.favpos.v1', 'uct.chart.toolbar.collapsed', 'uct.chartIq.planCardOpen', 'uct.charts.viewLock',
    'uct.charts.viewLock.*', 'uct.desk.tickersOpen', 'uct.draw.recentTools', 'uct.drawings.tapHintSeen',
    'uct.floor.avatarNudge.dismissed', 'uct.floor.lastChannel', 'uct.j2.analytics.section.*', 'uct.j2.nb.sidebarOpen',
    'uct.nb.inboundEmail.gateSeen', 'uct.nb.personalApi.gateSeen', 'uct.notebook.noteDetails.open',
    'uct.notebook.sidebar.moreOpen', 'uct.notebook.sidebar.tagsOpen', 'uct.notebook.tickersOpen', 'uct.rslane.tfs',
    // the market's state a note was read for ('caution'), no member content
    'uct.screener.marketNoteRead',
    // a Discord channel's id, used only when the server offers that channel to whoever is signed in
    'uct-discord-share-channel',
    'uct.screener.drawer.*', 'uct.screener.rail.*', 'uct.terminal.focusPanel',
    'voice.orb.coachmarkSeen', 'voice.orb.minimized',
    // Lane Y4: a time only (the newest Pick up place dismissed here), no member content
    'uct.pickup.dismissedAt',
    // QA pass 4: a count only (0 to 3 rows the Pick up card had on this device), no member content
    'uct.pickup.rows',
    // Lane A (privacy mode): 'on' or absent, this device's copy of the account's choice for the first paint; no member content
    'uct.privacyMode.v1',
    // sessionStorage
    'uct_intro_seen_session', 'uct:notebook-tour-offer', 'uct.authIntro', 'uct.indicatorDoor.pending',
    'uct.indicators.unavailable.dismissed.v1:*', 'uct.nb.pendingNotice', 'uct.pendingShare.v1', 'uct.quietReload.restore',
    'uct.screener.rsMarketHidden',
  ],
}
const VERDICT = new Map(Object.entries(AUDIT).flatMap(([v, keys]) => keys.map((k) => [k, v])))
const audited = MANIFEST.entries.filter((e) => ['localStorage', 'sessionStorage', 'indexedDB'].includes(e.store) && ['state', 'work', 'cache'].includes(e.kind))
// a pattern's sample key: '*' -> 'x'
const sample = (k) => k.replace(/\*/g, 'x')

describe('the audit: every member-data key on the device has a verdict', () => {
  it('NON-VACUITY: the census lists a real population of state/work/cache keys', () => {
    expect(audited.length).toBeGreaterThan(150)
  })
  it('every state / work / cache key in the manifest is classified (a new one: give it a verdict here)', () => {
    expect(audited.filter((e) => !VERDICT.has(e.key)).map((e) => `${e.store} ${e.key}`)).toEqual([])
  })
  it('every "sealed" localStorage key really is moved by memberScope; every "sealed" session key is cleared', () => {
    const wrong = []
    for (const e of audited) {
      if (VERDICT.get(e.key) !== 'sealed') continue
      if (e.store === 'localStorage' && !isMemberKey(sample(e.key))) wrong.push(e.key)
      if (e.store === 'sessionStorage' && !MEMBER_SESSION_KEYS.includes(e.key)) wrong.push(e.key)
    }
    expect(wrong).toEqual([])
  })
  it('nothing classified "device" is moved (a device key in the member lists would vanish on every switch)', () => {
    expect(audited.filter((e) => VERDICT.get(e.key) === 'device' && e.store === 'localStorage' && isMemberKey(sample(e.key))).map((e) => e.key)).toEqual([])
  })
  it('the member lists name only keys the manifest knows (no stale entry)', () => {
    const known = new Set(MANIFEST.entries.map((e) => e.key))
    const listed = [...MEMBER_LOCAL_KEYS, ...MEMBER_SESSION_KEYS, ...MEMBER_LOCAL_PREFIXES.map((p) => `${p}*`)]
    expect(listed.filter((k) => !known.has(k))).toEqual([])
  })
})
