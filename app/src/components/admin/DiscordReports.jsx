/**
 * The owner's "From Discord" card in the Support inbox (Release 6 spec B5): what members sent with /report in Discord.
 *
 * These are not conversations: nobody is emailed and nobody is answered from here. Each row shows the report as it
 * was typed, who sent it (the name they had at the time) and where, and the owner marks it "No reply needed" or
 * "Handled", or puts a marked one back. A marked row says when it was marked and the day it is deleted (the server's
 * date, ruling R6-2). "Report this myself" opens the app's own report panel with the report's number in the box and
 * nothing else (ruling R6-3: the Discord person's words are never copied): he writes it in his own words, and nothing
 * is sent until he presses Send in that panel.
 *
 * It mounts with no props and reads its own list (GET /api/auth/admin/discord-reports), so the inbox only places it.
 * Buttons are aria-disabled (never natively disabled) while a call is out, so focus stays where it is; after a mark
 * the row leaves the tab, so focus moves to the card, which stays. Every result is said in one status line.
 * When the address ends in #from-discord (the morning digest's link) the card scrolls itself into view.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import useSWR, { useSWRConfig } from 'swr'
import { openReport } from '../feedbackDoor'
import {
  CALL_FAILED, EMPTY, INTRO, LOAD_FAILED, MARK_HANDLED, MARK_NO_REPLY, OPEN_CHANNEL, OPEN_PERSON, PUT_BACK, REPORT_HINT,
  REPORT_MYSELF, RETRY, SAID, SHOW_ALL, SHOW_LESS, STATUS_LABEL, TABS, TABS_NAME, cleanReports, discordLinks, foldsByLines,
  fromLine, keepLine, kindOf, prefillFor, rowHead, statusOf, titleLine,
} from './discordReportsCopy'
import s from './DiscordReports.module.css'
import { failureDetail } from '../../lib/responseBody'

export const DISCORD_REPORTS_URL = '/api/auth/admin/discord-reports'
export const CARD_ID = 'from-discord'
const listUrl = (tab) => `${DISCORD_REPORTS_URL}?status=${tab}&limit=100`
// The refusals that carry a sentence for the owner (spec D3): "Report not found", "Unknown mark".
const SAYS_WHY = [400, 404]

async function read(url) {
  const r = await fetch(url, { credentials: 'same-origin' })
  if (!r.ok) throw new Error(String(r.status))
  return r.json()
}

/** One mark. A refusal that carries a sentence throws it as `sentence`; anything else that is not a 2xx just throws. */
async function mark(id, as) {
  const r = await fetch(`${DISCORD_REPORTS_URL}/${encodeURIComponent(id)}/mark`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ as }),
  })
  if (r.ok) return r.json().catch(() => ({}))
  const refused = new Error(String(r.status))
  if (SAYS_WHY.includes(r.status)) {
    const said = await failureDetail(r)
    if (said && said.trim()) refused.sentence = said.trim()
  }
  throw refused
}

/** A report's words, as typed (line breaks kept). Past six lines they fold, with "Show all". */
function Words({ words }) {
  const [open, setOpen] = useState(false)
  // Whether the fold hides anything. By the text's own line breaks at first; once the browser has laid it out, by
  // what it measured (a long line that wraps counts, a short report on a wide card does not).
  const [measured, setMeasured] = useState(null)
  const ref = useRef(null)
  const id = useId()
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || open) return undefined
    const measure = () => { if (el.clientHeight > 0) setMeasured(el.scrollHeight > el.clientHeight + 1) }
    measure()
    if (typeof ResizeObserver !== 'function') return undefined
    const seen = new ResizeObserver(measure)
    seen.observe(el)
    return () => seen.disconnect()
  }, [open, words])
  const folds = measured ?? foldsByLines(words)
  return (
    <div className={s.wordsBox}>
      <p id={id} ref={ref} className={`${s.words} ${open ? '' : s.wordsFolded}`} data-discord-words="">{words}</p>
      {folds && (
        <button type="button" className={s.linkBtn} aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)}>
          {open ? SHOW_LESS : SHOW_ALL}
        </button>
      )}
    </div>
  )
}

