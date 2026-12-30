import { useCallback, useEffect, useMemo, useRef } from 'react'
import { markSegmentHeadings } from '../components/wire/segmentHeadings'
import { findWireSection } from '../lib/wireLink'
import useSWR, { useSWRConfig } from 'swr'
import PullToRefresh from '../components/PullToRefresh'
import TileCard from '../components/TileCard'
import TickerPopup from '../components/TickerPopup'
import { SkeletonTileContent } from '../components/Skeleton'
import ReadAloudButton from '../components/voice/ReadAloudButton'
import MorningWireIndexes from '../components/tiles/MorningWireIndexes'
import MarketClock from '../components/tiles/MarketClock'
import CatalystTable from '../components/tiles/CatalystTable'
import WireArchive from '../components/wire/WireArchive'
import WireIndicatorStrip from '../components/wire/WireIndicatorStrip'
import useReadAloudFollow from '../hooks/useReadAloudFollow'
import useHubMode from '../hub/useHubMode'
import { useIsTouch } from '../hooks/useBreakpoint'
import useWireSection from '../hub/sections/wireSection'
import useTweetFeed from '../hooks/useTweetFeed'
import { rundownToSpeechText } from '../utils/htmlToSpeech'
import { timeAgo } from '../utils/timeAgo'
import useQuoteOfTheDay from '../hooks/useQuoteOfTheDay'
import SaveQuoteButton from '../components/quote/SaveQuoteButton'
import UIcon, { uiconSvgString } from '../components/ui/UIcon'
import { panelAsOf, useInTerminalPanel, usePanelFreshness } from '../components/terminal'
// SurfaceHeader, not PageHeader: inside a UCT Terminal panel (WIRE) the panel header already
// names the page, and the full-bleed PageHeader bar was a second title (lane C audit 2026-10-08).
import SurfaceHeader from './SurfaceHeader'
import { useAuth } from '../context/AuthContext'
import { feedbackMenuMounted, openReport } from '../components/feedbackDoor'
import { injectSetupControls, setupAnchor, missedSymFrom, loggedMisses, topPickSyms } from './setupFeedback'
import MemberInterestNotice from '../components/memberInterest/MemberInterestNotice'
import { useMemberInterestSurface } from '../lib/memberInterest'
import styles from './MorningWire.module.css'
import NativeShareButton from '../components/NativeShareButton'
// Send to my phone (Lane P, X8), one small button per segment of the brief (components/wire/WireSectionSend.jsx, lazy)
import { SendToPhoneWire } from '../components/SendToPhone'
import jsonFetcher from '../utils/jsonFetcher'
import { formatPercent } from '../lib/presentation/presentationPrimitives'
import { showXPosts } from '../lib/xPosts'

// Master kill-switch shared with MoversSidebar: VITE_TWITTER_UI_ENABLED="0" hides the tape.
const TWITTER_UI_ENABLED = (import.meta.env.VITE_TWITTER_UI_ENABLED ?? '1') !== '0'

const fetcher = url => fetch(url).then(r => r.json())
// The rundown read THROWS on failure (jsonFetcher, 30 s deadline): with the bare fetcher a
// 503 {detail} and a not-yet-published wire ({html: ''}) both left the skeleton up forever.
const rundownFetcher = url => jsonFetcher(url)

// Small stat pill used in the page header strip
function StatPill({ label, value, color }) {
  return (
    <div className={`${styles.statPill} ${styles[`pill_${color}`]}`}>
      <span className={styles.pillLabel}>{label}</span>
      <span className={styles.pillValue}>{value}</span>
    </div>
  )
}

// Verdict badge for earnings rows
function VerdictBadge({ verdict }) {
  if (!verdict) return null
  const isbeat = verdict.toUpperCase() === 'BEAT'
  return (
    <span className={isbeat ? styles.beat : styles.miss}>
      {verdict.toUpperCase()}
    </span>
  )
}

