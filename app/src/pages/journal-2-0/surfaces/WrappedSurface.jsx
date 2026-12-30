/**
 * P2 Tier 3, Task 8 — "Your <year> in trading" (`/journal-2-0/wrapped/:year`).
 *
 * Four sections, every number the server's (`GET /api/j2/wrapped/{year}`,
 * api/services/journal_two/wrapped.py): best setups (playbook_stats' own expectancy R, each row's n
 * is `sampleN`, the count the band describes, and its trades are `tradeCount` in their own column),
 * most-written tickers (member-wide: `tickersScope: "all"`, so the section says so), a twelve-month
 * discipline list (a month with no adherence record reads "—", never 0; each month's n is its
 * adherence RECORDS, `sampleN`, and never its trades: final fix I2) and the rule changes of the
 * year. Sample wording is `sampleSize.js`'s, through `wordStat`; nothing here restates a word or a
 * threshold. Ticker chips open the Notebook's own ticker filter (`notebookTickerHref`). They stand in one card, a hairline
 * apart.
 *
 * THE ACCOUNT IS THE ONE THE PAGE WAS OPENED FOR (ruling R-T3-T8-R2): a `?account_id=` on the URL
 * (the Report page door always writes one, `_all_` for All accounts) wins; with none, the Journal's
 * own pick (`useJ2SelectedAccount`), as My Playbook reads it. The header names the scope.
 *
 * "Not ready" and "no closed trades" are told apart by the PAYLOAD's `unavailableReason` (ruling
 * R-T3-T8-R3: `not_ready` for the current ET year before December 1, trades or not; else
 * `no_trades`), never by this device's clock.
 *
 * Dark behind `journal_tier3_enabled` (the My Playbook precedent): with the switch off nothing is
 * fetched and the route sends the member to the Journal (a bare Report page link loses its query).
 *
 * ⛔ LAZY ONLY: App.jsx reaches this through its own lazy route, so the Notebook's first open pays
 * nothing for it. No emoji: UIcon only.
 */
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom'
import useSWR from 'swr'
import { dateWord } from '../../../lib/journal-2-0'
import UIcon from '../../../components/ui/UIcon'
import Waiting from '../board/Waiting'
import LoadFailed from '../components/LoadFailed'
import { plural, sentence } from '../components/analytics/partWords'
import { Nothing, StatTable } from '../components/analytics/parts'
import p from '../components/analytics/parts.module.css'
import useJ2SelectedAccount from '../hooks/useJ2SelectedAccount'
import { tier3Enabled } from '../lib/tier3Flag'
import { wordStat } from '../lib/sampleSize'
import { fmtPct, fmtR } from '../lib/playbookFormat'
import { notebookTickerHref } from '../lib/notebookTickerLink'
import { YEAR_UNAVAILABLE, accountFromParam } from '../lib/wrappedLink'
import { RouteLanding } from '../lib/routeFocus'
import styles from './WrappedSurface.module.css'

const BASE = '/api/j2/wrapped'
const TOO_FEW_TO_RANK = 'Too few trades to rank'
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September',
  'October', 'November', 'December']

async function getJson(url) {
  const res = await fetch(url, { credentials: 'include' })
  if (!res.ok) {
    const err = new Error(`Your trading year request failed (${res.status})`)
    err.status = res.status
    throw err
  }
  return res.json()
}

function monthName(month) {
  const m = Number(String(month || '').slice(5, 7))
  return MONTHS[m - 1] || String(month || '')
}

function Section({ title, hint, children }) {
  return (
    <section className={styles.section} aria-label={title}>
      <h2>{title}{hint && <small>{hint}</small>}</h2>
      {children}
    </section>
  )
}

/** A figure on a sample too small to judge: the words (`few`), and the figure for who asks. */
function Judged({ word, few = sentence(word.label || ' '), children }) {
  if (!word.hidden) return children
  return (
    <details className={styles.reveal}>
      <summary>{few}</summary>
      <span>{children}</span>
    </details>
  )
}

/** What the average stands on, under the setup's name: the trades with an R where those are not all of them, and a thin sample. */
function sampleNote(r) {
  const { hidden, label } = wordStat({ band: r.sample, n: r.sampleN })
  const words = [r.sampleN !== r.tradeCount && `${r.sampleN} with an R`, !hidden && label].filter(Boolean).join(', ')
  return words ? sentence(words) : null
}

function BestSetups({ rows, year }) {
  if (!rows.length) return <Nothing>No trade with a setup in {year}.</Nothing>
  return (
    <div data-testid="wrapped-setups">
      <StatTable
        label="Best setups" rows={rows} keyOf={(r) => r.setup} noteOf={sampleNote}
        columns={[
          { key: 'setup', label: 'Setup', cell: (r) => r.setup },
          { key: 'trades', label: 'Trades', cell: (r) => r.tradeCount },
          { key: 'r', label: 'Average result', main: true, cell: (r) => <Judged word={wordStat({ band: r.sample, n: r.sampleN })} few={TOO_FEW_TO_RANK}>{fmtR(r.expectancyR)}</Judged> },
        ]}
      />
    </div>
  )
}

/** The count is the year's; the Notebook it opens holds every note on the ticker, so the name says both. */
const chipName = (t, year) =>
  `${t.symbol}, ${plural(t.noteCount, 'note')} in ${year}. Opens all your notes on ${t.symbol}`

function Tickers({ rows, scope, year }) {
  if (!rows.length) return <Nothing>No note about a ticker in {year}.</Nothing>
  return (
    <>
      {scope === 'all' && <p className={p.text} data-testid="wrapped-tickers-scope">These counts cover all your notes, not just this account.</p>}
      <ul className={styles.chips} data-testid="wrapped-tickers">
        {rows.map((t) => (
          <li key={t.symbol}>
            <Link to={notebookTickerHref(t.symbol)} aria-label={chipName(t, year)} title={chipName(t, year)}>{t.symbol}<span>{t.noteCount}</span></Link>
          </li>
        ))}
      </ul>
    </>
  )
}

