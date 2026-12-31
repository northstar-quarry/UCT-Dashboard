/**
 * My Playbook (`/journal-2-0/playbook`, and inside the Notebook at `/journal/notebook/playbook`): how each of the member's
 * setups did, measured honestly. One row to a setup, and under them what they wrote before losses and before wins.
 *
 *   - Every number is the server's (`GET /api/j2/my-playbook`, the same per-setup authority as Insights), worded by ruling R3
 *     (`lib/sampleSize.js`): under 10 "too few to judge" with the number behind a reveal (a win rate as its count, "6 of 9"),
 *     10-24 "thin sample" with a range, 25 and up shown plainly. EVERY number carries the count it stands on and opens the trades it was computed from (the
 *     server lists them from the same rows, so the list IS the count).
 *   - "What you wrote" is `playbook_patterns`: counts over a fixed word list, both counts and both n, each finding with its
 *     trades and notes. "Patterns, not proof". No AI.
 *   - `?setup=<name>` (Details on Insights) opens the page at that setup.
 *
 * Dark behind `notebook_playbook_enabled`: with the gate off nothing is fetched and the route sends the member to Insights.
 */
import { useEffect, useId, useRef, useState } from 'react'
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import useSWR from 'swr'
import usePrivacyOn from '../../../../components/a11y/usePrivacyOn'
import UIcon from '../../../../components/ui/UIcon'
import { dateWord } from '../../../../lib/journal-2-0'
import Waiting from '../../board/Waiting'
import useJ2SelectedAccount from '../../hooks/useJ2SelectedAccount'
import { NOTEBOOK_PATH } from '../../lib/journalRoutes'
import { PLAYBOOK_IN_NOTEBOOK_PATH, playbookEnabled } from '../../lib/myPlaybookLink'
import { useRouteOpened } from '../../lib/notebookUsage'
import { cardStats, findingText, fmtDollar } from '../../lib/playbookFormat'
import { RouteLanding } from '../../lib/routeFocus'
import { WORDING } from '../../lib/sampleSize'
import { closedHref, tradeHref } from '../../lib/tradeLinks'
import LoadFailed, { SaveFailed } from '../LoadFailed'
import { giveSetup, inside, noSetupText, plural, rText, sentence } from '../analytics/partWords'
import { Help, Nothing, StatTable } from '../analytics/parts'
import { EVERY_CLOSED_TRADE } from '../analytics/useTradesDoor'
import p from '../analytics/parts.module.css'
import styles from './MyPlaybook.module.css'

const BASE = '/api/j2/my-playbook'

async function getJson(url) {
  const res = await fetch(url, { credentials: 'include' })
  if (!res.ok) {
    const err = new Error(`My Playbook request failed (${res.status})`)
    err.status = res.status
    throw err
  }
  return res.json()
}

/** The load is the click (it pulls the note-create door in with it). */
async function defaultSaveSnapshot(payload) {
  const { createPlaybookSnapshotNote } = await import('../../lib/playbookSnapshot')
  return createPlaybookSnapshotNote(payload)
}

const noteHref = (id) => `/journal/notebook?note=${encodeURIComponent(id)}`
const DOLLARS = ['expectancy', 'totalPnl']
const FOLD = <UIcon name="chevronRight" size={11} gold={false} />

/**
 * One number of a setup, worded by its sample (R3), with the count it stands on when that is not the setup's own. The number
 * is a disclosure (lane FIN-A11Y, I-10): `expanded` says whether ITS trades are the ones open, `controls` names their table
 * once it exists, and `drillKey` lets Close find the number again to hand focus back. `total`: the setup's own count;
 * `said`: the setup itself says it has too few trades, so its figures, asked for, stand open.
 */
