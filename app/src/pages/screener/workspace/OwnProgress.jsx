// How far the check of a rule in the member's own words is (useOwnRules.js): how many stocks it has read, out of how many.
import css from './Widgets.module.css'

const n = v => v.toLocaleString('en-US')

export default function OwnProgress({ run, what = 'Checked' }) {
  if (run.failed) return <p className={css.checking} role="alert">{run.failed} <button type="button" className={css.again} onClick={run.again}>Try again</button></p>
  const said = run.waiting || (run.of ? `${what} ${n(run.checked)} of ${n(run.of)} stocks${run.found ? `, ${n(run.found)} found so far` : ''}` : 'Getting the prices of every stock')
  return (
    <div className={css.checking}>
      <p>{said}</p>
      <progress aria-label="Stocks checked" max={run.of || 1} value={run.of ? run.checked : 0} />
    </div>
  )
}
