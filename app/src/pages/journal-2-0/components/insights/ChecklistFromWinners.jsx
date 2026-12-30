/**
 * Insights, "Checklist from my winners" (P2 Tier 3, Task 6): the feelings a member tagged on their best winning trades far
 * more than on the rest (GET /api/j2/insights/checklist-suggestions, checklist_suggestions.py), each with the trades it
 * comes from and a way to make it a line of the pre-entry checklist. NOTHING IS WRITTEN UNTIL THE MEMBER CHOOSES IT.
 *
 * ACCEPTING IS TWO WRITES, BOTH THROUGH DOORS THAT ALREADY EXIST (ruling R-T3-V4):
 *   1. `useJournalRules(accountId).create`, carrying the server's `sourceId` for the suggestion;
 *   2. `rulesApi.editRule`, to mark the rule before entry, because the create door cannot.
 * If the second fails the panel says MARK_FAILED_TEXT and its Try again repeats ONLY the mark; it never deletes the rule.
 * A mark the server will never take (`gone`: a dismissed rule, or the rule door's own switch off) ends the retry with
 * editRule's own sentence.
 *
 * NEVER A SECOND RULE (fix round 1, M3). A rule made from a suggestion but not yet marked comes back as `pendingMark`: it
 * offers only "Mark it for before entry". A write in flight blocks a second press, and after a success the suggestions are
 * read again, so a remount cannot serve the accepted one from cache.
 *
 * The line of a suggestion always gives BOTH counts, the best trades with the feeling and the other trades with it (final
 * fix I3); with too few other trades the server compares nothing and the panel says so.
 *
 * ⛔ LAZY ONLY. InsightsHub mounts this through `lazyLeaf`, and only while `tier3Enabled()`, keyed by the account.
 * ⛔ Every message lives in the PANEL, never in a suggestion: an accepted one leaves the list and would take it along.
 */