export function StatCell({ label, stat, fmt, onDrill, total = stat?.n, said = false, expanded = false, controls, drillKey }) {
  const hidden = usePrivacyOn()
  const n = stat?.n ?? 0
  const money = DOLLARS.includes(drillKey)
  const few = stat?.band === 'too_few'
  const won = drillKey === 'winRate' && stat?.k != null ? `${stat.k} of ${n}` : null
  const value = won && few ? won : fmt(stat?.value)      // under ten there is no percent to go by
  const range = stat?.band === 'thin' && Array.isArray(stat.range) && !stat.noRange ? stat.range : null
  const number = (
    <button
      type="button" className={styles.value} onClick={onDrill} data-tone={/^\+/.test(value) ? 'up' : /^-/.test(value) ? 'down' : undefined}
      aria-expanded={expanded} aria-controls={expanded ? controls : undefined} data-drill-key={drillKey}
      aria-label={`${label} ${money && hidden ? '' : value}, show the ${n} trade${n === 1 ? '' : 's'} behind it`}
    >
      <span data-private={money || undefined}>{value}</span>
    </button>
  )
  const count = won && !few ? won : n !== total ? `from ${plural(n, 'trade')}` : null
  return (
    <div className={styles.stat} data-stat={label} data-n={n}>
      <span className={styles.label}>{label}</span>
      {!n ? <span className={styles.none}>—</span>
        : few && total !== n && !said
          ? <details className={styles.reveal}><summary>{FOLD}{sentence(WORDING.too_few)}</summary>{number}</details>
          : number}
      {n > 0 && count && <span className={styles.note}>{count}</span>}
      {range && <span className={styles.note} data-private={money || undefined}>likely {fmt(range[0])} to {fmt(range[1])}</span>}
    </div>
  )
}

const TRADE_COLUMNS = [
  // An option trade has a `strategyId`: it opens in its window, and says what it was.
  { key: 'symbol', label: 'Trade', cell: (t) => <><Link className={styles.link} to={closedHref(t)}>{t.symbol}</Link>{t.strategyId && `, ${inside(t.strategy || 'Option trade')}`}</> },
  { key: 'pnl', label: 'P&L', main: true, money: true, sign: (t) => t.pnlDollar, cell: (t) => fmtDollar(t.pnlDollar) },   // privacy: a money column (StatTable)
  { key: 'exit', label: 'Closed', cell: (t) => (t.exitDate ? dateWord(t.exitDate) : '—') },
  { key: 'result', label: 'Result', cell: (t) => t.result || '—' },
  { key: 'r', label: 'R', cell: (t) => rText(t.rMultiple) },
]

/** The trades behind one number. Focus goes to its heading: that tells a reader of screens that it opened and what it holds. */
export function Drill({ id, setup, idx, item, trades, onClose }) {
  const rows = trades.filter(item.drill)
  const heading = useRef(null)
  useEffect(() => { heading.current?.focus() }, [item.key])
  return (
    <section id={id} className={styles.drill} aria-labelledby={`pb-drill-${idx}`} data-testid="playbook-drill">
      <div className={styles.drillHead}>
        <h4 id={`pb-drill-${idx}`} ref={heading} tabIndex={-1}>{setup} {inside(item.label)}: the {rows.length} {item.drillLabel} behind it</h4>
        <button type="button" className={p.icon} onClick={onClose} title="Close" aria-label={`Close the trades behind ${setup} ${inside(item.label)}`}><UIcon name="x" size={14} gold={false} /></button>
      </div>
      <div className={styles.trades}>
        <StatTable label={`Trades behind ${setup} ${inside(item.label)}`} columns={TRADE_COLUMNS} rows={rows} keyOf={(t) => t.id} />
      </div>
    </section>
  )
}

const Notes = ({ children }) => <p className={styles.notes} data-tour="my-playbook-notes">{children}</p>

