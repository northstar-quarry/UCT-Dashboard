// GEX: gamma exposure by strike for one stock or fund. `NVDA GEX`; bare `GEX` is SPY.
//
//   NVDA GEX          every expiry in the next 180 days (the Options Flow page's own default)
//   NVDA GEX 0DTE     options expiring today (also WEEK, MONTH, ALL)
//   NVDA GEX AWARE    the trade-aware basis (polish pass 3; also NAIVE, the default)
//
// ⭐ NO NEW ROUTE, AND NOT THE PARTNER COMPONENT. The read is `GET /api/gex/data` on the page's own two
// bases, naive (the default) or trade-aware (`adjusted=true`), the same request the Options Flow page's
// GEX view sends (OptionsFlow.jsx `fetchGex`); nothing of that page is imported but the sentences that
// name each basis (optionsFlow/gexAssumption.js, the copy the page's own label reads). The pure half is
// gexModel.js, re-exported below. The page stays one click away ("Open the full page"), for the chart
// and the game plan.
//
// ⛔ TRADE-AWARE IS NEVER SILENTLY NAIVE. A contract with no flow estimate is counted the naive way on the
// server, so the panel says how far the flow reached (`flowCoverageWords`): none (these ARE the naive
// numbers), low (under 30%, the page's own line: mostly naive, the flip tentative) or the share it reached.
// ⛔ NUMBERS OF ONE BASIS ARE NEVER DRAWN UNDER THE OTHER: the server echoes `adjusted`, and while the
// answer for the basis just picked has not arrived the panel shows its loading state, not the old numbers.
//
// ⛔ WHAT THIS PANEL NEVER DOES
//   * It never draws a failed read, a switched-off chain or a stock with no options as "no gamma".
//   * It never draws a strike the chain could not price as 0, and never calls a stand-in level a
//     gamma flip (gexModel.js).
//   * It never reads as advice: the walls carry the server's own labels, and the method line says
//     what the numbers assume.
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  PanelCommand, PanelSkeleton, PanelState, panelAsOf, useInTerminalPanel, usePanelFreshness,
} from '../../../components/terminal'
import { PanelColumns, PanelTableHead, usePanelTable } from '../../../components/terminal/PanelTable'
import { formatCompactTerminal, formatCurrency, formatNumber, formatTimeEt } from '../../../lib/presentation/presentationPrimitives'
import useMarketOpen from '../../../hooks/useMarketOpen'
import { gexAssumptionFor } from '../../optionsFlow/gexAssumption'
import { canRetry, failureKind, failureText, useMarketRead } from './marketRead'
import { usePanelWriteBack } from './commandWriteBack'
import {
  GEX_BASES, GEX_CODE, GEX_DTES, GEX_MARKET_SYM, GEX_NEAR_PCT, GEX_SOURCE, GEX_WHAT, barPct, distanceWords, flowCoverageWords,
  gammaSide, gexCommandArgs, gexPageHref, gexRead, gexUrl, maxAbsNet, normGexBasis, normGexDte, wallWords,
} from './gexModel'
import styles from './marketPanels.module.css'
import bars from './barCells.module.css'

export {
  DEFAULT_GEX_BASIS, DEFAULT_GEX_DTE, GEX_BASES, GEX_BASIS_ARG_WORDS, GEX_CODE, GEX_DTES, GEX_DTE_ARG_WORDS, GEX_MARKET_SYM, GEX_NEAR_PCT,
  GEX_SOURCE, GEX_WHAT, barPct, distanceWords, flowCoverage, flowCoverageWords, gammaSide, gexCommandArgs, gexErrorState, gexPageHref,
  gexRead, gexUrl, maxAbsNet, normGexBasis, normGexDte, parseGexBasis, parseGexDte, wallWords,
} from './gexModel'

/** While the market is open the server walks the chain again at most once a minute; the panel asks
 *  every 5 minutes. With the market closed nothing moves, so it does not ask again on its own. */
