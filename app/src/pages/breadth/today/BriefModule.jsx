/**
 * Today's brief (owner 2026-12-02: "a brief that basically explains the breadth for the day … also versus the
 * indexes"; then "more paragraph format, more info"). The server writes it (`/api/breadth-monitor/brief`):
 *
 *   [Verdict pill]                      the day's call, colored by its tone
 *   a short paragraph                   Claude, from the ranked facts, every number checked (the template if not)
 *   Watch: one line                     only from a signal's own conditions
 *   chips  only the day's notable numbers           live; the server picks them (pick_chips)
 *   10:00 · 11:30 · 1:00 ●  · Updated 1:00 PM       the day's versions; a chip opens that version
 *
 * Re-read every minute while the session is live; once after the close.
 */
import { useState } from 'react'
import useSWR from 'swr'
import useMobileSWR from '../../../hooks/useMobileSWR'
import jsonFetcher from '../../../utils/jsonFetcher'
import { fmtDay } from '../signature/sigFormat'
import { PopList } from './MetricMenu'
import CardCapture from './CardCapture'
import { useBriefPrefs } from './briefPrefs'
import styles from './RailModules.module.css'
import cardStyles from './TodayCards.module.css'

export const BRIEF_KEY = '/api/breadth-monitor/brief'

/** `?briefDate=YYYY-MM-DD` on the page: that session's brief instead of today's (any past day, read as of that day). */
function briefDateParam() {
  try {
    const d = new URLSearchParams(window.location.search).get('briefDate')
    return /^\d{4}-\d{2}-\d{2}$/.test(d || '') ? d : null
  } catch { return null }
}

const MenuDots = () => (
  <svg viewBox="0 0 16 4" width="14" height="4" aria-hidden="true">
    <circle cx="2" cy="2" r="1.5" fill="currentColor" /><circle cx="8" cy="2" r="1.5" fill="currentColor" /><circle cx="14" cy="2" r="1.5" fill="currentColor" />
  </svg>
)

/** (owner 2026-12-03) the brief's ⋯: how many numbers, the Watch line, the earlier versions, text size, capture. */
function BriefMenu({ prefs, setPrefs, onCapture }) {
  const sections = [
    { label: 'Numbers', options: [
      { value: 'chips:4', label: 'Up to 4' },
      { value: 'chips:2', label: 'Up to 2' },
      { value: 'chips:0', label: 'Hide' },
    ] },
    { label: 'Show', options: [
      { value: 'watch', label: 'Watch line', note: 'What to look for next, on notable days' },
      { value: 'history', label: 'Earlier versions', note: 'Today’s 10:00 · 11:30 · … briefs' },
    ] },
    { label: 'Text', options: [
      { value: 'size:regular', label: 'Regular' },
      { value: 'size:compact', label: 'Compact' },
    ] },
    { options: [{ value: 'capture', label: 'Capture image' }] },
  ]
  const isOn = v => v === `chips:${prefs.chips}` || v === `size:${prefs.size}`
    || (v === 'watch' && prefs.watch) || (v === 'history' && prefs.history)
  const pick = v => {
    if (v === 'capture') onCapture()
    else if (v.startsWith('chips:')) setPrefs({ chips: Number(v.slice(6)) })
    else if (v.startsWith('size:')) setPrefs({ size: v.slice(5) })
    else if (v === 'watch' || v === 'history') setPrefs({ [v]: !prefs[v] })
  }
  return (
    <PopList sections={sections} onChange={pick} ariaLabel="Breadth summary settings" width={250} isOn={isOn}
             buttonClass={cardStyles.railMenuBtn} buttonLabel="Breadth summary settings" button={<MenuDots />} />
  )
}