import { useCallback, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import useSWR from 'swr'
import { dateWord } from '../../../../lib/journal-2-0'
import Waiting from '../../board/Waiting'
import useJournalRules from '../../hooks/useJournalRules'
import { editRule } from '../../lib/blocks/rulesApi'
import { wordStat } from '../../lib/sampleSize'
import tagWords from '../../lib/tagWords'
import LoadFailed, { SaveFailed } from '../LoadFailed'
import Toast from '../Toast'
import { rText, sentence } from '../analytics/partWords'
import { Nothing, Part } from '../analytics/parts'
import p from '../analytics/parts.module.css'
import RuleWindow from './RuleWindow'
import {
  ADDED_TEXT, CREATE_FAILED_TEXT, MARK_FAILED_TEXT, MARK_GONE_PREFIX, NO_ACCOUNT_TEXT, NO_REST_TEXT, NONE_TEXT, PENDING_MARK_TEXT, TITLE, TOO_FEW_REST_TEXT, TOO_FEW_TEXT,
  shareLine,
} from './winnersWords'
import s from './ChecklistFromWinners.module.css'

const URL = '/api/j2/insights/checklist-suggestions'
const fetcher = (url) => fetch(url, { credentials: 'include' }).then((r) => {
  if (!r.ok) throw new Error(`${r.status}`)
  return r.json()
})
const tradeHref = (id) => `/journal-2-0/trade/${encodeURIComponent(id)}`

export default function ChecklistFromWinners({ accountId }) {
  const scope = accountId || 'all'
  const { data, error, isLoading, mutate: rereadSuggestions } = useSWR(accountId ? `${URL}?account_id=${encodeURIComponent(accountId)}` : URL, fetcher, { revalidateOnFocus: false, shouldRetryOnError: false })
  const { create, mutate: rereadRules } = useJournalRules(accountId || null)
  const inFlight = useRef(false)
  const [asking, setAsking] = useState(null)       // the suggestion whose rule is being worded
  const [marking, setMarking] = useState(false)
  // `${scope}|${tag}` for every tag whose rule exists (added, or added and waiting on the mark).
  const [done, setDone] = useState(() => new Set())
  const [pending, setPending] = useState([])       // [{scope, tag, ruleId, retrying, finalText}]
  const [said, setSaid] = useState(null)

  const markDone = useCallback((tag) => setDone((was) => new Set(was).add(`${scope}|${tag}`)), [scope])

  /** The before-entry mark, shared by accept, mark and Try again. Never a create. */
  const mark = useCallback(async (tag, ruleId) => {
    const marked = await editRule(ruleId, { beforeEntry: true })
    if (marked.ok) {
      setPending((was) => was.filter((x) => x.ruleId !== ruleId))
      rereadRules()
      rereadSuggestions()
      setSaid(ADDED_TEXT)
      return
    }
    if (marked.gone) rereadRules()
    const entry = { scope, tag, ruleId, retrying: false, finalText: marked.gone ? `${MARK_GONE_PREFIX} ${marked.error}` : null }
    setPending((was) => (was.some((x) => x.ruleId === ruleId) ? was.map((x) => (x.ruleId === ruleId ? entry : x)) : [...was, entry]))
  }, [scope, rereadRules, rereadSuggestions])

  const accept = async (suggestion, label) => {
    const rule = await create({ label, evidence: shareLine(suggestion, data.bestCount || 0, data.restCount || 0), sourceType: 'psychology', sourceId: suggestion.sourceId })
    if (!rule) return false
    // The rule exists from here on: the suggestion leaves the list whatever the mark does.
    markDone(suggestion.tag)
    setAsking(null)
    await mark(suggestion.tag, rule.id)
    return true
  }

  /** A rule made earlier and never marked (the server's `pendingMark`): the mark only. */
  const markExisting = async (suggestion) => {
    if (inFlight.current) return
    inFlight.current = true
    setMarking(true)
    try {
      markDone(suggestion.tag)
      await mark(suggestion.tag, suggestion.pendingMark)
    } finally {
      inFlight.current = false
      setMarking(false)
    }
  }
  const retryMark = async (entry) => {
    setPending((was) => was.map((x) => (x.ruleId === entry.ruleId ? { ...x, retrying: true } : x)))
    await mark(entry.tag, entry.ruleId)
  }

  const bestCount = data?.bestCount || 0
  const restCount = data?.restCount || 0
  // R-T3-FIN-5: a THIN rest (sample_size's 10 to 24) is worded beside each comparison; a normal one is shown plainly.
  const restWord = data?.restSample === 'thin' ? wordStat({ band: 'thin', n: restCount }).label : null
  const visible = (data?.suggestions || []).filter((x) => !done.has(`${scope}|${x.tag}`))
  const mine = pending.filter((x) => x.scope === scope)
  // Once this panel has added something, an empty list is not "nothing stands out".
  const addedHere = [...done].some((k) => k.startsWith(`${scope}|`))

  let body = null
  if (isLoading && !data) body = <Waiting kind="list" n={4} />
  else if (error && !data) body = <LoadFailed what="the checklist suggestions" error={error} onRetry={rereadSuggestions} />
  else if (data?.status === 'too_few') body = <Nothing>{TOO_FEW_TEXT}</Nothing>
  else if (!visible.length && addedHere) body = null
  else if (data?.status === 'ok' && data.restCount === 0) body = <Nothing>{NO_REST_TEXT}</Nothing>
  else if (data?.status === 'ok' && data.restSample === 'too_few') body = <Nothing>{TOO_FEW_REST_TEXT}</Nothing>
  else if (!visible.length) body = <Nothing>{NONE_TEXT}</Nothing>
  else {
    body = (
      <ul className={s.list}>
        {visible.map((x) => (
          <Suggestion
            key={x.tag} suggestion={x} line={shareLine(x, bestCount, restCount)} thin={restWord}
            action={!accountId ? null : x.pendingMark
              ? <button type="button" className={p.btn} disabled={marking} onClick={() => markExisting(x)}>Mark it for before entry</button>
              : <button type="button" className={p.btn} onClick={() => setAsking(x)}>Add to my checklist</button>}
          />
        ))}
      </ul>
    )
  }

  return (
    <Part
      title={TITLE} hint={!accountId && visible.length ? NO_ACCOUNT_TEXT : null}
      help="Feelings you tagged far more often on your best winning trades than on the rest. Nothing is added to your checklist until you choose it."
    >
      {mine.map((x) => (x.finalText
        ? <SaveFailed key={x.ruleId} message={x.finalText} />
        : (
          <div key={x.ruleId} role="alert" className={s.pending}>
            <span>{MARK_FAILED_TEXT}</span>
            <button type="button" className={p.btn} disabled={x.retrying} aria-label={`Try again to mark “${tagWords(x.tag)}” for before entry`} onClick={() => retryMark(x)}>{x.retrying ? 'Trying…' : 'Try again'}</button>
          </div>
        )))}
      {body}
      {asking && <RuleWindow first={asking.label} from={[shareLine(asking, bestCount, restCount), restWord].filter(Boolean).join('. ')} failedText={CREATE_FAILED_TEXT} save={(words) => accept(asking, words)} onClose={() => setAsking(null)} />}
      <Toast message={said} onDismiss={() => setSaid(null)} />
    </Part>
  )
}

function Suggestion({ suggestion, line, thin, action }) {
  const [open, setOpen] = useState(false)
  const name = tagWords(suggestion.tag)
  const trades = suggestion.evidence || []
  return (
    <li className={s.item} data-row={suggestion.tag}>
      <div className={s.head}>
        <div className={s.words}>
          <span className={s.name}>{name}</span>
          <span className={s.line}>{line}{thin && <>. <span>{sentence(thin)}</span></>}</span>
          {suggestion.pendingMark && <span className={s.line}>{PENDING_MARK_TEXT}</span>}
        </div>
        {trades.length > 0 && <button type="button" className={p.quiet} aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} the best trades tagged ${name}`} onClick={() => setOpen(!open)}>{open ? 'Hide the trades' : 'Show the trades'}</button>}
        {action}
      </div>
      {open && (
        <ul className={s.trades} aria-label={`Best trades tagged ${name}`}>
          {trades.map((t) => <li key={t.tradeId}><Link className={s.trade} to={tradeHref(t.tradeId)}><b>{t.symbol}</b> {dateWord(t.exitDate)} <span>{rText(Number(t.r))}</span></Link></li>)}
        </ul>
      )}
    </li>
  )
}
