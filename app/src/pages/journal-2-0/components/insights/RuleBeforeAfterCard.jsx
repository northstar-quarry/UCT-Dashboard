/**
 * Insights, Psychology, "Before and after a rule" (Notebook P2b Task 9; spec §P2 item 2; R-P2b-3).
 *
 * One of the account's rules, and for each version of its words, newest first, the trades BEFORE the change and AFTER it,
 * split on the ET day the words changed (the server's windows, GET /api/j2/trader-blocks/rules/{id}/before-after). Every
 * line is lib/blocks/beforeAfterText.windowLines': its sample always, never a bare rate under 10 trades. Adherence is read
 * through the server's ONE join (trader_blocks.adherence_of_trade); nothing is added here.
 *
 * Read only. A rule the server will not read (404: dismissed, or not the member's, R-PF-N20) is said in words.
 */
import { useId, useState } from 'react'
import useSWR from 'swr'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import Waiting from '../../board/Waiting'
import useJournalRules from '../../hooks/useJournalRules'
import { windowLines } from '../../lib/blocks/beforeAfterText'
import { versionLine } from '../../lib/blocks/rulesApi'
import LoadFailed from '../LoadFailed'
import { sentence } from '../analytics/partWords'
import { Nothing, Part } from '../analytics/parts'
import s from './RuleBeforeAfterCard.module.css'

async function fetcher(url) {
  const res = await fetch(url, { credentials: 'include' })
  if (!res.ok) throw Object.assign(new Error(`${res.status}`), { status: res.status })
  return res.json()
}

// A rule can be a whole sentence. The picker's button shows its beginning (about FITS letters), its list a line of it, and the
// words stand in full above the figures.
const FITS = 44
const LINE = 90
const option = ({ id, label }) => (label?.length > LINE ? { value: id, label: `${label.slice(0, LINE).replace(/\s+\S*$/, '')}…`, hint: label } : { value: id, label })

/** "Changed Oct 2": the day alone, the versions stand in its order. */
const dayOf = (v) => sentence(versionLine(v).replace(/^v\d+(?: · )?/, ''))

function Side({ id, name, win }) {
  return (
    <div>
      <p id={id} className={s.side}>{name}</p>
      <ul aria-labelledby={id} className={s.lines}>{Object.entries(windowLines(win)).map(([k, line]) => <li key={k}>{line}</li>)}</ul>
    </div>
  )
}

export default function RuleBeforeAfterCard({ accountId }) {
  const baseId = useId()
  const { rules } = useJournalRules(accountId)
  const list = Array.isArray(rules) ? rules : []
  const [picked, setPicked] = useState(null)
  // The picked rule while it is still listed; otherwise the first (a dismissed rule leaves the list).
  const ruleId = list.some((r) => r.id === picked) ? picked : (list[0]?.id ?? null)
  const { data, error, mutate } = useSWR(ruleId ? `/api/j2/trader-blocks/rules/${encodeURIComponent(ruleId)}/before-after` : null, fetcher, { revalidateOnFocus: false, shouldRetryOnError: false })
  if (!list.length) return null

  return (
    <Part
      title="Before and after a rule"
      help="Your trades before and after each change to a rule's words, split on the day it changed. Under 10 trades there is a count and no rate."
      right={<ChoiceMenu ariaLabel="Rule" value={ruleId} options={list.map(option)} onChange={setPicked} btnClassName={s.pick} />}
    >
      {error?.status === 404
        ? <Nothing role="status">This rule could not be read. It may have been dismissed.</Nothing>
        : error
          ? <LoadFailed what="the trades before and after this rule" error={error} onRetry={mutate} />
          : !data
            ? <Waiting kind="list" n={3} />
            : (data.versions || []).map((v) => (
              <section key={v.version} aria-label={`Version ${v.version}`} className={s.version}>
                {/* The words of the one version are the picker's, where it has room for them. */}
                <p className={s.words}>{(data.versions.length > 1 || v.label?.length > FITS) && <span>{v.label} </span>}<span className={s.when}>{dayOf(v)}</span></p>
                <div className={s.sides}>
                  <Side id={`${baseId}-${v.version}-before`} name="Before" win={v.before} />
                  <Side id={`${baseId}-${v.version}-after`} name="After" win={v.after} />
                </div>
              </section>
            ))}
    </Part>
  )
}