function SetupRow({ rec, idx, notes, open, onDrill, onClose, landing }) {
  const stats = cardStats(rec)
  const openItem = open ? stats.find((x) => x.key === open) : null
  const total = rec.tradeCount
  const word = rec.sample?.wording
  const few = rec.sample?.band === 'too_few'
  const [shown, setShown] = useState(false)      // its figures, where it has too few trades to judge
  const drillId = useId()
  const row = useRef(null)
  // Close takes the table away with focus inside it: focus goes back to the number that opened it.
  const close = () => {
    const opener = [...(row.current?.querySelectorAll('[data-drill-key]') || [])].find((el) => el.getAttribute('data-drill-key') === open)
    onClose()
    opener?.focus()
  }
  const cells = (
    <div className={styles.stats}>
      {stats.map((x) => <StatCell key={x.key} label={x.label} stat={x.stat} fmt={x.fmt} total={total} said={few} onDrill={() => onDrill(x.key)} expanded={open === x.key} controls={drillId} drillKey={x.key} />)}
    </div>
  )
  return (
    <article ref={row} className={styles.setup} aria-labelledby={`pb-setup-${idx}`} data-setup={rec.setup} data-tour="my-playbook-setup-card">
      <div className={styles.setupHead}>
        <h3 id={`pb-setup-${idx}`} tabIndex={landing ? -1 : undefined} data-route-landing={landing ? '' : undefined}>{rec.setup}</h3>
        <span className={styles.note} data-n={total}>{plural(total, 'trade')}{word ? `, ${word}` : ''}</span>
      </div>
      {few
        ? <details className={styles.few} onToggle={(e) => setShown(e.currentTarget.open)}><summary>{FOLD}{shown ? 'Hide' : 'Show'} the figures</summary>{cells}</details>
        : cells}
      {notes.length > 0 && (
        <Notes>
          {notes.length === 1 ? 'Note: ' : 'Notes: '}
          {notes.slice(0, 5).map((n, i) => <span key={n.noteId}>{i > 0 && ', '}<Link className={styles.link} to={noteHref(n.noteId)}>{n.title || 'Untitled note'}</Link> ({plural(n.tradeCount, 'trade')})</span>)}
        </Notes>
      )}
      {openItem && <Drill id={drillId} setup={rec.setup} idx={idx} item={openItem} trades={rec.trades || []} onClose={close} />}
    </article>
  )
}

function Finding({ f }) {
  const [open, setOpen] = useState(false)
  const n = f.citations.length
  return (
    <li className={styles.finding} data-finding={f.term}>
      <div className={styles.findingHead}>
        <span>{findingText(f)} <span className={styles.note}>leans toward {f.leans}</span></span>
        <button type="button" className={p.quiet} aria-expanded={open} onClick={() => setOpen((v) => !v)}>{open ? 'Hide' : 'Show'} the {n} trade{n === 1 ? '' : 's'} and notes</button>
      </div>
      {open && (
        <ul className={styles.citations} data-testid="pattern-citations">
          {f.citations.map((c) => (
            <li key={c.tradeId} data-cite={c.tradeId}>
              <Link className={styles.link} to={tradeHref(c.tradeId)}>{c.symbol}</Link> {c.result}{c.exitDate ? `, ${dateWord(c.exitDate)}` : ''}. You wrote{' '}
              {c.notes.map((nt, i) => <span key={nt.noteId}>{i > 0 && ', '}<Link className={styles.link} to={noteHref(nt.noteId)}>{nt.title || 'Untitled note'}</Link></span>)}
            </li>
          ))}
        </ul>
      )}
    </li>
  )
}

function Patterns({ pat }) {
  if (!pat) return null
  return (
    <section className={styles.card} aria-labelledby="pb-patterns" data-testid="playbook-patterns" data-tour="my-playbook-patterns">
      <div className={p.head}>
        <h3 id="pb-patterns" className={p.name}>What you wrote before losses and wins</h3>
        <Help about="what you wrote">Counts of your own words in the notes you linked to a trade, as they stood when you got in. They show what often went together, not why.</Help>
        <span className={p.hint}>{pat.caption}</span>
      </div>
      {pat.status !== 'ok' ? <Nothing>{pat.message}</Nothing>
        : pat.findings.length ? <ul className={styles.findings}>{pat.findings.map((f) => <Finding key={f.term} f={f} />)}</ul>
          : <Nothing>No word on your list leans either way yet.</Nothing>}
    </section>
  )
}