function Row({ report, busy, onMark, now }) {
  const status = statusOf(report)
  const { person, channel } = discordLinks(report)
  const keep = keepLine(report, now)
  const hintId = useId()
  const off = busy ? 'true' : undefined
  const reportMyself = (e) => {
    // Opens the app's own report panel over this page. Nothing is sent, and the row is not marked: both stay his tap.
    openReport({ kind: kindOf(report), prefill: prefillFor(report), returnTo: e.currentTarget })
  }
  return (
    <li className={s.item} data-discord-report={report.id} data-status={status}>
      <div className={s.top}>
        <span className={s.head}>{rowHead(report, now)}</span>
        <span className={s.pill} data-discord-status="">{STATUS_LABEL[status]}</span>
      </div>
      <Words words={report.words} />
      <p className={s.from}>
        <span className={s.name}>{fromLine(report)}</span>
        {person && <a className={s.link} href={person} target="_blank" rel="noopener noreferrer">{OPEN_PERSON}</a>}
        {channel && <a className={s.link} href={channel} target="_blank" rel="noopener noreferrer">{OPEN_CHANNEL}</a>}
      </p>
      {keep && <p className={s.keep} data-discord-keep="">{keep}</p>}
      <div className={s.buttons}>
        {status === 'new' ? (
          <>
            <button type="button" className={s.btn} aria-disabled={off} onClick={() => onMark(report, 'no_reply')}>{MARK_NO_REPLY}</button>
            <button type="button" className={s.btn} aria-disabled={off} onClick={() => onMark(report, 'handled')}>{MARK_HANDLED}</button>
          </>
        ) : (
          <button type="button" className={s.btn} aria-disabled={off} onClick={() => onMark(report, 'new')}>{PUT_BACK}</button>
        )}
        <button type="button" className={s.quiet} aria-describedby={hintId} onClick={reportMyself}>{REPORT_MYSELF}</button>
      </div>
      <p id={hintId} className={s.hint}>{REPORT_HINT}</p>
    </li>
  )
}