export default function BriefModule({ data, head, open }) {
  const [pastDate] = useState(briefDateParam)
  const key = pastDate ? `${BRIEF_KEY}?date=${pastDate}` : BRIEF_KEY
  const live = !!data?.live && !pastDate
  const [cp, setCp] = useState(null)                  // an earlier version picked from the history chips
  // a backend that is restarting or busy must not strand the brief: retry every 5 s, six times, before saying so
  // the sanctioned poller (hooks/pollingSites.rail.test.js): half the ticks on a touch device
  const { data: now, error, isValidating } = useMobileSWR(key, jsonFetcher, {
    refreshInterval: live ? 60_000 : 0, revalidateOnFocus: false,
    // (2026-12-03) a 404 is the summary switched off (BREADTH_BRIEF_ENABLED): not an outage, no retries
    shouldRetryOnError: err => err?.status !== 404, errorRetryInterval: 5_000, errorRetryCount: 6,
  })
  const switchedOff = error?.status === 404
  const failed = !!error && !now && !isValidating
  const { data: past } = useSWR(cp && !pastDate ? `${BRIEF_KEY}?cp=${encodeURIComponent(cp)}` : null, jsonFetcher, {
    revalidateOnFocus: false, shouldRetryOnError: false,
  })
  const brief = cp && past ? past : now
  const viewingPast = !!(cp && past && cp !== now?.checkpoint?.cp)
  const meta = pastDate ? fmtDay(pastDate) : now ? (now.live ? (now.as_of ? `Updated ${now.as_of}` : 'Live') : 'At the close') : null
  const [prefs, setPrefs] = useBriefPrefs()
  const [shot, setShot] = useState(false)
  const day = pastDate || now?.date
  // (owner 2026-12-03) the capture is the floating card with the UCT compass and brand line, like Today's moves
  const footer = ['UCT Intelligence', 'Breadth', 'Breadth summary', day ? fmtDay(day) : null,
    now?.live && !pastDate ? (now.as_of ? `Live ${now.as_of} ET` : 'Live') : 'At the close'].filter(Boolean).join(' · ')
  const actions = (
    <span className={styles.briefActions} data-snapshot-skip="">
      <CardCapture label="Breadth summary" fit open={shot} onOpenChange={setShot} footer={footer}
                   filename={`uct-breadth-summary-${day ?? 'today'}.png`} />
      <span className={cardStyles.railMenuWrap}><BriefMenu prefs={prefs} setPrefs={setPrefs} onCapture={() => setShot(true)} /></span>
    </span>
  )
  const chips = prefs.chips ? (now?.chips || []).slice(0, prefs.chips) : []

  // switched off for this member (or entirely): the section is not there at all
  if (switchedOff && !now) return null
  return (
    <div data-testid="brief" data-source={brief?.source} data-size={prefs.size}>
      {head(meta, actions)}
      {open && (
        failed ? <div className={styles.quiet}>The brief isn’t available right now.</div>
          : !brief ? <div className={styles.quiet} aria-busy="true">Reading today’s breadth…</div>
            : (
              <div className={styles.body}>
                {viewingPast && (
                  <button type="button" className={styles.backNow} onClick={() => setCp(null)}>
                    Back to {now?.checkpoint?.label ?? 'now'}
                  </button>
                )}
                <p className={styles.story} data-testid="brief-story">{brief.story}</p>
                {/* (owner 2026-12-04, option B) the paragraph opens the card; the call and its numbers sit under it, Watch last */}
                <div className={styles.briefTop}>
                  <span className={styles.verdict} data-tone={brief.tone} data-testid="brief-verdict">{brief.verdict}</span>
                  {chips.length > 0 && (
                    <ul className={styles.chips} aria-label="Today's numbers">
                      {chips.map(c => (
                        <li key={c.id} className={styles.numChip} data-testid={`brief-chip-${c.id}`}>
                          <span className={styles.numLabel}>{c.label}</span>
                          <b data-tone={c.tone}>{c.value}</b>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                {prefs.watch && brief.watch && (
                  <p className={styles.watch} data-testid="brief-watch"><b>Watch</b>{brief.watch}</p>
                )}
                {prefs.history && now?.history?.length > 1 && (
                  <div className={styles.history} role="group" aria-label="Earlier briefs today">
                    {now.history.map(h => {
                      const on = (cp ?? now.checkpoint?.cp) === h.cp
                      return (
                        <button key={h.cp} type="button" className={styles.histChip} aria-pressed={on}
                                onClick={() => setCp(h.cp === now.checkpoint?.cp ? null : h.cp)}>
                          {h.label}
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            )
      )}
    </div>
  )
}
