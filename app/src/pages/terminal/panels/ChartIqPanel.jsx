// CIQ (2026-11-28): Chart IQ's read of one daily chart, as lists: `NVDA CIQ`.
//
// GET /api/chart-iq/{SYM} (api/routers/chart_iq.py), through the terminal's one reader (marketRead.js). The
// same answer the chart's Chart IQ toggle draws: the thesis, what is setting up (trigger and stop), the price
// levels highest first (support, resistance, zones, base buy points), the read box, the newest key candles,
// cycle stages, buy days and unfilled gaps, the context and market lines. The pure half is chartIqModel.js.
//
// ⛔ SWITCHED OFF IS SAID FROM THE SIGN-IN PAYLOAD (`chartIqEnabled`, the same predicate the route asks,
// chartIqGate.js): while it is false nothing is fetched and the panel says plainly that Chart IQ is not on.
// No `flag:` in the registry, so the code still opens and explains itself (the UNEWS precedent).
// ⛔ EDUCATION ONLY, said at the foot. ⛔ No number is drawn that the engine did not send.
//
// WIDTH. Lists that wrap and one two-column table (level, price). Nothing folds.
import { useContext, useMemo } from 'react'
import { Link } from 'react-router-dom'
import { PanelSkeleton, PanelState, panelAsOf, useInTerminalPanel, usePanelFreshness } from '../../../components/terminal'
import { AuthContext } from '../../../context/AuthContext'
import { chartIqAllowed } from '../../../components/chart/chartIq/chartIqGate'
import { chartsLinkPath } from '../../../lib/chartDeepLink'
import { useMarketRead } from './marketRead'
import { CIQ_CODE, CIQ_SOURCE, ciqFailure, ciqRead, ciqUrl, closeWords } from './chartIqModel'
import styles from './marketPanels.module.css'
import own from './seriesLine.module.css'

const POLL_MS = 15 * 60 * 1000

