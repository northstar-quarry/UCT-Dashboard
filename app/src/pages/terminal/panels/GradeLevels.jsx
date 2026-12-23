// The chart's own levels inside GRADE: Chart IQ's plan (the same cached read CIQ and the chart use) and the checks it
// passes. Separate from GradePanel so the verdict never waits for it: a first Chart IQ read can take several seconds.
import { useContext, useMemo } from 'react'
import { useSWRConfig } from 'swr'
import { AuthContext } from '../../../context/AuthContext'
import { chartIqAllowed } from '../../../components/chart/chartIq/chartIqGate'
import { useChartIq, useChartIqEngine } from '../../../hooks/useChartIq'
import { CIQ_TF, ciqFailure, ciqRead, ciqUrl, closeWords } from './chartIqModel'
import { CHECK_WORD, gradeChecks } from './gradeModel'
import styles from '../TerminalShell.module.css'
import own from './seriesLine.module.css'

const INK = { pass: 'var(--success-ink)', fail: 'var(--danger-ink)' }
const ROW = { display: 'grid', gridTemplateColumns: 'minmax(84px, 120px) 1fr', columnGap: 10, alignItems: 'baseline' }

function Levels({ sym, regime }) {
  const engine = useChartIqEngine()
  const { data, error } = useChartIq(sym, CIQ_TF, true)
  const { mutate } = useSWRConfig()
  const view = useMemo(() => (data ? ciqRead(data) : null), [data])
  const checked = useMemo(() => (data ? gradeChecks(data, regime) : null), [data, regime])
  if (!data && !error) {
    return <p className={styles.helpRule} role="status" data-testid="terminal-grade-levels-loading">Reading the chart. A first read can take up to 25 seconds.</p>
  }
  if (!data) {
    const f = ciqFailure(error)
    return (
      <p className={styles.helpRule} role="status" data-testid="terminal-grade-levels-error">
        {f.title}{f.retry ? <>{' '}<button type="button" onClick={() => mutate(ciqUrl(sym, engine))}>Retry</button></> : null}
      </p>
    )
  }
  const plan = view?.state === 'ok' ? view.plan : null
  if (!plan || !checked) return <p className={styles.helpRule} data-testid="terminal-grade-levels-none">Chart IQ sent no levels for {sym}.</p>
  return (
    <>
      <p className={styles.helpRule} data-testid="terminal-grade-checks-count">
        {checked.passed} of {checked.total} checks pass, from the {closeWords(view.asof)}.
      </p>
      <ul className={styles.helpRule} style={{ listStyle: 'none', margin: 0, padding: 0 }} data-testid="terminal-grade-checks">
        {checked.checks.map((c) => (
          <li key={c.key} data-check={c.key} data-state={c.state}>
            <strong style={{ color: INK[c.state] }}>{CHECK_WORD[c.state]}</strong>{': '}{c.text}
          </li>
        ))}
      </ul>
      {plan.none ? <p className={styles.helpRule} data-testid="terminal-grade-plan-none">Why: {plan.none}.</p> : null}
      {plan.rows.length ? (
        <dl className={own.list} style={{ margin: 0, padding: 0 }} data-testid="terminal-grade-plan">
          {plan.rows.map((r, i) => (
            <div key={`${r.k}${i}`} style={ROW}>
              <dt className={own.sub}>{r.k}</dt>
              <dd className={own.dd}>{r.v}{r.note ? <span className={own.sub}>{r.note}</span> : null}{r.warn ? <span className={own.sub}>{r.warn}</span> : null}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      <p className={styles.helpScope}>
        Worked out by Chart IQ from {sym}&apos;s own daily bars. The checks never change Compass&apos;s verdict. Education only, not advice.
      </p>
    </>
  )
}

export default function GradeLevels({ sym, regime }) {
  const auth = useContext(AuthContext)
  if (!chartIqAllowed(auth)) return null
  return (
    <section aria-label="The chart's own levels" data-testid="terminal-grade-levels">
      <h3 className={styles.helpGroup}>The chart&apos;s own levels</h3>
      <Levels sym={sym} regime={regime} />
    </section>
  )
}
