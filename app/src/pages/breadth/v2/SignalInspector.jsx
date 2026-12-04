import styles from './LabRail.module.css'

const fmtDate = iso => {
  const d = new Date(`${iso}T12:00:00`)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}
const signedPct = r => `${r > 0 ? '+' : r < 0 ? '−' : ''}${Math.abs(r * 100).toFixed(1)}%`
const tone = r => (r == null || r === 0 ? undefined : r > 0 ? 'gain' : 'loss')

/**
 * ⭐ RESEARCH LAB · the inspector (owner 2026-12-01, design A): opens on the right when a signal's name or one of its
 * rules on the chart is clicked, and only then. What it is, what it is made of, when it fires, how often in the
 * loaded history, what the S&P did after, and every firing (newest first) — a click zooms the chart to it.
 */
export default function SignalInspector({
  signal, scan = null, loading = false, historyText = '', picked = false, onToggleMark, focusDate = null, onFocus, onClose,
}) {
  if (!signal) return null
  const dates = scan?.dates ?? []
  const newestFirst = [...dates].reverse()
  const last = dates.length ? dates[dates.length - 1] : null
  const forward = (scan?.forward ?? []).filter(f => f.n > 0)

  return (
    <aside className={styles.inspector} aria-label={`${signal.label}: details`} data-testid="lab-inspector">
      <div className={styles.inspHead}>
        <span className={styles.label}>Signal · {signal.family}</span>
        <button type="button" className={styles.close} onClick={onClose} aria-label="Close the details">
          <svg width="12" height="12" viewBox="0 0 10 10" aria-hidden="true">
            <path d="M2 2l6 6M8 2l-6 6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
        </button>
      </div>
      <h3 className={styles.inspTitle}>{signal.label}</h3>
      <p className={styles.inspWhat}>{signal.what}</p>

      <div className={styles.facts}>
        {signal.madeOf && <div className={styles.fact}><span>Made of</span><span>{signal.madeOf}</span></div>}
        <div className={styles.fact}><span>Fires when</span><span>{signal.definition}</span></div>
        <div className={styles.fact} data-testid="lab-insp-count">
          <span>In view</span>
          <span>
            {loading && !scan ? 'Scanning the history…'
              : scan && !scan.measurable ? 'Not measurable in this history'
                : <><b>{dates.length}</b> {dates.length === 1 ? 'time' : 'times'}{last ? ` · last ${fmtDate(last)}` : ''}</>}
          </span>
        </div>
      </div>
      {historyText && <p className={styles.inspNote}>{historyText}</p>}

      {forward.length > 0 && (
        <div className={styles.follow} data-testid="lab-insp-forward">
          <div className={styles.followHead}><span>S&amp;P after a firing</span><span>Avg</span><span>Higher</span></div>
          {forward.map(f => (
            <div key={f.h} className={styles.followRow}>
              <span>{f.label}</span>
              <b data-tone={tone(f.avg)}>{f.avg == null ? '—' : signedPct(f.avg)}</b>
              <span>{f.higher} of {f.n}</span>
            </div>
          ))}
        </div>
      )}

      <button type="button" className={picked ? styles.btnQuiet : styles.btnPrimary} onClick={onToggleMark}
              data-testid="lab-insp-mark">
        {picked ? 'Hide from the chart' : `Mark ${dates.length ? `all ${dates.length}` : 'it'} on the chart`}
      </button>

      {newestFirst.length > 0 && (
        <div className={styles.occur} data-testid="lab-insp-dates">
          <div className={styles.label}>Every firing · newest first</div>
          <ul className={styles.occurList}>
            {newestFirst.map(d => (
              <li key={d}>
                <button type="button" className={styles.occurBtn} data-on={focusDate === d || undefined}
                        onClick={() => onFocus?.(d)}>
                  {fmtDate(d)}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </aside>
  )
}
