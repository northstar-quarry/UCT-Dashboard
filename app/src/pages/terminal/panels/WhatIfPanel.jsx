// DROP: what a market drop would do to the stocks you hold, two honest ways: how each has moved with the market over the
// last year, and what these same stocks did in the market's past drops. Positions: your Journal. Model: whatIfModel.js.
//
// ⛔ Nothing here is a forecast, and no percentage is made up (api/services/what_if.py). Options are not counted, and it says so.
// WIDTH. Two tables of at most five short columns; the ones that explain (not the answer) leave on a phone.
import { useMemo, useState } from 'react'
import { PanelCommand, PanelSkeleton, PanelState, PanelSymbol, panelAsOf, useInTerminalPanel, usePanelFreshness } from '../../../components/terminal'
import { PanelTableHead, usePanelTable } from '../../../components/terminal/PanelTable'
import Select from '../../../components/ui/Select'
import useLivePrices from '../../../hooks/useLivePrices'
import { currentPriceFor } from '../../../lib/journal-2-0/calculations'
import { formatCurrency } from '../../../lib/presentation/presentationPrimitives'
import { canRetry, failureKind, failureText, useMarketRead } from './marketRead'
import { usePanelWriteBack } from './commandWriteBack'
import { positionsUrl } from './myHistoryModel'
import { ACCOUNTS_URL, JOURNAL_ACCOUNT_KEY, accountsRead, parsePerformanceAccount, performanceCommandArgs, pickAccount } from './performanceModel'
import { dayText } from './ratesModel'
import { MARKET_MOVES, WHAT_IF_MAX, holdings, pastDeclines, scenario, whatIfUrl } from './whatIfModel'
import styles from './marketPanels.module.css'
import own from './performancePanel.module.css'

const WHAT = 'Your positions'
const usd = (v) => formatCurrency(Math.abs(v), { decimals: 0, grouping: true })
const signedUsd = (v) => (Math.abs(v) < 0.5 ? '$0' : `${v < 0 ? '-' : '+'}${usd(v)}`)
const pct = (v, d = 1) => `${v > 0 ? '+' : ''}${v.toFixed(d)}%`
const tone = (v) => (v > 0.05 ? styles.up : v < -0.05 ? styles.down : undefined)
const names = (list) => (list.length > 6 ? `${list.slice(0, 6).join(', ')} and ${list.length - 6} more` : list.join(', '))
const journalPick = () => { try { return window.localStorage.getItem(JOURNAL_ACCOUNT_KEY) || null } catch { return null } }

const STOCK_COLUMNS = [
  { key: 'sym', label: 'Stock', type: 'text', sort: (r) => r.sym, required: true },
  { key: 'worth', label: 'Worth now', sort: (r) => Math.abs(r.value) },
  { key: 'beta', label: 'Per 1% market move', sort: (r) => r.beta, thClass: styles.phoneWrap, title: 'How far the stock has moved for each 1% the S&P 500 moved, day by day over the last year (its beta)' },
  { key: 'fit', label: 'Moves with the market', sort: (r) => r.fit, phoneHide: true, thClass: styles.wrapCell, title: 'How much of its daily movement the market explains. The lower it is, the less this guess is worth.' },
  { key: 'change', label: 'In this move', firstDir: 'asc', sort: (r) => r.change },
]