export default function DiscordReports() {
  const [tab, setTab] = useState('new')
  const [busy, setBusy] = useState(false)               // a mark is out
  const [said, setSaid] = useState({ text: '', bad: false })
  const [newCount, setNewCount] = useState(null)        // how many are new, from the last answer either tab gave
  const busyRef = useRef(false)
  const cardRef = useRef(null)
  const aliveRef = useRef(true)
  useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false } }, [])
  const id = useId()
  const titleId = `${id}-title`
  const panelId = `${id}-panel`
  const tabId = (key) => `${id}-tab-${key}`

  const { mutate: mutateAny } = useSWRConfig()
  // "2 hours ago" is counted from when the list was last read: the clock is read at mount and as each list arrives.
  const [now, setNow] = useState(() => Date.now())
  const { data, error, isValidating, mutate } = useSWR(listUrl(tab), read, {
    refreshInterval: 0, revalidateOnReconnect: false, shouldRetryOnError: false,
    onSuccess: () => setNow(Date.now()),
  })
  const loaded = data !== undefined
  const failed = !loaded && Boolean(error) && !isValidating
  const reports = loaded ? cleanReports(data) : []
  const answered = Number.isInteger(data?.new) && data.new >= 0 ? data.new : null
  // the count in the title is the last one either tab's answer gave (kept while the other tab is on its way)
  if (answered !== null && answered !== newCount) setNewCount(answered)

  // The digest's link ends in #from-discord. The card is not in the page when the address is first read, so the
  // browser cannot jump to it: it scrolls itself in, when it mounts and again when its rows are first on screen.
  const scrollIfAsked = useCallback(() => {
    if (typeof window === 'undefined' || window.location.hash !== `#${CARD_ID}`) return
    cardRef.current?.scrollIntoView?.({ block: 'start' })
  }, [])
  useEffect(() => {
    scrollIfAsked()
    window.addEventListener('hashchange', scrollIfAsked)
    return () => window.removeEventListener('hashchange', scrollIfAsked)
  }, [scrollIfAsked])
  const firstRows = useRef(false)
  useEffect(() => {
    if (!loaded || firstRows.current) return
    firstRows.current = true
    scrollIfAsked()
  }, [loaded, scrollIfAsked])

  async function onMark(report, as) {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setSaid({ text: '', bad: false })
    let worked = false
    try { await mark(report.id, as); worked = true } catch (refused) {
      if (aliveRef.current) setSaid({ text: refused?.sentence || CALL_FAILED, bad: true })
    }
    if (worked && aliveRef.current) {
      setSaid({ text: SAID[as] || '', bad: false })
      // The row is about to leave this tab, and its buttons with it: focus stays on the card, which does not.
      cardRef.current?.focus({ preventScroll: true })
      // The row moved to the other tab: what was read of that tab is out of date, so it is read again when opened.
      for (const t of TABS) if (t.key !== tab) mutateAny(listUrl(t.key), undefined, { revalidate: false })
      try { await mutate() } catch { /* a reload that failed shows as the list's own failure */ }
    }
    busyRef.current = false
    if (aliveRef.current) setBusy(false)
  }

  const choose = (key) => { if (key !== tab) { setSaid({ text: '', bad: false }); setTab(key) } }
  // Left and Right move between the two tabs, as a tab list does.
  const onTabKey = (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    const next = TABS[(TABS.findIndex((t) => t.key === tab) + 1) % TABS.length].key
    choose(next)
    cardRef.current?.querySelector(`[data-discord-tab="${next}"]`)?.focus()
  }

  return (
    <section id={CARD_ID} ref={cardRef} tabIndex={-1} className={s.card} aria-labelledby={titleId} data-discord-reports={tab}>
      <div className={s.cardHead}>
        <h2 id={titleId} className={s.cardTitle}>{titleLine(newCount)}</h2>
        <div className={s.filters} role="tablist" aria-label={TABS_NAME}>
          {TABS.map((t) => (
            <button key={t.key} id={tabId(t.key)} type="button" role="tab" aria-selected={tab === t.key} aria-controls={panelId}
              tabIndex={tab === t.key ? 0 : -1} className={`${s.filter} ${tab === t.key ? s.filterOn : ''}`}
              data-discord-tab={t.key} onClick={() => choose(t.key)} onKeyDown={onTabKey}>{t.label}</button>
          ))}
        </div>
      </div>
      <p className={s.lede}>{INTRO}</p>
      <div id={panelId} role="tabpanel" aria-labelledby={tabId(tab)} aria-busy={!loaded && !failed ? 'true' : undefined}>
        {failed ? (
          <div className={s.failed} role="alert">
            <span>{LOAD_FAILED}</span>
            <button type="button" className={s.btn} onClick={() => mutate()}>{RETRY}</button>
          </div>
        ) : !loaded ? (
          <div className={s.wait} aria-hidden="true" data-discord-wait=""><span className={s.bar} /><span className={s.bar} /><span className={s.bar} /></div>
        ) : reports.length === 0 ? (
          <p className={s.empty}>{EMPTY[tab]}</p>
        ) : (
          <ul className={s.list}>
            {reports.map((r) => <Row key={r.id} report={r} busy={busy} onMark={onMark} now={now} />)}
          </ul>
        )}
      </div>
      {/* Always in the page, so a screen reader hears each result as it lands. */}
      <p role="status" className={`${s.said} ${said.bad ? s.saidBad : ''}`}>{said.text}</p>
    </section>
  )
}
