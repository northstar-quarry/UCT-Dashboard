// app/src/pages/screener/indicatorScan/ScanResults.jsx
//
// A run's answer: the hits, the misses and the REFUSALS BY NAME. ⛔ A refused symbol is never folded into the
// misses and never left out: every symbol of the universe is in exactly one of the three, and the counts say so.
import { useState } from 'react'
import { hitValueParts } from './builderModel'
import styles from './IndicatorScan.module.css'

/**
 * @param {object} props
 * @param {object} props.combined `scanConditions.combineRuns`'s answer
 * @param {string[]} props.conditionLabels each condition in words (index = condition number - 1)
 * @param {{label: string, kind: string}[]} [props.reads] each condition's output label and rule kind (the hit values)
 * @param {string} [props.universeLabel] where the symbols came from
 * @param {Function} [props.onOpenSymbol] `(sym) => void`
 */
export default function ScanResults({ combined, conditionLabels = [], reads = [], universeLabel, onOpenSymbol }) {
  const [showMisses, setShowMisses] = useState(false)
  const { counts, hits, misses, refused } = combined
  const many = conditionLabels.length > 1
  return (
    <section className={styles.results} aria-labelledby="indicator-scan-results-h" data-testid="scan-results">
      <h3 id="indicator-scan-results-h" className={styles.h3} tabIndex={-1}>Results</h3>
      <p className={styles.summary} data-testid="scan-summary">
        <b>{counts.hits}</b> {counts.hits === 1 ? 'hit' : 'hits'} · <b>{counts.misses}</b> {counts.misses === 1 ? 'miss' : 'misses'}
        {' · '}<b>{counts.refused}</b> refused · of {counts.universe} {counts.universe === 1 ? 'symbol' : 'symbols'}
        {universeLabel ? <> · {universeLabel}</> : null}
      </p>
      <p className={styles.muted}>Judged on each symbol&apos;s newest closed daily bar, at your settings.</p>

      <h4 className={styles.h4}>Hits ({counts.hits})</h4>
      {hits.length === 0 ? (
        <p className={styles.muted} data-testid="scan-no-hits">No symbol met the {many ? 'conditions' : 'condition'}.</p>
      ) : (
        <ul className={styles.hitList} data-testid="scan-hits">
          {hits.map((h) => (
            <li key={h.sym} className={styles.hit}>
              {onOpenSymbol ? (
                <button type="button" className={styles.symBtn} onClick={() => onOpenSymbol(h.sym)}>{h.sym}</button>
              ) : <span className={styles.sym}>{h.sym}</span>}
              <span className={styles.hitValues} data-testid="scan-hit-values">
                {hitValueParts(h.values, reads).map((p, i) => (
                  <span key={i}>{i ? '· ' : ''}<span className={styles.muted}>{p.label}</span> {p.text}</span>
                ))}
              </span>
              {h.t ? <span className={styles.muted}>{h.t}</span> : null}
            </li>
          ))}
        </ul>
      )}

      <h4 className={styles.h4}>Refused ({counts.refused})</h4>
      {refused.length === 0 ? (
        <p className={styles.muted} data-testid="scan-no-refusals">Every symbol was answered.</p>
      ) : (
        <ul className={styles.refusals} data-testid="scan-refusals">
          {refused.map((g) => (
            <li key={g.code} className={styles.refusal} data-refusal={g.code}>
              <p className={styles.refusalHead}>
                <b>{g.title}</b> <code className={styles.code}>{g.code}</code> · {g.symbols.length}
              </p>
              <p className={styles.refusalWhy}>{g.symbols[0].why}</p>
              <ul className={styles.symRow} aria-label={`Symbols refused: ${g.title}`}>
                {g.symbols.map((s) => (
                  <li key={s.sym} title={`${many ? `Condition ${s.cond + 1}: ` : ''}${s.why}`} className={styles.symChip}>
                    {s.sym}{many ? <span className={styles.muted}> · cond {s.cond + 1}</span> : null}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}

      <h4 className={styles.h4}>Misses ({counts.misses})</h4>
      {misses.length === 0 ? (
        <p className={styles.muted}>No misses.</p>
      ) : (
        <>
          <button type="button" className={styles.linkBtn} aria-expanded={showMisses} aria-controls="indicator-scan-misses"
            onClick={() => setShowMisses((v) => !v)}>
            {showMisses ? 'Hide the misses' : `Show the ${misses.length} misses`}
          </button>
          {showMisses && (
            <ul id="indicator-scan-misses" className={styles.symRow} data-testid="scan-misses">
              {misses.map((s) => <li key={s} className={styles.symChip}>{s}</li>)}
            </ul>
          )}
        </>
      )}
    </section>
  )
}