function StockTable({ rows }) {
  const table = usePanelTable({ columns: STOCK_COLUMNS, slot: 'stocks' })
  const shown = useMemo(() => table.apply(rows), [rows, table.apply]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className={styles.tableBox}>
      <table className={styles.table} data-testid="terminal-whatif-stocks" aria-label="Each stock in this market move">
        <PanelTableHead table={table} testId="terminal-whatif-stocks" />
        <tbody>
          {shown.map((r) => (
            <tr key={r.sym}>
              <td><PanelSymbol sym={r.sym} className={styles.sym} /></td>
              <td>{usd(r.value)}{r.value < 0 ? <span className={styles.muted}> short</span> : null}</td>
              <td>{r.beta === null ? <span className={styles.muted}>Too new</span> : `${r.beta.toFixed(2)}%`}</td>
              <td className={styles.phoneHide}>{r.fit === null ? '—' : `${Math.round(r.fit * 100)}%`}</td>
              <td className={r.change === null ? undefined : tone(r.change)}>{r.change === null ? 'Not counted' : signedUsd(r.change)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Declines({ list }) {
  return (
    <section aria-label="Past market drops">
      <h3 className={styles.muted}>What these same stocks did in past market drops</h3>
      <div className={styles.tableBox}>
        <table className={styles.table} data-testid="terminal-whatif-declines" aria-label="Your stocks, at today's sizes, in the market's past drops">
          <thead><tr>
            <th scope="col">Peak to low</th><th scope="col">S&amp;P 500</th><th scope="col">Your stocks</th><th scope="col">On your money</th>
            <th scope="col" className={styles.phoneHide} title="The stock that would have cost the most">Hurt most</th>
          </tr></thead>
          <tbody>
            {list.map((d) => (
              <tr key={d.key}>
                <td className={styles.phoneWrap}>{dayText(d.from)} to {d.ongoing ? 'now' : dayText(d.to)}</td>
                <td className={styles.down}>{pct(d.market)}</td>
                {d.change === null ? <td colSpan={3} className={styles.muted}>None of them traded yet</td> : (
                  <>
                    <td className={tone(d.pct)}>{pct(d.pct)}{d.share < 0.995 ? <><br /><span className={styles.muted}>on {Math.round(d.share * 100)}% of your money</span></> : null}</td>
                    <td className={tone(d.change)}>{signedUsd(d.change)}</td>
                    <td className={styles.phoneHide}>{d.worst ? <><PanelSymbol sym={d.worst.sym} className={styles.sym} /><span> {pct(d.worst.move)}</span></> : 'None fell'}</td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className={styles.muted}>Today&apos;s holdings at today&apos;s sizes, as if you had held them from the market&apos;s peak to its low. A stock that was not trading yet is left out of that row; the share of your money that was is shown.</p>
    </section>
  )
}

function Body({ accountId }) {
  const posQ = useMarketRead(positionsUrl({ accountId }), { refreshInterval: 60000 })
  const list = Array.isArray(posQ.body?.positions) ? posQ.body.positions : null
  const syms = useMemo(() => [...new Set((list || []).filter((p) => p && !p.closedAt && !p.isOption && p.symbol).map((p) => p.symbol))].sort(), [list])
  const { prices } = useLivePrices(syms)
  const held = useMemo(() => holdings(list, (p) => currentPriceFor(p, prices)), [list, prices])
  const readQ = useMarketRead(whatIfUrl(syms.length > WHAT_IF_MAX ? held.rows : syms.map((sym) => ({ sym }))))
  const [move, setMove] = useState(-10)
  const now = useMemo(() => scenario(held.rows, readQ.body, move), [held, readQ.body, move])
  const past = useMemo(() => pastDeclines(held.rows, readQ.body), [held, readQ.body])
  usePanelFreshness(readQ.body?.status === 'ok' && held.rows.length ? panelAsOf('Your journal and UCT daily prices', readQ.body.session) : null)

  const failed = (q, what) => (
    <PanelState kind={q.error ? failureKind(q.error) : 'error'} testId="terminal-whatif-error" title={q.error ? failureText(q.error, what) : `${what} could not be read just now.`}
      action={q.error && !canRetry(q.error) ? null : <button type="button" className={styles.chip} onClick={q.retry}>Retry</button>} />
  )
  if (!posQ.body && !posQ.error) return <PanelSkeleton label="Loading your positions" testId="terminal-whatif-loading" />
  if (!list) return failed(posQ, WHAT)
  if (!syms.length) {
    return (
      <PanelState kind="empty" role="status" testId="terminal-whatif-empty" title="You have no open stock positions here.">
        This reads the open positions in your <PanelCommand cmd="JRNL" label="Open the Journal">Journal (JRNL)</PanelCommand>, including any a connected broker brings in. Option positions are not counted.
      </PanelState>
    )
  }
  if (!held.rows.length) return <PanelState kind="empty" role="status" testId="terminal-whatif-pricing" title={`Waiting for a price for ${names(syms)}.`}>This fills in as soon as one arrives.</PanelState>
  if (!readQ.body && !readQ.error) return <PanelSkeleton label="Reading how your stocks have moved" testId="terminal-whatif-loading" />
  if (readQ.body?.status !== 'ok') return failed(readQ, 'How your stocks have moved')

  const word = now.change < 0 ? 'lose' : 'gain'
  const left = [...now.left, ...held.unpriced]
  return (
    <>
      <div className={styles.group} role="group" aria-label="The market move">
        {MARKET_MOVES.map((m) => <button key={m} type="button" className={styles.chip} aria-pressed={m === move} onClick={() => setMove(m)}>{pct(m, 0)}</button>)}
      </div>
      <p className={styles.lede} style={{ color: 'var(--text-bright)' }} role="status" data-testid="terminal-whatif-headline">
        {now.worth ? <>If the S&amp;P 500 {move < 0 ? 'fell' : 'rose'} {Math.abs(move)}%, your stocks would {word} about <strong className={tone(now.change)}>{usd(now.change)}</strong>{' '}
          ({Math.abs((now.change / now.worth) * 100).toFixed(1)}% of {usd(now.worth)}), going by how each has moved with the market over the last year.</>
          : 'None of these stocks has traded long enough to say how it moves with the market.'}
      </p>
      {left.length ? <p className={styles.note} role="status" data-testid="terminal-whatif-left">Not counted: {names([...new Set(left)])}. There is no price or not enough price history for {left.length === 1 ? 'it' : 'them'}.</p> : null}
      {held.rows.length > WHAT_IF_MAX ? <p className={styles.muted}>Your {WHAT_IF_MAX} biggest stocks are read; the rest are in the not-counted list.</p> : null}
      <StockTable rows={now.rows} />
      {past.length ? <Declines list={past} /> : <p className={styles.muted}>The list of past market drops is still being prepared. Check back soon.</p>}
      <p className={styles.muted}>
        A guide from past prices, not a forecast. In a sharp drop stocks often fall more than their usual share, and a company&apos;s own news can matter more than the market.
        Stocks only: options and cash are not counted. How many shares you hold stays in your browser.
      </p>
    </>
  )
}

export default function WhatIfPanel({ account: accountProp = null }) {
  const inPanel = useInTerminalPanel()
  const writeBack = usePanelWriteBack()
  const accountsQ = useMarketRead(ACCOUNTS_URL)
  const served = useMemo(() => accountsRead(accountsQ.body), [accountsQ.body])
  const [choice, setChoice] = useState(() => parsePerformanceAccount(accountProp))
  const [stored] = useState(journalPick)
  const pick = useMemo(() => pickAccount(served.accounts, { choice, stored }), [served.accounts, choice, stored])
  const choose = (raw) => { const next = parsePerformanceAccount(raw); if (next) { setChoice(next); writeBack(performanceCommandArgs({ account: next })) } }
  const wrap = (children) => <div className={`${styles.wrap} ${inPanel ? styles.inPanel : ''}`} data-testid="terminal-whatif">{children}</div>
  if (!accountsQ.body && !accountsQ.error) return wrap(<PanelSkeleton label="Loading your positions" testId="terminal-whatif-loading" />)
  if (served.state !== 'ok') {
    return wrap(<PanelState kind={accountsQ.error ? failureKind(accountsQ.error) : 'error'} testId="terminal-whatif-error"
      title={accountsQ.error ? failureText(accountsQ.error, WHAT) : `${WHAT} could not be read just now.`}
      action={accountsQ.error && !canRetry(accountsQ.error) ? null : <button type="button" className={styles.chip} onClick={accountsQ.retry}>Retry</button>} />)
  }
  if (!pick.mode) {
    return wrap(<PanelState kind="empty" role="status" testId="terminal-whatif-no-account" title="You have no journal account yet.">
      Add your positions in the <PanelCommand cmd="JRNL" label="Open the Journal">Journal (JRNL)</PanelCommand> and they are tested here.
    </PanelState>)
  }
  const id = pick.mode === 'all' ? null : pick.account.id
  return wrap(
    <>
      {served.accounts.length > 1 ? (
        <label className={own.filter}>Account
          <Select value={pick.mode === 'all' ? 'ALL' : String(pick.ordinal)} onChange={(e) => choose(e.target.value)} data-testid="terminal-whatif-account" data-reload-safe=""
            options={[...served.accounts.map((a, i) => ({ value: String(i + 1), label: a.name })), { value: 'ALL', label: 'All accounts together' }]} />
        </label>
      ) : null}
      <Body key={id || 'all'} accountId={id} />
    </>)
}
