/**
 * Two breadth rail modules (owner 2026-12-02), both from the stored daily rows (breadthFacts.js):
 *   StreaksModule  "Streaks & records": "% above 20-day 11.1% — lowest since Apr 8"; "4th straight session with more
 *                  decliners than advancers". A dot in the breadth direction it reads; nothing when nothing is news.
 *   RegimeModule   "Breadth regime": the last 30 sessions' market phase as a ribbon (hover a cell for its date and
 *                  phase), today's phase and how many sessions it has held, and the phase before it.
 */
import { useMemo } from 'react'
import { fmtShort } from '../signature/sigFormat'
import { breadthFacts, regimeModel } from './breadthFacts'
import styles from './RailModules.module.css'

const sentence = t => (t ? t[0].toUpperCase() + t.slice(1).toLowerCase() : t)

export function StreaksModule({ data, head, open }) {
  const facts = useMemo(() => breadthFacts(data.signalRows ?? []), [data.signalRows])
  return (
    <div>
      {head(facts.length ? null : 'Nothing unusual')}
      {open && (
        facts.length ? (
          <ul className={`${styles.list} ${styles.body}`} data-testid="streaks">
            {facts.map(f => (
              <li key={`${f.kind}-${f.key}`} className={styles.fact} data-testid={`fact-${f.key}`} data-tone={f.tone}>
                <span className={styles.factDot} aria-hidden="true" />
                {f.kind === 'record' ? (
                  <span>
                    <b>{f.label} {f.text}</b>
                    <span className={styles.faint}> — {f.dir === 'low' ? 'lowest' : 'highest'} {f.since ? `since ${fmtShort(f.since)}` : `in ${f.sessions} sessions`}</span>
                  </span>
                ) : (
                  <span>{f.text}</span>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <div className={styles.quiet}>No streak or record of note today.</div>
        )
      )}
    </div>
  )
}

export function RegimeModule({ data, head, open }) {
  const model = useMemo(() => regimeModel(data.signalRows ?? []), [data.signalRows])
  const { cells, now, before } = model
  return (
    <div>
      {head(now ? `Day ${now.days}` : null)}
      {open && (
        cells.length && now ? (
          <div className={styles.body} data-testid="regime">
            {/* (owner 2026-12-02: fewer words) the phase and its day; the run before it is the label's hover */}
            <div className={styles.regimeNow} data-testid="regime-now"
                 title={before ? `After ${before.days} session${before.days === 1 ? '' : 's'} of ${sentence(before.phase)}` : undefined}>
              <span className={styles.swatch} data-tone={now.tone} aria-hidden="true" />
              <b>{sentence(now.phase)}</b>
            </div>
            <div className={styles.ribbon} role="img" aria-label={`Market phase, last ${cells.length} sessions`}>
              {cells.map(c => (
                <span key={c.date} className={styles.cell} data-tone={c.tone} data-live={c.live || undefined}
                      title={`${fmtShort(c.date)} · ${sentence(c.phase) ?? 'No phase'}`} />
              ))}
            </div>
            <div className={styles.ribbonAxis}>
              <span>{fmtShort(cells[0].date)}</span>
              <span>Today</span>
            </div>
          </div>
        ) : (
          <div className={styles.quiet}>No market phase recorded yet.</div>
        )
      )}
    </div>
  )
}
