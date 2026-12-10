// CIQ (2026-11-28; ported to v6.11 2026-12-08): Chart IQ's read of one daily chart, compact: `NVDA CIQ`.
//
// GET /api/chart-iq/{SYM}?engine=v6 through the chart's own hook (hooks/useChartIq.useChartIq on the daily timeframe): the
// same SWR key and fetch policy as the chart's Chart IQ toggle, so the panel and the chart share ONE cached read and a
// second look asks the server nothing. One request; no polling (the read changes once a session, and the server caches it).
// What it lists: the one-line read and the now chip, the context strip (leadership facts), the Focus marks (the base, its
// pivot, the trigger, the structure stop, the nearest resistance and support, the near gaps) in the engine's hover words,
// and "The chart's levels" (the plan card) at the member's own risk %. The pure half is chartIqModel.js.
//
// ⛔ SWITCHED OFF IS SAID FROM THE SIGN-IN PAYLOAD (`chartIqEnabled`, the same predicate the route asks,
// chartIqGate.js): while it is false nothing is fetched and the panel says plainly that Chart IQ is not on.
// No `flag:` in the registry, so the code still opens and explains itself (the UNEWS precedent).
// ⛔ EDUCATION ONLY, said at the foot. ⛔ No number is drawn that the engine did not send. ⛔ No odds, no "EP".
//
// WIDTH. Lists that wrap and one two-column definition list. Nothing folds.
import { useContext, useMemo } from 'react'
import { Link } from 'react-router-dom'
import { useSWRConfig } from 'swr'
import { PanelSkeleton, PanelState, panelAsOf, useInTerminalPanel, usePanelFreshness } from '../../../components/terminal'
import { AuthContext } from '../../../context/AuthContext'
import { chartIqAllowed } from '../../../components/chart/chartIq/chartIqGate'
import { useChartIq, useChartIqEngine } from '../../../hooks/useChartIq'
import { chartsLinkPath } from '../../../lib/chartDeepLink'
import { CIQ_CODE, CIQ_SOURCE, CIQ_TF, ciqFailure, ciqRead, ciqUrl, closeWords } from './chartIqModel'
import styles from './marketPanels.module.css'
import own from './seriesLine.module.css'

// one label/value line per plan row (the Terminal's compact read), not a label line over a value line
const PLAN_ROW = { display: 'grid', gridTemplateColumns: 'minmax(84px, 120px) 1fr', columnGap: 10, alignItems: 'baseline' }