function Discipline({ rows, year }) {
  // Review Focus 6: a year with no adherence record says so. The sentence stands alone (2026-12-24): twelve empty bars
  // that each said "0 records" under it told the member nothing more.
  if (rows.every((d) => typeof d.adherence !== 'number')) return <Nothing data-testid="wrapped-no-adherence">No trade was checked against your rules in {year}.</Nothing>
  return (
    <ol className={styles.months} data-testid="wrapped-discipline">
      {rows.map((d) => {
        // Final fix I2: the mean rests on the month's adherence RECORDS (`sampleN`), so the n printed is
        // theirs and the words are their band's (`sample`, through wordStat); a trade count is never
        // printed here. Too few: the percent is behind the reveal and the bar is drawn empty, as a
        // too-few setup's average is hidden above.
        const has = typeof d.adherence === 'number'
        const word = wordStat({ band: d.sample, n: d.sampleN })
        const hidden = has && word.hidden
        const width = has && !hidden ? `${Math.max(0, Math.min(1, d.adherence)) * 100}%` : '0%'
        return (
          <li key={d.month} data-month={d.month}>
            <span>{monthName(d.month)}</span>
            <span className={styles.bar} aria-hidden="true"><span style={{ width }} /></span>
            <span className={styles.pct}>{has ? <Judged word={word}>{fmtPct(d.adherence)}</Judged> : '—'}</span>
            <small>{has && <span data-n={d.sampleN}>{`${d.sampleN} checked`}</span>}{has && word.label && !hidden && `, ${word.label}`}</small>
          </li>
        )
      })}
    </ol>
  )
}

function Lessons({ rows, year }) {
  if (!rows.length) return <Nothing>No rule written or changed in {year}.</Nothing>
  return (
    <ul className={styles.lessons} data-testid="wrapped-lessons">
      {rows.map((l) => (
        <li key={`${l.ruleId}:${l.version}`}>
          <b>{l.label}</b>
          <small>{`${l.version > 1 ? 'Changed' : 'Written'} ${dateWord(l.changedDay, 0)}`}</small>
          {l.changeNote && <p>{l.changeNote}</p>}
        </li>
      ))}
    </ul>
  )
}

export default function WrappedSurface() {
  const on = tier3Enabled()
  const { year: yearParam } = useParams()
  const [search] = useSearchParams()
  const year = String(yearParam || '')
  const validYear = /^\d{4}$/.test(year)
  const fromUrl = accountFromParam(search.get('account_id'))      // undefined = the URL names none
  const { accountId: picked, accounts, isLoading: accountsLoading } = useJ2SelectedAccount(on)
  const accountId = fromUrl === undefined ? picked : fromUrl
  const ready = fromUrl !== undefined || !accountsLoading
  const url = on && validYear && ready
    ? `${BASE}/${year}${accountId ? `?account_id=${encodeURIComponent(accountId)}` : ''}`
    : null
  const { data, error, mutate } = useSWR(url, getJson, { revalidateOnFocus: false, shouldRetryOnError: false })

  if (!on) return <Navigate to="/journal" replace />

  const title = validYear ? `Your ${year} in trading` : 'Your year in trading'
  const accountName = accountId ? accounts.find((a) => a.id === accountId)?.name : 'All accounts'
  // A year the route refuses (or that is not a year at all) gets the server's plain sentence and no
  // retry: asking again cannot change the answer.
  const refused = !validYear || error?.status === 400 || error?.status === 422
  // The landing names the page in every state (focus on arrival reads the title, not the shell's).
  let landing = title
  let body
  if (refused) {
    body = <p className={p.text} role="alert">{YEAR_UNAVAILABLE}</p>
  } else if (error) {
    body = <LoadFailed what="your trading year" error={error} onRetry={() => mutate()} />
  } else if (!data) {
    body = <div data-testid="wrapped-loading"><Waiting kind="part" /></div>
  } else if (!data.available) {
    body = <p className={p.text}>{data.unavailableReason === 'not_ready' ? `Your ${year} trading year opens on December 1.` : `No closed trades in ${year}.`}</p>
  } else {
    landing = `${title}, four sections`
    body = (
      <div className={styles.card}>
        <Section title="Best setups"><BestSetups rows={data.bestSetups || []} year={year} /></Section>
        <Section title="Most-written tickers"><Tickers rows={data.tickers || []} scope={data.tickersScope} year={year} /></Section>
        <Section title="Discipline trend" hint="How much of your plan and rules you kept"><Discipline rows={data.discipline || []} year={year} /></Section>
        <Section title="Lessons you wrote into your rules"><Lessons rows={data.lessons || []} year={year} /></Section>
      </div>
    )
  }

  return (
    // A section, not <main>: the app shell already is the page's one main landmark (M-11).
    <section className={styles.page} aria-labelledby="wrapped-title" data-testid="wrapped-page">
      <Link className={`${p.quiet} ${styles.back}`} to="/journal"><UIcon name="chevronLeft" size={13} gold={false} />Back to the Journal</Link>
      <header className={styles.header}>
        <h1 id="wrapped-title">{title}</h1>
        {!refused && (
          <p data-testid="wrapped-scope">{[accountName, data?.available && plural(data.tradeCount, 'closed trade')].filter(Boolean).join(' · ')}</p>
        )}
      </header>
      <RouteLanding title={landing} />
      {body}
    </section>
  )
}