// One earnings row inside "By the Numbers"
function EarningsRow({ row }) {
  const sym = row.sym || row.ticker || row.symbol
  const surprise = row.surprise_pct
  const isPos = typeof surprise === 'number' ? surprise > 0
    : typeof surprise === 'string' ? surprise.startsWith('+') : false

  return (
    <div className={styles.earningsRow}>
      <TickerPopup sym={sym} className={styles.earningsTicker} />
      <VerdictBadge verdict={row.verdict} />
      <span className={`${styles.surprise} ${isPos ? styles.gainText : styles.lossText}`}>
        {surprise != null
          ? (typeof surprise === 'number'
              ? formatPercent(surprise, { decimals: 1, signed: surprise > 0 })
              : surprise)
          : '—'}
      </span>
    </div>
  )
}

// ── Quote of the Day ──────────────────────────────────────────────────────────
// The server's regime-aware pick (GET /api/quote-of-the-day) — the same line the
// Dashboard, the status bar and the Substack letter show; the local rotation in
// constants/quotes.js is only the offline fallback inside useQuoteOfTheDay.

function QuoteOfTheDay() {
  const { quote } = useQuoteOfTheDay()

  return (
    <div className={styles.quoteBanner}>
      <div className={styles.quoteLabel}>
        <UIcon name="sparkle" size={11} style={{ verticalAlign: '-1px', marginRight: 5 }} />Quote of the Day
      </div>
      {/* (QA pass 4 round 2) The quote comes from the server, and until it lands this block was only its label: the
          quote, its author and Save then pushed the index grid and the whole Wire down (a 0.10 to 0.13 layout shift on
          a phone profile, the largest left on this page). Its room is held, empty, at a two-line quote's height.
          (Round 3) And the quote keeps at least that room once it is in: a shorter quote used to give 8 px back, which
          moved the index grid and the Wire under it up (0.06 of the 0.08 to 0.11 measured after round 2). */}
      {!quote && <div className={styles.quoteHold} aria-hidden="true" data-testid="quote-hold" />}
      {quote && (
        <div className={styles.quoteBody}>
          <div className={styles.quoteText}>&#8220;{quote.t}&#8221;</div>
          <div className={styles.quoteAuthor}>— {quote.a}{quote.src && <span className={styles.quoteSrc}> · {quote.src}</span>}</div>
          <SaveQuoteButton quote={quote} />
        </div>
      )}
    </div>
  )
}

// ── On The Tape (live tweet feed) ─────────────────────────────────────────────

function renderTweetText(text) {
  if (!text) return null
  // Style cashtags ($AAPL) in brand gold while keeping plain text intact.
  const parts = text.split(/(\$[A-Z]{1,5}\b)/g)
  return parts.map((p, i) =>
    /^\$[A-Z]{1,5}$/.test(p)
      ? <span key={i} className={styles.tapeCashtag}>{p}</span>
      : <span key={i}>{p}</span>,
  )
}

export function OnTheTape() {
  const { data: tweets, error: tweetsError } = useTweetFeed({ hours: 12, limit: 50 })

  // inside the phone apps there is no tape: no label, no rows, no request (lib/xPosts.js)
  if (!showXPosts()) return null

  return (
    <div className={styles.tapeBlock}>
      <div className={styles.tapeLabel}><UIcon name="wire" size={13} style={{ verticalAlign: '-2px', marginRight: 5 }} />ON THE TAPE</div>
      <div className={styles.tapeBody}>
        {tweets == null && tweetsError
          ? <span className={styles.noData} role="status">The tape couldn&apos;t be read right now. That is not the same as no tweets.</span>
          : tweets == null
          ? <SkeletonTileContent lines={5} />
          : tweets.length === 0
            ? <span className={styles.noData}>No tweets on the tape yet</span>
            : tweets.map((t) => (
                <div key={t.id} className={styles.tweetRow}>
                  <span className={styles.tweetHandle}>@{t.author_handle}</span>
                  <span className={styles.tweetTime}>{timeAgo(t.created_at)}</span>
                  <a
                    className={styles.tweetLink}
                    href={t.url}
                    target="_blank"
                    rel="noreferrer"
                    title="open on X"
                    aria-label="open on X"
                  ><UIcon name="link" size={12} gold={false} /></a>
                  <div
                    className={styles.tweetText}
                    style={t.is_retweet ? { fontSize: '90%', opacity: 0.75 } : undefined}
                  >
                    {t.is_retweet ? 'RT: ' : ''}{renderTweetText(t.text)}
                  </div>
                </div>
              ))
        }
      </div>
    </div>
  )
}