export default function MyPlaybook({ onSaveSnapshot = defaultSaveSnapshot }) {
  const on = playbookEnabled()
  const { accountId } = useJ2SelectedAccount(on)
  const navigate = useNavigate()
  const inNotebook = useLocation().pathname.startsWith(PLAYBOOK_IN_NOTEBOOK_PATH)
  const wanted = useSearchParams()[0].get('setup')
  // Follow-up A: counted only as the Notebook's side route (Insights' own playbook address is not the Notebook's).
  useRouteOpened('playbook', inNotebook && on)
  const key = on ? (accountId ? `${BASE}?accountId=${encodeURIComponent(accountId)}` : BASE) : null
  const { data, error, isLoading, mutate } = useSWR(key, getJson, { revalidateOnFocus: false, shouldRetryOnError: false })
  const [open, setOpen] = useState(null) // {setup, key}
  const [snap, setSnap] = useState(null) // {state: 'saving' | 'saved' | 'failed', note?}
  const list = useRef(null)

  const setups = data?.setups || []
  const at = setups.some((x) => x.setup === wanted) ? wanted : null
  useEffect(() => {
    if (!at) return
    const row = [...(list.current?.querySelectorAll('[data-setup]') || [])].find((el) => el.getAttribute('data-setup') === at)
    row?.scrollIntoView?.({ block: 'center' })
  }, [at])

  if (!on) return <Navigate to="/journal/insights" replace />

  const save = async () => {
    setSnap({ state: 'saving' })
    try {
      setSnap({ state: 'saved', note: await onSaveSnapshot(data) })
    } catch {
      setSnap({ state: 'failed' })
    }
  }
  const untagged = data?.untagged?.count || 0
  const notesBySetup = data?.notesBySetup || {}
  const anyNotes = setups.some((x) => notesBySetup[x.setup]?.length)
  const back = inNotebook ? { to: NOTEBOOK_PATH, name: 'Back to Notebook' } : { to: '/journal/insights', name: 'Back to Insights' }

  return (
    // A section, not <main>: the app shell already is the page's one main landmark (M-11).
    <section className={styles.page} aria-labelledby="pb-title" data-testid="my-playbook">
      <div className={styles.head}>
        <Link className={`${p.icon} ${styles.back}`} to={back.to} aria-label={back.name} title={back.name}><UIcon name="chevronLeft" size={16} gold={false} /></Link>
        <span className={styles.title} data-tour="my-playbook-intro">
          <h2 id="pb-title">My Playbook</h2>
          <Help about="My Playbook">
            <p>How each of your setups did, over all your closed trades. Press a number to see the trades behind it.</p>
            <p>Under {data?.sample?.tooFewBelow ?? 10} trades a number is {WORDING.too_few}. Under {data?.sample?.normalFrom ?? 25} it is a {WORDING.thin} and shows the range your true number likely lies in.</p>
          </Help>
        </span>
        <button type="button" className={`${p.btn} ${styles.save}`} onClick={save} data-tour="my-playbook-snapshot" disabled={!data || snap?.state === 'saving'}>
          {snap?.state === 'saving' ? 'Saving…' : 'Save a snapshot note'}
        </button>
      </div>
      {/* Always there, filled on save: a status that appears with its text is often not read out (review R4, M-16). */}
      <p className={styles.status} role="status">
        {snap?.state === 'saved' && snap.note?.id && <>Snapshot saved. It will not change. <button type="button" className={p.inline} onClick={() => navigate(noteHref(snap.note.id))}>Open the note</button></>}
      </p>
      {snap?.state === 'failed' && <SaveFailed message="The snapshot could not be saved. Try again." onDismiss={() => setSnap(null)} />}

      {isLoading && !data ? <div className={styles.card} data-testid="playbook-loading"><Waiting kind="list" /></div>
        : error ? <div className={styles.card}><LoadFailed what="your playbook" error={error} onRetry={mutate} /></div>
          : (
            <>
              <div ref={list} className={styles.card}>
                {/* Where the keyboard arrives after a move to this page: the next Tab is the first setup's first number. */}
                {setups.length > 0 && !at && <RouteLanding title="My Playbook, setups" />}
                {setups.length > 0 && <div className={styles.columns} aria-hidden="true"><div className={styles.stats}>{cardStats(setups[0]).map((x) => <span key={x.key}>{x.label}</span>)}</div></div>}
                {setups.map((rec, i) => (
                  <SetupRow
                    key={rec.setup} rec={rec} idx={i} notes={notesBySetup[rec.setup] || []} landing={rec.setup === at}
                    open={open?.setup === rec.setup ? open.key : null} onDrill={(k) => setOpen({ setup: rec.setup, key: k })} onClose={() => setOpen(null)}
                  />
                ))}
                {!setups.length && <Nothing data-testid="playbook-empty">Tag a closed trade with a setup and it appears here.</Nothing>}
                {setups.length > 0 && !anyNotes && <Notes>Notes you link to a trade show under its setup.</Notes>}
                {untagged > 0 && (
                  <p className={`${styles.notes} ${styles.sentence}`} data-testid="playbook-untagged">
                    {noSetupText(untagged)} <Link className={styles.link} to={EVERY_CLOSED_TRADE}>{giveSetup(untagged)}</Link>
                  </p>
                )}
              </div>
              <Patterns pat={data?.patterns} />
            </>
          )}
    </section>
  )
}