function Read({ sym, code, inPanel }) {
  const engine = useChartIqEngine()
  const { data, error, isLoading } = useChartIq(sym, CIQ_TF, true)
  const { mutate } = useSWRConfig()
  const retry = () => mutate(ciqUrl(sym, engine))
  const view = useMemo(() => (data ? ciqRead(data) : null), [data])
  usePanelFreshness(view?.state === 'ok' ? panelAsOf(CIQ_SOURCE, view.asof) : null)
  const wrap = (state, body) => (
    <div className={`${styles.wrap} ${inPanel ? styles.inPanel : ''}`} data-testid="terminal-ciq" data-state={state} data-sym={sym}>{body}</div>
  )
  const chartLink = <Link to={chartsLinkPath({ symbol: sym, tf: 'D' })} data-testid="terminal-ciq-open-chart"
    style={{ color: 'var(--ut-gold, #e3b341)', textDecoration: 'none', fontWeight: 600 }}>Open {sym} on the chart</Link>
  if (!data && (isLoading || !error)) return wrap('loading', <PanelSkeleton label={`Chart IQ is reading ${sym}'s daily chart`} testId="terminal-ciq-loading" />)
  if (!data) {
    const f = ciqFailure(error)
    return wrap(f.state, (
      <PanelState kind={f.kind} role={f.kind === 'empty' ? 'status' : undefined} testId="terminal-ciq-error" title={f.title}
        action={f.retry ? <button type="button" className={styles.chip} onClick={retry}>Retry</button> : null}>
        {f.hint || (f.retry ? `That is not the same as no read. Retry, or run ${sym} ${code} again.` : null)}
      </PanelState>
    ))
  }
  if (view.state === 'other_engine') {
    return wrap('other_engine', (
      <PanelState kind="empty" role="status" testId="terminal-ciq-error" title={`This read is from the ${view.engine || 'older'} engine, kept for an admin comparison.`}>
        The Terminal lists the v6 read. Add ?ciq=v6 to the page address to go back to it.
      </PanelState>
    ))
  }
  if (view.state !== 'ok') {
    return wrap('error', (
      <PanelState kind="error" testId="terminal-ciq-error" title="Chart IQ's read came back in a shape this panel cannot read."
        action={<button type="button" className={styles.chip} onClick={retry}>Retry</button>} />
    ))
  }
  const plan = view.plan
  return wrap('ok', (
    <>
      {error ? <p className={styles.note} role="status" data-testid="terminal-ciq-stale-read">{ciqFailure(error).title} Showing the last read.</p> : null}
      <p className={styles.lede} data-testid="terminal-ciq-asof">{`Read from the ${closeWords(view.asof)}: not today's price action during the session.`}</p>
      {view.readLine ? <p className={own.headline} data-testid="terminal-ciq-read">{view.readLine}</p> : null}
      {view.now ? <p className={styles.muted} data-testid="terminal-ciq-now">{view.now}</p> : null}
      {view.context.length ? (
        <p className={styles.muted} data-testid="terminal-ciq-context">
          {view.context.map((c, k) => <span key={c.key} data-ctx={c.key}>{k ? ' · ' : null}{c.text}</span>)}
        </p>
      ) : null}
      {view.facts && view.facts.length ? (
        <p className={styles.muted} data-testid="terminal-ciq-facts">
          {view.facts.map((c, k) => <span key={c.key} data-fact={c.key}>{k ? ' · ' : null}{c.text}</span>)}
        </p>
      ) : null}

      <section className={own.section} aria-label="Focus marks" data-testid="terminal-ciq-focus">
        <h3 className={own.title}>Focus marks</h3>
        {view.focus.length ? (
          <ul className={own.list}>
            {view.focus.map((m) => (
              <li key={m.key} data-testid="terminal-ciq-mark" data-side={m.side}>
                <b>{m.title}</b>{m.tag ? ` (${m.tag})` : ''}
                {m.note ? <span className={own.sub}>{m.note}</span> : null}
              </li>
            ))}
          </ul>
        ) : <p className={styles.muted} data-testid="terminal-ciq-no-marks">Chart IQ marked nothing near the price on this chart.</p>}
        <p className={styles.muted}>{chartLink} and switch Chart IQ on to see them drawn.</p>
      </section>

      {plan ? (
        <section className={own.section} aria-label={plan.title} data-testid="terminal-ciq-plan">
          <h3 className={own.title}>{plan.title}</h3>
          {plan.none ? <p className={styles.muted} data-testid="terminal-ciq-plan-none">{plan.none}</p> : null}
          {plan.rows.length ? (
            <dl className={own.list}>
              {plan.rows.map((r, i) => (
                <div key={`${r.k}${i}`} data-plan-row={r.k} style={PLAN_ROW}>
                  <dt className={own.sub} style={{ paddingTop: 1 }}>{r.k}</dt>
                  <dd className={own.dd}>
                    {r.v}
                    {r.note ? <span className={own.sub}>{r.note}</span> : null}
                    {r.warn ? <span className={own.sub} data-plan-warn="">{r.warn}</span> : null}
                  </dd>
                </div>
              ))}
            </dl>
          ) : null}
          <p className={styles.muted}>{plan.foot} Your risk per trade is set on the chart's card.</p>
        </section>
      ) : null}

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
