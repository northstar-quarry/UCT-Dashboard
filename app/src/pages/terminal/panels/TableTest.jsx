// TABLE's "Test it": what the stocks that joined this table did next, every week since 2006, against every other stock that
// day. The study is the server's (api/services/table_test.py); this asks for it, waits, and shows it in the table's place.
//
// WIDTH. The numbers for the picked horizon only, so a table is at most six columns; the last two leave on a phone.
import { useState } from 'react'
import { PanelState, PanelSymbol } from '../../../components/terminal'
import { dayWords } from './seriesLineModel'
import { HORIZON_WORDS, count, headline, pct, points, readTest, share, signOf, testSpecOf } from './tableTestModel'
import useTableTest from './useTableTest'
import styles from './marketPanels.module.css'
import own from './buildTable.module.css'

const tone = (v) => styles[signOf(v)] || undefined

function Rates({ title, first, rows, at, testId }) {
  if (!rows.length) return null
  return (
    <section aria-label={title}>
      <h3 className={own.head}>{title}</h3>
      <div className={styles.tableBox}>
        <table className={styles.table} data-testid={testId} aria-label={title}>
          <thead><tr><th scope="col">{first}</th><th scope="col">Joined</th><th scope="col">Rose</th><th scope="col">Average</th><th scope="col">Against the rest</th>
            <th scope="col" className={styles.phoneHide}>Middle one</th></tr></thead>
          <tbody>
            {rows.map((r) => {
              const h = r.h[at]
              return (
                <tr key={r.key}>
                  <th scope="row">{r.label}</th><td>{count(r.signals)}</td>
                  {!h || h.few ? <td colSpan={4} className={styles.muted}>Too few to say ({count(h?.n)})</td> : (
                    <>
                      <td>{share(h.up)}</td><td className={tone(h.avg)}>{pct(h.avg)}</td><td className={tone(h.edge)}>{points(h.edge)}</td>
                      <td className={`${styles.phoneHide} ${tone(h.median) || ''}`}>{pct(h.median)}</td>
                    </>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function Answer({ test, builtAt }) {
  const [at, setAt] = useState(1)
  const h = test.all[at]
  return (
    <>
      <p className={own.lead} data-testid="terminal-table-test-headline">{headline(test, at)}</p>
      {test.signals ? (
        <>
          <div className={styles.group} role="group" aria-label="How long after">
            {test.horizons.map((d, i) => <button key={d} type="button" className={styles.chip} aria-pressed={i === at} onClick={() => setAt(i)}>{HORIZON_WORDS[d] || `${d} days`}</button>)}
          </div>
          {h && !h.few ? <p className={styles.lede}>{`The middle one: ${pct(h.median)}. One in ten did better than ${pct(h.best)}, one in ten worse than ${pct(h.worst)}. ${share(h.beat)} beat that day's average stock, which moved ${pct(h.base)}.`}</p> : null}
          <Rates title="By market" first="S&P 500 was" rows={test.phases} at={at} testId="terminal-table-test-phases" />
          <Rates title="By year" first="Year" rows={test.years} at={at} testId="terminal-table-test-years" />
          <section aria-label="The latest to join">
            <h3 className={own.head}>The latest to join</h3>
            <div className={styles.tableBox}>
              <table className={styles.table} data-testid="terminal-table-test-recent" aria-label="The latest to join">
                <thead><tr><th scope="col">Stock</th><th scope="col">Week of</th>{test.horizons.map((d) => <th key={d} scope="col">{HORIZON_WORDS[d] || d}</th>)}</tr></thead>
                <tbody>
                  {test.recent.map((r) => (
                    <tr key={`${r.symbol} ${r.day}`}><th scope="row"><PanelSymbol sym={r.symbol} /></th><td>{dayWords(r.day)}</td>
                      {r.h.map((v, i) => <td key={test.horizons[i]} className={tone(v)}>{v == null ? 'open' : pct(v)}</td>)}</tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : null}
      <ul className={own.notes}>{test.notes.map((n) => <li key={n}>{n}</li>)}</ul>
      {builtAt ? <p className={styles.muted}>Worked out {dayWords(new Date(builtAt * 1000).toISOString().slice(0, 10))}. It is worked out again when you ask a week later.</p> : null}
    </>
  )
}

export default function TableTest({ table }) {
  const { got, error, retry } = useTableTest(testSpecOf(table))
  const test = got?.answer ? readTest(got.answer) : null
  const again = <button type="button" className={styles.chip} onClick={retry}>Try again</button>
  if (error) {
    return <PanelState kind={error.said ? 'locked' : 'error'} testId="terminal-table-test-error" title={error.said || 'The test could not be started just now.'} action={error.said ? null : again} />
  }
  if (got?.state === 'failed' || (got?.state === 'done' && !test)) {
    return <PanelState kind="error" testId="terminal-table-test-error" title={got.reason || 'The answer came back in a shape this panel cannot read.'} action={again} />
  }
  const share01 = Math.round((got?.done || 0) * 100)
  const working = !got || got.state !== 'done'
  return (
    <div className={own.test} data-testid="terminal-table-test" data-state={got?.state || 'asking'}>
      {working ? (
        <div role="status">
          <p className={own.lead}>{got?.state === 'running' ? `Checking every week since 2006: ${share01}% done.` : 'Your test is next in line.'}</p>
          <p className={styles.lede}>This usually takes a few minutes. You can leave and come back: it keeps going.</p>
          <progress className={own.bar} max={100} value={share01} aria-label="How far the test is" />
        </div>
      ) : null}
      {test ? <>{working ? <p className={styles.lede}>Until then, last time&apos;s answer:</p> : null}<Answer test={test} builtAt={got.built_at} /></> : null}
    </div>
  )
}