export const OPEN_POLL_MS = 5 * 60 * 1000
const NA = 'n/a'
const money = (v) => formatCompactTerminal(v, { money: true, absent: NA })
const strikeText = (v) => formatCurrency(v, { decimals: Number.isInteger(v) ? 0 : 2, grouping: true, absent: NA })
const price = (v) => formatCurrency(v, { decimals: 2, grouping: true, absent: NA })
const count = (n) => formatNumber(n, { decimals: 0 })
const tone = (v) => (v > 0 ? styles.up : v < 0 ? styles.down : undefined)
const signed = (v) => (v == null ? NA : `${v > 0 ? '+' : ''}${money(v)}`)
const clock = (iso) => (iso ? formatTimeEt(iso, { zoneSuffix: 'ET', absent: '' }) : '')

export const GEX_COLUMNS = Object.freeze([
  { key: 'strike', label: 'Strike', sort: (r) => r.strike, required: true, title: 'The strike, and its distance from the price' },
  { key: 'net', label: 'Net gamma', sort: (r) => r.net, title: 'Call gamma plus put gamma at this strike, dollars per 1% move. Positive: dealers are estimated long gamma here; negative: short.' },
  { key: 'split', label: 'Calls / puts', sort: (r) => r.calls, title: 'Gamma from calls, and from puts (puts count negative)' },
  { key: 'oi', label: 'Open interest', sort: (r) => (r.callOi ?? 0) + (r.putOi ?? 0), phoneHide: true, title: 'Call and put open interest at this strike' },
])

function Row({ r, max, shows }) {
  const side = gammaSide(r.net)
  const tags = [r.callWall ? 'call wall' : null, r.putWall ? 'put wall' : null].filter(Boolean)
  return (
    <tr data-testid="terminal-gex-row" data-strike={r.strike} data-wall={tags.join(',') || undefined} data-partial={r.partial ? 'yes' : undefined}>
      <td>
        {strikeText(r.strike)}
        {tags.length ? <>{' '}<span className={styles.badge}>{tags.join(', ')}</span></> : null}
        <br />
        <span className={styles.muted}>{distanceWords(r.distPct)}</span>
      </td>
      {shows('net') && (
        <td data-testid="terminal-gex-net">
          <div className={bars.barRow}>
            <span className={bars.track} aria-hidden="true">
              <span className={bars.mid} />
              <span className={`${bars.bar} ${r.net < 0 ? bars.barDown : bars.barUp}`} style={{ width: `${barPct(r.net, max) / 2}%` }} />
            </span>
            <span className={`${bars.value} ${tone(r.net)}`}>{signed(r.net)}</span>
          </div>
          <span className={styles.muted}>{side}{r.partial ? `, built without ${count(r.missing)} ${r.missing === 1 ? 'contract' : 'contracts'}` : ''}</span>
        </td>
      )}
      {shows('split') && (
        <td>
          {signed(r.calls)} calls
          <br />
          <span className={styles.muted}>{signed(r.puts)} puts</span>
        </td>
      )}
      {shows('oi') && (
        <td className={styles.phoneHide}>
          {r.callOi == null ? NA : count(r.callOi)} calls
          <br />
          <span className={styles.muted}>{r.putOi == null ? NA : count(r.putOi)} puts</span>
        </td>
      )}
    </tr>
  )
}

function FullPage({ sym }) {
  return (
    <Link className={styles.linkBtn} to={gexPageHref(sym)} data-testid="terminal-gex-full">
      Open the full page (Options Flow, gamma view)
    </Link>
  )
}