function Read({ sym, code, inPanel }) {
  const read = useMarketRead(ciqUrl(sym), { refreshInterval: POLL_MS })
  const view = useMemo(() => (read.body ? ciqRead(read.body) : null), [read.body])
  usePanelFreshness(view?.state === 'ok' ? panelAsOf(CIQ_SOURCE, view.asof) : null)
  const wrap = (state, body) => (
    <div className={`${styles.wrap} ${inPanel ? styles.inPanel : ''}`} data-testid="terminal-ciq" data-state={state} data-sym={sym}>{body}</div>
  )
  if (read.loading) return wrap('loading', <PanelSkeleton label={`Chart IQ is reading ${sym}'s daily chart`} testId="terminal-ciq-loading" />)
  if (!read.body) {
    const f = ciqFailure(read.error)
    return wrap(f.state, (
      <PanelState kind={f.kind} role={f.kind === 'empty' ? 'status' : undefined} testId="terminal-ciq-error" title={f.title}
        action={f.retry ? <button type="button" className={styles.chip} onClick={read.retry}>Retry</button> : null}>
        {f.hint || (f.retry ? `That is not the same as no read. Retry, or run ${sym} ${code} again.` : null)}
      </PanelState>
    ))
  }
  if (view.state !== 'ok') {
    return wrap('error', (
      <PanelState kind="error" testId="terminal-ciq-error" title="Chart IQ's read came back in a shape this panel cannot read."
        action={<button type="button" className={styles.chip} onClick={read.retry}>Retry</button>} />
    ))
  }
  return wrap('ok', (
    <>
      {read.error ? <p className={styles.note} role="status" data-testid="terminal-ciq-stale-read">{ciqFailure(read.error).title} Showing the last read.</p> : null}
      <p className={styles.lede} data-testid="terminal-ciq-asof">{`Read from the ${closeWords(view.asof)}: not today's price action during the session.`}</p>
      {view.thesis ? <p className={own.headline} data-testid="terminal-ciq-thesis">{view.thesis}</p> : null}

      <section className={own.section} aria-label="Setting up" data-testid="terminal-ciq-watches">
        <h3 className={own.title}>Setting up (not a buy until it triggers)</h3>
        {view.watches.length ? (
          <ul className={own.list}>
            {view.watches.map((w) => (
              <li key={w.key} data-testid="terminal-ciq-watch">
                <b>{w.kind}</b>{w.text ? `: ${w.text}` : ''}
                <span className={own.sub}>{[w.trigger && `trigger ${w.trigger}`, w.stop && `stop ${w.stop}`, w.risk, w.atr].filter(Boolean).join(' · ')}</span>
              </li>
            ))}
          </ul>
        ) : <p className={styles.muted} data-testid="terminal-ciq-no-watch">Nothing is setting up on this chart today.</p>}
      </section>

      <section className={own.section} aria-label="Price levels" data-testid="terminal-ciq-levels-box">
        <h3 className={own.title}>Price levels</h3>
        {view.levels.length ? (
          <div className={styles.tableBox}>
            <table className={styles.table} data-testid="terminal-ciq-levels" aria-label={`Chart IQ price levels for ${sym}, highest first`}>
              <thead>
                <tr>
                  <th scope="col" className={styles.wrapCell}>Level</th>
                  <th scope="col">Price</th>
                </tr>
              </thead>
              <tbody>
                {view.levels.map((l) => (
                  <tr key={l.key} data-testid="terminal-ciq-level" data-side={l.side}>
                    <td className={styles.wrapCell}>{l.what}{l.note ? <span className={own.sub}>{l.note}</span> : null}</td>
                    <td>{l.priceText}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className={styles.muted} data-testid="terminal-ciq-no-levels">Chart IQ marked no price levels on this chart.</p>}
        {view.trendlines ? (
          <p className={styles.muted} data-testid="terminal-ciq-trendlines">
            {`${view.trendlines} ${view.trendlines === 1 ? 'trendline is' : 'trendlines are'} drawn on the chart (a sloped line has no single price). `}
            <Link to={chartsLinkPath({ symbol: sym, tf: 'D' })} data-testid="terminal-ciq-open-chart">Open {sym} on the chart</Link> and switch Chart IQ on to see them.
          </p>
        ) : null}
      </section>

      {view.card.length ? (
        <section className={own.section} aria-label="The read" data-testid="terminal-ciq-card">
          <h3 className={own.title}>The read</h3>
          <dl className={own.list}>
            {view.card.map((c) => (
              <div key={c.k}><dt className={own.sub}>{c.k}</dt><dd className={own.dd}>{c.v}</dd></div>
            ))}
          </dl>
        </section>
      ) : null}

      {view.events.length ? (
        <section className={own.section} aria-label="Recent events" data-testid="terminal-ciq-events">
          <h3 className={own.title}>Recent events</h3>
          <ul className={own.list}>
            {view.events.map((e, i) => (
              <li key={`${e.d} ${e.what} ${i}`} data-testid="terminal-ciq-event">
                {`${e.d}: ${e.what}, ${e.name}`}
                {e.note ? <span className={own.sub}>{e.note}</span> : null}
              </li>
            ))}
          </ul>
          {view.more ? <p className={styles.muted}>{`${view.more} older ${view.more === 1 ? 'event is' : 'events are'} not listed.`}</p> : null}
        </section>
      ) : null}

      {view.context ? <p className={styles.muted} data-testid="terminal-ciq-context">{view.context}</p> : null}
      {view.market ? <p className={styles.muted} data-testid="terminal-ciq-market">{`Market: ${view.market}`}</p> : null}
      <div className={own.footer} data-testid="terminal-ciq-footer">
        <p>{`Source: ${CIQ_SOURCE}, read as of ${view.asof}. Automated pattern recognition for education only: not investment advice and not a recommendation to buy or sell.`}</p>
      </div>
    </>
  ))
}

export default function ChartIqPanel({ sym }) {
  const inPanel = useInTerminalPanel()
  const code = inPanel?.code || CIQ_CODE
  const auth = useContext(AuthContext)
  const s = String(sym || '').trim().toUpperCase()
  if (!s) {
    return <PanelState kind="input" testId="terminal-ciq-needs-ticker" title={`${code} needs a stock.`}>Type it first, like NVDA {code}.</PanelState>
  }
  if (auth?.loading) return <PanelSkeleton label="Checking your account" testId="terminal-ciq-loading" />
  if (!chartIqAllowed(auth)) {
    return (
      <div className={`${styles.wrap} ${inPanel ? styles.inPanel : ''}`} data-testid="terminal-ciq" data-state="off" data-sym={s}>
        <PanelState kind="locked" testId="terminal-ciq-off" title="Chart IQ is not switched on for your account yet.">
          Chart IQ reads a daily chart for its levels, bases, trendlines and what is setting up. It is built and being reviewed
          on the server, and is not open to members yet. Nothing is wrong with your account.
        </PanelState>
      </div>
    )
  }
  return <Read key={s} sym={s} code={code} inPanel={inPanel} />
}