// Live sweep 2026-10-05: the engine can ship a section it never filled as its own
// placeholder, `<p class="rd-loading">Market intelligence loading...</p>`. The rundown is a
// FINISHED static fragment -- nothing on this page ever fills it in -- so the placeholder
// read as a section loading forever. It is said plainly instead.
export const WIRE_SECTION_MISSING = "This section was not produced in this morning's wire."
export function settleLoadingPlaceholders(html) {
  return String(html || '').replace(/<p class=(["'])rd-loading\1[^>]*>[\s\S]*?<\/p>/g,
    `<p class="rd-loading rd-missing" data-testid="wire-section-missing">${WIRE_SECTION_MISSING}</p>`)
}

/** Wave 2 (audit 2026-10-08): the WIRE panel header names the wire's OWN date, so a stale wire
 *  (Monday morning, Friday's wire) never reads as today's. The date is the one the engine stamped,
 *  shown as given (a calendar date is never parsed into a time it never had). Null until a wire
 *  with a date has landed: no header claims an age for nothing. */
export const WIRE_SOURCE = 'UCT Morning Wire'
export function wireProvenance(rundown) {
  const date = typeof rundown?.date === 'string' ? rundown.date.trim() : ''
  if (!date || !rundown?.html) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) return panelAsOf(WIRE_SOURCE, date, { dataClass: 'end_of_day' })
  return { source: WIRE_SOURCE, age: { dataClass: 'end_of_day', asOfDate: date } }
}

// ── Help & Feedback Release 4 (spec F2, ruling R4-3): a member's saved note can ALSO go to support, if they ask ──
// A note on the wire is logged for the wire's own nightly review and nobody answers it. After a save, a member (never
// an admin, never one of the owner's setup controls) is offered "Send to support too": pressing it opens the report
// panel as an idea with the same words in it. Nothing is sent by itself, and the wire's log is written as before.
export const SUPPORT_OFFER_MS = 6000    // how long the saved panel stays while the offer is on it (700 without)
export const SUPPORT_NOTE_MAX = 2000    // how much of the note the panel's first words carry

/** The segment's own title as a member reads it: "THE TAPE" -> "The tape"; the bar under the brief -> "The whole brief". */
function wireSegLabel(root, seg) {
  if (seg === 'overall') return 'The whole brief'
  let raw = ''
  try {
    const label = root?.querySelector(`section.rd-seg[data-seg="${seg}"] > .rd-seg-label`)
    if (label) {
      const copy = label.cloneNode(true)
      copy.querySelectorAll('.rd-fb, button, svg').forEach((n) => n.remove())   // the controls injected into the label
      raw = copy.textContent || ''
    }
  } catch { raw = '' }
  const words = raw.replace(/[^\p{L}\p{N}&'’\- ]+/gu, ' ').replace(/\s+/g, ' ').trim() || String(seg || '').trim()
  // the engine writes its titles in capitals: read as a sentence here
  if (words && words === words.toUpperCase()) return words.charAt(0) + words.slice(1).toLowerCase()
  return words
}

/** What the report panel opens with. */
function wireSupportPrefill(label, note) {
  const said = Array.from(String(note || '').trim()).slice(0, SUPPORT_NOTE_MAX).join('')
  return `Morning Wire, ${label}: ${said}`
}

/** Is the offer shown for this save? Only to a member, with words to send, where the Help host is on the page. */
function wireSupportOffer(seg, note, isAdmin) {
  if (isAdmin || !note) return false
  if (typeof seg !== 'string' || seg.startsWith('setup:') || seg.startsWith('missed:')) return false
  try { return feedbackMenuMounted() } catch { return false }
}

export default function MorningWire() {
  // In a UCT Terminal panel the panel header names WIRE; the masthead title steps aside.
  const inPanel = useInTerminalPanel()
  // ⭐ (phone UX audit #10, 2026-12-29) ON TOUCH THE LETTER COMES FIRST. On a phone the masthead (a live clock, the quote
  // of the day, six index tiles) stacked into a column 650 px tall and the letter's first paragraph began at y = 1,656,
  // two screens down: the page a member opens to READ opened on everything but the letter. On the touch tier
  // (<= 1024 px) the letter's card is first and the masthead follows it. It is MOVED IN THE TREE, not re-ordered in
  // CSS, so a screen reader and the keyboard meet the page in the order it is drawn. Desktop is as it was.
  const letterFirst = useIsTouch()
  const { mutate } = useSWRConfig()
  // Per-SETUP feedback is the owner's training signal (setupFeedback.js): admin only.
  const { user } = useAuth()
  // D-9 (UC-1): which Top picks cards the member already follows. Dark behind
  // MEMBER_INTEREST_WIRE_ENABLED; off = no /api/member/interest request at all.
  const interestOn = useMemberInterestSurface('member_interest_wire_enabled')
  const isAdmin = user?.role === 'admin'
  const { data: rundown, error: rundownError, mutate: retryRundown } = useSWR('/api/rundown', rundownFetcher, { refreshInterval: 300000 })
  usePanelFreshness(rundownError ? null : wireProvenance(rundown))

  // Morning Wire is MANUAL-only: no auto-read on page open. (The hands-free
  // hook is intentionally NOT invoked here — decoupled from proactive_speak so
  // proactive voice still works elsewhere, e.g. the EOD recap.)

  // ⛔ MEMOIZED IDENTITY. React 19 diffs dangerouslySetInnerHTML by OBJECT
  // identity, so an inline {__html} literal re-sets the rundown's entire
  // innerHTML on every re-render — which WIPES the injected feedback controls
  // below without re-running their effect (its deps are the html/date STRINGS,
  // which a 5-min SWR revalidation leaves unchanged).
  const rundownHtml = useMemo(() => ({ __html: settleLoadingPlaceholders(rundown?.html || '') }), [rundown?.html])
  const pickSyms = useMemo(() => (interestOn ? topPickSyms(rundown?.html) : []), [interestOn, rundown?.html])
  // H15: the wire's own Top picks, for the member's PRIVATE in-app indicator strip (WireIndicatorStrip; nothing is posted)
  const wireNames = useMemo(() => topPickSyms(rundown?.html), [rundown?.html])

  // Follow-along: highlight + scroll to the briefing block being read aloud.
  const rundownRef = useRef(null)
  useReadAloudFollow({
    containerRef: rundownRef,
    trackId: `morning-wire-${rundown?.date || 'today'}`,
  })

  // ── Joystick hub, Phase 3 §3.1 — MOUNT ONLY ────────────────────────────────
  // Tap = next segment · double-tap = previous · scrub = segment index · chip = the segment's
  // own `.rd-seg-label` text. Every mechanism lives in `hub/sections/wireSection.js`; this page
  // only hands it the three things it cannot know: the element the rundown was written into,
  // the wire's own date (a new wire is a new list — the cursor MUST reset), and the HTML string
  // that signals the segment DOM has been replaced. Nothing here writes; the hub is a shortcut
  // over a page that works identically without it.
  useHubMode(useWireSection({
    rootRef: rundownRef,
    wireDate: rundown?.date,
    html: rundown?.html,
  }))

  // D19: the brief's segment titles are headings for VoiceOver (components/wire/segmentHeadings.js).
  useEffect(() => { markSegmentHeadings(rundownRef.current) }, [rundownHtml])
  // X7 (2026-12-20): `/morning-wire#top-picks` opens the brief AT that segment (lib/wireLink.js). The rundown is
  // injected HTML that arrives after first paint, so the browser's own hash jump finds nothing: scroll once it is
  // written, once per hash (a member who scrolls on is never pulled back).
  const wireHashDoneRef = useRef('')
  useEffect(() => {
    const hash = typeof window !== 'undefined' ? window.location.hash : ''
    if (!hash || wireHashDoneRef.current === hash || !rundownHtml) return
    const el = findWireSection(rundownRef.current, hash)
    if (!el) return
    wireHashDoneRef.current = hash
    try { el.scrollIntoView({ block: 'start' }) } catch { /* no layout (tests) */ }
  }, [rundownHtml])

  // Per-segment + overall feedback: inject 👍/👎 AND a ✎ note affordance into the
  // rundown DOM (the rundown is dangerouslySetInnerHTML, so controls are injected,
  // not React). One delegated handler posts votes + notes (best-effort). Notes feed
  // the nightly wire-critic so the brief self-refines. Existing votes/notes hydrate
  // from /api/wire-feedback/mine so the UI reflects what you already left.
  useEffect(() => {
    const root = rundownRef.current
    if (!root || !rundown?.html || !rundown?.date) return
    const date = rundown.date
    const hydrated = {}  // seg -> { verdict, note }

    // The rundown is injected HTML, so the controls carry UIcon's glyphs as static
    // markup generated from the same registry (currentColor, themed by .rd-fb CSS).
    const fbIcon = (name) => uiconSvgString(name, { size: 14 })
    const ctrlHtml = (seg) =>
      '<span class="rd-fb">' +
      `<button data-fb-vote="up" data-seg="${seg}" aria-label="thumbs up">${fbIcon('thumbsUp')}</button>` +
      `<button data-fb-vote="down" data-seg="${seg}" aria-label="thumbs down">${fbIcon('thumbsDown')}</button>` +
      `<button class="rd-fb-note" data-fb-note="${seg}" aria-label="add a note" title="Add a note">${fbIcon('edit')}</button>` +
      '</span>'

    // Controls on each segment label.
    root.querySelectorAll('section.rd-seg[data-seg] > .rd-seg-label').forEach((label) => {
      if (label.querySelector('[data-fb-vote]')) return
      const seg = label.closest('section.rd-seg')?.dataset.seg || 'overall'
      label.insertAdjacentHTML('beforeend', ctrlHtml(seg))
    })

    // Overall-brief feedback bar (once, at the end of the monologue).
    const sections = root.querySelector('.rd-sections')
    if (sections && !root.querySelector('.rd-overall-fb')) {
      const bar = document.createElement('div')
      bar.className = 'rd-overall-fb'
      bar.innerHTML = '<span class="rd-overall-fb-label">Feedback on the whole brief</span>' + ctrlHtml('overall')
      sections.appendChild(bar)
    }

    // Board cards: 👍/👎/✎ per setup + "Missed a setup?" (owner only).
    if (isAdmin) injectSetupControls(root, ctrlHtml)

    const segAnchor = (seg) => seg === 'overall'
      ? root.querySelector('.rd-overall-fb')
      : seg.startsWith('setup:')
        ? setupAnchor(root, seg)
        : root.querySelector(`section.rd-seg[data-seg="${seg}"]`)

    const paint = () => {
      root.querySelectorAll('[data-fb-vote]').forEach((b) => {
        b.classList.toggle('rd-fb-on', hydrated[b.dataset.seg]?.verdict === b.dataset.fbVote)
      })
      root.querySelectorAll('[data-fb-note]').forEach((b) => {
        b.classList.toggle('rd-fb-note-has', !!(hydrated[b.dataset.fbNote]?.note))
      })
      const missedStatus = root.querySelector('.rd-missed-status')
      const logged = loggedMisses(hydrated)
      if (missedStatus && logged.length && !missedStatus.dataset.busy) {
        missedStatus.textContent = `Logged today: ${logged.join(', ')}`
      }
    }

    const togglePanel = (seg) => {
      const existing = root.querySelector(`.rd-note-panel[data-seg="${seg}"]`)
      root.querySelectorAll('.rd-note-panel').forEach((p) => p.remove())
      if (existing) return  // was open → just close
      const anchor = segAnchor(seg)
      if (!anchor) return
      const panel = document.createElement('div')
      panel.className = 'rd-note-panel'
      panel.dataset.seg = seg
      const placeholder = seg.startsWith('setup:')
        ? 'What makes this a good or bad setup? Entry, base, extension, group.'
        : 'What should change here? Your note refines future briefs.'
      panel.innerHTML =
        `<textarea class="rd-note-input" rows="3" placeholder="${placeholder}"></textarea>` +
        '<div class="rd-note-actions"><span class="rd-note-status"></span>' +
        `<button class="rd-note-save" data-fb-note-save="${seg}">Save note</button></div>`
      anchor.insertAdjacentElement('afterend', panel)
      const ta = panel.querySelector('.rd-note-input')
      ta.value = hydrated[seg]?.note || ''
      ta.focus()
    }

    const post = (payload) => fetch('/api/wire-feedback', {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ market_date: date, ...payload }),
    })

    // one removal timer per note panel: saving again restarts it
    const closing = new WeakMap()
    const closeLater = (panel, ms) => {
      if (!panel) return
      clearTimeout(closing.get(panel))
      closing.set(panel, setTimeout(() => panel.remove(), ms))
    }

    const onClick = async (e) => {
      // Release 4 F2: the offer on a saved note. Opens the report panel with the saved words; sends nothing itself.
      const supportBtn = e.target.closest('[data-fb-note-support]')
      if (supportBtn) {
        const seg = supportBtn.dataset.fbNoteSupport
        const panel = supportBtn.closest('.rd-note-panel')
        const note = hydrated[seg]?.note || ''
        const label = wireSegLabel(root, seg)
        clearTimeout(closing.get(panel))
        panel?.remove()
        let toggle = null
        root.querySelectorAll('[data-fb-note]').forEach((b) => { if (!toggle && b.dataset.fbNote === seg) toggle = b })
        try { openReport({ kind: 'idea', prefill: wireSupportPrefill(label, note), returnTo: toggle }) } catch { /* the door is extra */ }
        return
      }
      const missedBtn = e.target.closest('[data-fb-missed]')
      if (missedBtn) {
        const box = missedBtn.closest('.rd-missed-fb')
        const status = box?.querySelector('.rd-missed-status')
        const sym = missedSymFrom(box?.querySelector('.rd-missed-sym')?.value)
        const note = (box?.querySelector('.rd-missed-note')?.value || '').trim()
        if (!sym) { if (status) status.textContent = 'Enter a ticker'; return }
        if (status) { status.dataset.busy = '1'; status.textContent = 'Saving…' }
        try {
          const r = await post({ segment_key: `missed:${sym}`, note })
          if (!r.ok) throw new Error(String(r.status))
          hydrated[`missed:${sym}`] = { ...(hydrated[`missed:${sym}`] || {}), note }
          box.querySelector('.rd-missed-sym').value = ''
          box.querySelector('.rd-missed-note').value = ''
          if (status) delete status.dataset.busy
          paint()
        } catch {
          if (status) { delete status.dataset.busy; status.textContent = 'Save failed, try again' }
        }
        return
      }
      const saveBtn = e.target.closest('[data-fb-note-save]')
      if (saveBtn) {
        const seg = saveBtn.dataset.fbNoteSave
        const panel = saveBtn.closest('.rd-note-panel')
        const ta = panel?.querySelector('.rd-note-input')
        const status = panel?.querySelector('.rd-note-status')
        const note = (ta?.value || '').trim()
        if (status) status.textContent = 'Saving…'
        try {
          // A rejected save (non-2xx) used to fall through to "Saved" and close the panel, so the
          // owner's note was lost without a word (completeness audit 2026-10-07).
          const r = await post({ segment_key: seg, note })
          if (!r.ok) throw new Error(String(r.status))
          hydrated[seg] = { ...(hydrated[seg] || {}), note }
          if (status) status.textContent = 'Saved'
          paint()
          const offer = wireSupportOffer(seg, note, isAdmin)
          const shown = panel?.querySelector('.rd-note-support')
          if (offer && status && !shown) {
            const more = document.createElement('button')
            more.type = 'button'
            more.className = 'rd-note-support'
            more.dataset.fbNoteSupport = seg
            more.textContent = 'Send to support too'
            status.insertAdjacentElement('afterend', more)
          } else if (!offer && shown) shown.remove()
          closeLater(panel, offer ? SUPPORT_OFFER_MS : 700)
        } catch { if (status) status.textContent = 'Save failed — try again' }
        return
      }
      const noteBtn = e.target.closest('[data-fb-note]')
      if (noteBtn) { togglePanel(noteBtn.dataset.fbNote); return }
      const vote = e.target.closest('[data-fb-vote]')
      if (vote) {
        const seg = vote.dataset.seg || vote.closest('section.rd-seg')?.dataset.seg || 'overall'
        hydrated[seg] = { ...(hydrated[seg] || {}), verdict: vote.dataset.fbVote }
        paint()
        try { await post({ segment_key: seg, verdict: vote.dataset.fbVote }) } catch { /* best-effort */ }
      }
    }
    root.addEventListener('click', onClick)

    let cancelled = false
    fetch(`/api/wire-feedback/mine?date=${encodeURIComponent(date)}`, { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!cancelled && d?.feedback) { Object.assign(hydrated, d.feedback); paint() } })
      .catch(() => {})

    return () => { cancelled = true; root.removeEventListener('click', onClick) }
  }, [rundown?.html, rundown?.date, isAdmin])

  const handleRefresh = useCallback(() => Promise.all([
    mutate('/api/rundown'),
    mutate('/api/tweets/feed?hours=12&limit=50'),
  ]), [mutate])

  // Masthead band: one carded strip (clock · dateline + quote · indexes), so it reads as a single deliberate header
  // instead of three stranded corner cards. Above the letter on desktop, after it on touch (`letterFirst`).
  const masthead = (
    <div className={styles.masthead} data-wire-masthead="">
      <div className={styles.mastClock}>
        <MarketClock />
      </div>
      <div className={styles.mastCenter}>
        <div className={styles.pageHeader}>
          {!inPanel && (
            <div className={styles.titleRow}>
              <span className={styles.wireName}>The Morning Wire</span>
            </div>
          )}
          {rundown?.date && <span className={styles.wireDate}>{rundown.date}</span>}
        </div>
        <QuoteOfTheDay />
      </div>
      <div className={styles.mastIndexes}>
        <div className={styles.railLabel}>Indexes</div>
        <MorningWireIndexes grid />
      </div>
    </div>
  )

  return (
    <PullToRefresh onRefresh={handleRefresh}>
    <div className={styles.pageWrap}>
    <SurfaceHeader icon="wire" title="Morning Wire" />
    <div className={styles.page}>

      {!letterFirst && masthead}

      {/* ── Main reading column: the rundown + disclaimer ────────── */}
      <div className={styles.mainStack}>

      {/* ── The Rundown (Read aloud sits by the "UPDATED …" line) ── */}
      <TileCard>
        {/* data-loading: on touch the card holds a full screen while the letter is on its way (MorningWire.module.css),
            so the masthead under it is not drawn in view and then pushed out of it when the letter lands */}
        <div className={styles.rundownArea} data-loading={!rundown && !rundownError ? '' : undefined}>
          <div className={styles.rundownReadAloud}>
            <ReadAloudButton
              trackId={`morning-wire-${rundown?.date || 'today'}`}
              label="Morning Wire"
              textProvider={async () => {
                // Prefer the server's canonical briefing text so it matches the
                // pre-warmed audio exactly (instant cache hit). Fall back to
                // client-side extraction if the endpoint is unavailable.
                try {
                  const r = await fetch('/api/rundown/speech-text', { credentials: 'include' })
                  if (r.ok) {
                    const d = await r.json()
                    if (d && d.text) return d.text
                  }
                } catch { /* fall through */ }
                return rundownToSpeechText(rundown?.html)
              }}
              size="sm"
            >
              Read aloud
            </ReadAloudButton>
            {/* the iOS app only (renders nothing in a browser or the desktop app) */}
            <NativeShareButton title="The Morning Wire" text={rundown?.date ? `The Morning Wire, ${rundown.date}` : 'The Morning Wire'}
              path="/morning-wire" className={styles.wireShare} testId="morning-wire-share" />
            {/* Send to my phone (Lane P, X8): the counterpart of the phone's Share above, per SEGMENT of the brief.
                Renders nothing itself; it adds a small button to each segment title once a phone is connected. */}
            <SendToPhoneWire rootRef={rundownRef} html={rundown?.html} />
          </div>
          {rundown?.html && pickSyms.length > 0 && (
            <MemberInterestNotice enabled={interestOn} syms={pickSyms}
              where="in today's Top picks" testId="member-interest-wire" />
          )}
          {rundown?.html
            ? (
              <div
                ref={rundownRef}
                className={styles.rundownWrap}
                dangerouslySetInnerHTML={rundownHtml}
              />
            )
            : rundownError && !rundown
              ? (
                <p className={styles.noData} data-testid="rundown-error">
                  The Morning Wire could not be read right now. That is a gap in what we could
                  read, not a statement about the market.{' '}
                  <button type="button" onClick={() => retryRundown()}>Retry</button>
                </p>
              )
              : rundown
                ? (
                  <p className={styles.noData} data-testid="rundown-not-out">
                    Today&rsquo;s Morning Wire is not out yet. It publishes each trading morning
                    around 7:35 AM ET, and this page checks for it every five minutes.
                  </p>
                )
                : <SkeletonTileContent lines={12} />
          }
          {rundown?.html && wireNames.length > 0 && <WireIndicatorStrip syms={wireNames} />}
        </div>
      </TileCard>

      {/* on touch: the clock, the quote and the index tiles, after the letter they used to stand in front of */}
      {letterFirst && masthead}

      {/* ── Past issues (TERM-089): paid-only replay of an archived
           morning, through the same .rundownWrap renderer as above. ── */}
      <WireArchive />

      {/* ── Legal disclaimer ─────────────────────────────────────── */}
      <p className={styles.disclaimer}>
        For educational and informational purposes only — not investment advice or a
        recommendation to buy or sell any security. Levels, picks, and commentary reflect the
        firm&apos;s method, not personalized advice. Trading involves substantial risk of loss;
        you are solely responsible for your own decisions.
      </p>

      </div>{/* /mainStack */}

      {/* ── Right rail: pre-market movers + live tape, stacked. Single
           sidebar beside the wide rundown (article + sidebar), so nothing
           is stranded in a tall skinny column. ─────────────────────────── */}
      <aside className={styles.rail}>
        <CatalystTable compact datePicker title="PRE MARKET MOVERS" />
        {TWITTER_UI_ENABLED && <OnTheTape />}
      </aside>

    </div>
    </div>
    </PullToRefresh>
  )
}