function GexBody({ sym: s, code, dte: dteProp, basis: basisProp, market }) {
  const inPanel = useInTerminalPanel()
  const writeBack = usePanelWriteBack()
  const { isOpen } = useMarketOpen()
  const [dte, setDte] = useState(() => normGexDte(dteProp))
  const [basis, setBasis] = useState(() => normGexBasis(basisProp))
  const [showAll, setShowAll] = useState(false)
  const read = useMarketRead(gexUrl(s, dte, basis), { refreshInterval: isOpen ? OPEN_POLL_MS : 0 })
  const view = useMemo(() => gexRead(read.body), [read.body])
  const table = usePanelTable({ columns: GEX_COLUMNS })
  const ok = !read.loading && !!read.body && view.state === 'ok'
  usePanelFreshness(ok ? panelAsOf(GEX_SOURCE, read.receivedAt) : null)

  // A pick writes itself into the command (`NVDA GEX WEEK AWARE`), so a reload keeps it; outside the shell it is
  // plain component state (commandWriteBack.js).
  const pick = (next) => {
    if (next === dte) return
    setDte(next)
    setShowAll(false)
    writeBack(gexCommandArgs({ dte: next, basis }), market ? null : s)
  }
  const pickBasis = (next) => {
    if (next === basis) return
    setBasis(next)
    writeBack(gexCommandArgs({ dte, basis: next }), market ? null : s)
  }
  const wrap = (state, body) => (
    <div className={`${styles.wrap} ${inPanel ? styles.inPanel : ''}`} data-testid="terminal-gex" data-state={state} data-sym={s} data-dte={dte}>{body}</div>
  )
  const chips = (
    <>
      <div className={styles.group} role="group" aria-label="Which expiries">
        {Object.entries(GEX_DTES).map(([key, d]) => (
          <button key={key} type="button" className={styles.chip} aria-pressed={key === dte} onClick={() => pick(key)}
            data-testid={`terminal-gex-dte-${key}`}>{d.chip}</button>
        ))}
      </div>
      <div className={styles.group} role="group" aria-label="What the numbers assume about dealers">
        {Object.entries(GEX_BASES).map(([key, b]) => (
          <button key={key} type="button" className={styles.chip} aria-pressed={key === basis} onClick={() => pickBasis(key)}
            title={gexAssumptionFor(b.adjusted)} data-testid={`terminal-gex-basis-${key}`}>{b.chip}</button>
        ))}
      </div>
    </>
  )
  const aware = GEX_BASES[basis].adjusted

  if (read.loading) return <PanelSkeleton label={`Loading gamma exposure for ${s}`} testId="terminal-gex-loading" />
  // The answer still on hand is the other basis's (the read keeps it while the new one loads): never drawn under this one.
  if (view.state === 'ok' && view.basis !== basis) {
    if (!read.error) {
      return wrap('loading', (
        <>
          <div className={styles.toolbar} role="toolbar" aria-label="Gamma exposure controls">{chips}</div>
          <PanelSkeleton label={`Loading the ${GEX_BASES[basis].chip.toLowerCase()} numbers for ${s}`} testId="terminal-gex-basis-loading" />
        </>
      ))
    }
    const locked = !canRetry(read.error)
    return wrap('error', (
      <>
        <div className={styles.toolbar} role="toolbar" aria-label="Gamma exposure controls">{chips}</div>
        <PanelState kind={failureKind(read.error)} testId="terminal-gex-error" title={failureText(read.error, `${GEX_BASES[basis].chip} ${GEX_WHAT.toLowerCase()}`)}
          action={locked ? null : <button type="button" className={styles.chip} onClick={read.retry}>Retry</button>}>
          {locked ? null : 'The other basis\'s numbers are not shown in its place. Retry, or pick the other basis.'}
        </PanelState>
      </>
    ))
  }
  if (!read.body || view.state === 'failed' || view.state === 'error') {
    const err = read.body ? null : read.error
    const locked = err ? !canRetry(err) : false
    return wrap('error', (
      <PanelState kind={err ? failureKind(err) : 'error'} testId="terminal-gex-error"
        title={err ? failureText(err, GEX_WHAT) : `${GEX_WHAT} for ${s} could not be worked out just now.`}
        action={locked ? null : <button type="button" className={styles.chip} onClick={read.retry}>Retry</button>}>
        {locked ? null : <>That is not the same as no gamma. Retry, or run {market ? code : `${s} ${code}`} again. <FullPage sym={s} /></>}
      </PanelState>
    ))
  }
  if (view.state === 'off') {
    return wrap('off', (
      <PanelState kind="locked" testId="terminal-gex-off" title="Gamma exposure is not switched on for this server.">
        The options chain it is worked out from is not connected here. That is not the same as no gamma.
      </PanelState>
    ))
  }
  if (view.state === 'no-price' || view.state === 'no-options' || view.state === 'uncomputable') {
    const title = view.state === 'no-price'
      ? `No options chain came back for ${s}.`
      : view.state === 'no-options'
        ? `${s} has no option with gamma in this expiry window.`
        : `The chain for ${s} came back without gamma or open interest.`
    return wrap(view.state, (
      <>
        <div className={styles.toolbar} role="toolbar" aria-label="Gamma exposure controls">{chips}</div>
        <PanelState kind="empty" role="status" testId={`terminal-gex-${view.state}`} title={title}
          action={<button type="button" className={styles.chip} onClick={read.retry}>Check again</button>}>
          {view.state === 'no-price'
            ? <>Check the ticker: it may have no listed options. Try a stock with options, e.g. <kbd>NVDA {code}</kbd></>
            : view.state === 'no-options'
              ? 'A wider window (Week, Month or All) may hold some. That is the chain as it is, not a failed read.'
              : 'Nothing could be worked out, so no number is shown. That is not the same as no gamma.'}
        </PanelState>
      </>
    ))
  }

  const near = view.rows.filter((r) => r.near)
  const listed = showAll || !near.length ? view.rows : near
  const shown = table.apply(listed)
  const max = maxAbsNet(listed)
  const flip = view.flip
  return wrap('ok', (
    <>
      {read.error ? <p className={styles.note} role="status" data-testid="terminal-gex-stale-read">{failureText(read.error, GEX_WHAT)} Showing the last read.</p> : null}
      {!isOpen ? (
        <p className={styles.note} role="status" data-testid="terminal-gex-closed">
          The market is closed. These numbers are from the chain as it stood at the last close; open interest changes once a day.
        </p>
      ) : null}
      <p className={styles.lede} data-testid="terminal-gex-scope">
        {s}{market ? ' (the S&P 500 fund; type a ticker first for a stock, e.g. NVDA GEX)' : ''}, {GEX_DTES[dte].words}, at a price of {price(view.spot)}.
        {' '}<span data-testid="terminal-gex-basis">{GEX_BASES[basis].chip} basis: {gexAssumptionFor(aware)}</span>
      </p>
      {view.flow ? (
        <p className={view.flow.level === 'ok' ? styles.muted : styles.note} role="status" data-testid="terminal-gex-flow" data-level={view.flow.level}>
          {flowCoverageWords(view.flow, s)}
        </p>
      ) : null}
      <div className={styles.toolbar} role="toolbar" aria-label="Gamma exposure controls">
        {chips}
        <PanelColumns table={table} testId="terminal-gex-columns" />
      </div>
      <dl className={styles.fields} data-testid="terminal-gex-summary">
        <div style={{ display: 'contents' }}>
          <dt>Net gamma</dt>
          <dd data-testid="terminal-gex-total"><span className={tone(view.total)}>{signed(view.total)}</span>{view.total == null ? '' : ` (${gammaSide(view.total)})`}</dd>
        </div>
        <div style={{ display: 'contents' }}>
          <dt>{flip && !flip.isFlip ? 'Stand-in level' : 'Gamma flip'}</dt>
          <dd data-testid="terminal-gex-flip">
            {flip ? `${strikeText(flip.strike)}${flip.isFlip ? '' : ' (no sign change was found, so this is a stand-in, not a flip)'}` : 'Not found'}
            {flip?.role === 'danger' ? '; the price is just below it' : ''}
          </dd>
        </div>
        <div style={{ display: 'contents' }}>
          <dt>Call wall</dt>
          <dd data-testid="terminal-gex-call-wall">{view.callWall ? `${strikeText(view.callWall.strike)}, ${wallWords(view.callWall, 'call')}` : wallWords(null, 'call')}</dd>
        </div>
        <div style={{ display: 'contents' }}>
          <dt>Put wall</dt>
          <dd data-testid="terminal-gex-put-wall">{view.putWall ? `${strikeText(view.putWall.strike)}, ${wallWords(view.putWall, 'put')}` : wallWords(null, 'put')}</dd>
        </div>
      </dl>
      {view.truncated ? (
        <p className={styles.note} role="status" data-testid="terminal-gex-truncated">
          The chain was too large to read in full in the time allowed, so these numbers leave some contracts out.
        </p>
      ) : null}
      {view.uncomputable.length || view.partialCount ? (
        <p className={styles.muted} data-testid="terminal-gex-missing">
          {view.uncomputable.length ? `${count(view.uncomputable.length)} ${view.uncomputable.length === 1 ? 'strike' : 'strikes'} came back with no gamma or open interest and ${view.uncomputable.length === 1 ? 'is' : 'are'} not listed (not zero). ` : ''}
          {view.partialCount ? `${count(view.partialCount)} listed ${view.partialCount === 1 ? 'strike was' : 'strikes were'} worked out without some contracts, and say so.` : ''}
        </p>
      ) : null}
      {shown.length ? (
        <div className={styles.tableBox}>
          <table className={styles.table} data-testid="terminal-gex-table"
            aria-label={`Gamma exposure by strike for ${s}, ${shown.length} strikes, ${table.sort ? `sorted by ${table.sort.key}` : 'highest strike first'}`}>
            <PanelTableHead testId="terminal-gex" table={table} />
            <tbody>{shown.map((r) => <Row key={r.key} r={r} max={max} shows={table.shows} />)}</tbody>
          </table>
        </div>
      ) : (
        <PanelState kind="empty" compact role="status" testId="terminal-gex-none" title={`No strike of ${s} carries gamma in this window.`} />
      )}
      {!showAll && near.length && near.length < view.rows.length ? (
        <p className={styles.muted} role="status" data-testid="terminal-gex-cut">
          Showing the {count(near.length)} strikes within {GEX_NEAR_PCT}% of the price, of {count(view.rows.length)} the server sent.{' '}
          <button type="button" className={styles.linkBtn} onClick={() => setShowAll(true)} data-testid="terminal-gex-more">Show every strike</button>
        </p>
      ) : null}
      <p className={styles.muted} data-testid="terminal-gex-method">
        Gamma exposure is worked out by UCT from the Massive options chain: each contract&apos;s gamma times its open
        interest, in dollars per 1% move in the stock, calls positive and puts negative.{' '}
        {aware
          ? <>Trade-aware: {gexAssumptionFor(true)} Each contract&apos;s count is scaled by the customers&apos; net bought or
            sold contracts over its open interest, estimated from the options flow tape (the dealer positioning UCT keeps),
            so a call customers mostly sold can count against the ceiling; a contract with no estimate is counted the naive
            way. The walls are the strikes with the largest gamma either way.</>
          : <>{gexAssumptionFor(false)} That is the usual convention, and it can be wrong for a stock where traders mostly
            sell options; Trade-aware signs each strike from bought and sold flow instead.</>}
        {' '}The server reads
        strikes within 15% of the price and picks the walls from strikes within {view.wallBandPct ?? 15}% of it. The
        flip is where the running total of gamma changes sign. A word and a sign (+/-) mark every number, so color is
        never the only signal. This is a reading of positioning, not a forecast or a recommendation.
        {read.receivedAt && clock(read.receivedAt) ? ` Read at ${clock(read.receivedAt)}.` : ''}
      </p>
      <p className={styles.muted} data-testid="terminal-gex-links">
        <FullPage sym={s} />{' '}
        Also for {s}:{' '}
        <PanelCommand cmd={`${s} LVL`} label={`Key levels (LVL) for ${s}`}>Key levels (LVL)</PanelCommand>,{' '}
        <PanelCommand cmd={`${s} DP`} label={`Dark pool prints (DP) for ${s}`}>Dark pool prints (DP)</PanelCommand>
      </p>
    </>
  ))
}

export default function GexPanel({ sym, dte, basis }) {
  const code = useInTerminalPanel()?.code || GEX_CODE
  const typed = String(sym || '').trim().toUpperCase()
  const s = typed || GEX_MARKET_SYM
  // Keyed by ticker: a new ticker is a new read, so one stock's strikes are never drawn under another's name.
  return <GexBody key={s} sym={s} code={code} dte={dte} basis={basis} market={!typed} />
}
