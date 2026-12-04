import { useState } from 'react'
import Input from '../../../components/ui/Input'
import { RARE_SIGNALS } from './signalMarkers'
import { headlineValue } from './questions'
import styles from './LabRail.module.css'

const norm = s => String(s ?? '').toLowerCase()

/** A view card's sparkline: the lead series' last year, scaled to its own range (null = no line yet). */
function Spark({ values }) {
  const pts = (values ?? []).map((v, i) => [i, v]).filter(([, v]) => typeof v === 'number' && Number.isFinite(v))
  if (pts.length < 2) return <span className={styles.sparkEmpty} aria-hidden="true" />
  let lo = Infinity, hi = -Infinity
  for (const [, v] of pts) { if (v < lo) lo = v; if (v > hi) hi = v }
  const span = hi - lo || 1
  const n = (values.length - 1) || 1
  const d = pts.map(([i, v], k) => `${k ? 'L' : 'M'}${((i / n) * 100).toFixed(1)},${(24 - ((v - lo) / span) * 22 - 1).toFixed(1)}`).join('')
  const [lx, lv] = pts[pts.length - 1]
  return (
    <svg className={styles.spark} viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true">
      <path d={d} vectorEffect="non-scaling-stroke" />
      <circle cx={(lx / n) * 100} cy={24 - ((lv - lo) / span) * 22 - 1} r="1.6" />
    </svg>
  )
}

/** The studies' tile icons: line glyphs in the text colour. */
const STUDY_ICON = {
  clock: <><circle cx="10" cy="10" r="6.5" /><path d="M10 6v4l2.5 2" /></>,
  divergence: <><path d="M3 13l5-4 3 2 6-6" /><path d="M3 7l5 3 3-1 6 5" opacity=".55" /></>,
  rotation: <><path d="M15.5 8a6 6 0 0 0-10.6-2" /><path d="M4.5 12a6 6 0 0 0 10.6 2" /><path d="M5 3v3h3M15 17v-3h-3" /></>,
  ribbon: <><rect x="3" y="4" width="14" height="3" rx="1" /><rect x="3" y="8.5" width="14" height="3" rx="1" opacity=".7" /><rect x="3" y="13" width="14" height="3" rx="1" opacity=".45" /></>,
}

/**
 * ⭐ RESEARCH LAB · the library rail (owner 2026-12-01, design A; revamped 2026-12-02: "I don't like this whole feature
 * here of questions and studies … revamp this left side to look a little better"). A search over everything, then:
 *   - Views: one card per view — its short name, a sparkline of its lead series over the last year and today's value;
 *     the current one raised, with the gold ✓ (the question it answers is the card's hover hint);
 *   - Studies: a 2 × 2 grid of icon tiles;
 *   - Signals on the chart (a soft square marks every firing; the name opens its story) and My views (saved views).
 * Nothing here draws the chart; every control calls back into the Charts tab.
 */
export default function LabRail({
  questions = [], activeQuestion = null, onQuestion, thumbs = null,
  studies = [], activeStudy = null, onStudy,
  signals = [], picked = new Set(), onToggleSignal, onOpenSignal, openSignal = null, loading = false,
  views = [], onApplyView, onClose,
}) {
  const [q, setQ] = useState('')
  const [moreOpen, setMoreOpen] = useState(false)
  const query = norm(q).trim()
  const hit = (...parts) => !query || parts.some(p => norm(p).includes(query))
  const shownQuestions = questions.filter(x => hit(x.name, x.question, x.hint))
  const shownStudies = studies.filter(s => hit(s.label, s.hint))
  const matching = signals.filter(s => hit(s.label, s.what, s.definition))
  // rare signals always; the frequent ones only when opened, searched for, or already marked
  const isRare = s => RARE_SIGNALS.includes(s.key)
  const rare = matching.filter(s => isRare(s) || picked.has(s.key))
  const frequent = matching.filter(s => !isRare(s) && !picked.has(s.key))
  const shownSignals = query || moreOpen ? [...rare, ...frequent] : rare
  const shownViews = views.filter(v => hit(v.name))
  const nothing = query && !shownQuestions.length && !shownStudies.length && !shownSignals.length && !shownViews.length

  return (
    <aside className={styles.rail} aria-label="Research library" data-testid="lab-rail">
      <div className={styles.head}>
        <label className={styles.find}>
          <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
          <Input type="text" value={q} onChange={e => setQ(e.target.value)} placeholder="Find a signal or study"
                 aria-label="Find a signal or study" />
        </label>
        <button type="button" className={styles.close} onClick={onClose} aria-label="Hide the library" title="Hide the library">
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M10 3L5 8l5 5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>

      {nothing && <p className={styles.empty}>Nothing matches “{q.trim()}”.</p>}

      {shownQuestions.length > 0 && (
        <section className={styles.section} aria-label="Views">
          <div className={styles.label}>Views</div>
          <div className={styles.cards}>
            {shownQuestions.map(x => {
              const on = activeQuestion === x.id
              const vals = thumbs?.[x.lead] ?? null
              let last = null
              for (let i = (vals?.length ?? 0) - 1; i >= 0; i--) { if (typeof vals[i] === 'number' && Number.isFinite(vals[i])) { last = vals[i]; break } }
              return (
                <button key={x.id} type="button" className={styles.card} data-on={on || undefined}
                        aria-current={on ? 'true' : undefined} title={`${x.question} ${x.hint}`}
                        data-testid={`lab-question-${x.id}`} onClick={() => onQuestion?.(x)}>
                  <span className={styles.cardTop}>
                    <span className={styles.cardName}>{x.name}</span>
                    {on && <span className={styles.check} aria-hidden="true">✓</span>}
                  </span>
                  <span className={styles.cardBottom}>
                    <Spark values={vals} />
                    <span className={styles.cardValue}>{last === null ? '' : headlineValue(x.lead, last)}</span>
                  </span>
                </button>
              )
            })}
          </div>
        </section>
      )}

      {shownStudies.length > 0 && (
        <section className={styles.section} aria-label="Studies">
          <div className={styles.label}>Studies</div>
          <div className={styles.tiles}>
            {shownStudies.map(st => {
              const on = activeStudy === st.id
              return (
                <button key={st.id} type="button" className={styles.tile} data-on={on || undefined}
                        aria-current={on ? 'true' : undefined} title={st.hint} data-testid={`lab-study-${st.id}`}
                        onClick={() => onStudy?.(on ? null : st.id)}>
                  <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" className={styles.tileIcon}>
                    {STUDY_ICON[st.id] ?? <circle cx="10" cy="10" r="6" />}
                  </svg>
                  <span className={styles.tileName}>{st.label}</span>
                </button>
              )
            })}
          </div>
        </section>
      )}

      {shownSignals.length > 0 && (
        <section className={styles.section} aria-label="Signals on the chart">
          <div className={styles.label}>
            Signals on the chart
            {loading && <span className={styles.labelNote}> · scanning…</span>}
          </div>
          {shownSignals.map(s => {
            const on = picked.has(s.key)
            return (
              <div key={s.key} className={styles.sigRow} data-open={openSignal === s.key || undefined} data-testid={`lab-signal-${s.key}`}>
                <button type="button" role="checkbox" aria-checked={on} className={styles.sq} data-on={on || undefined}
                        aria-label={`Mark ${s.label} on the chart`} onClick={() => onToggleSignal?.(s.key)}>
                  {on ? '✓' : ''}
                </button>
                <button type="button" className={styles.sigName} onClick={() => onOpenSignal?.(s.key)}
                        aria-label={`${s.label}: what it is and every firing`}>
                  <span className={styles.name}>{s.label}</span>
                  <span className={styles.count}>
                    {s.count == null ? '' : s.measurable === false ? '—' : s.count}
                  </span>
                </button>
              </div>
            )
          })}
          {!query && frequent.length > 0 && (
            <button type="button" className={styles.more} aria-expanded={moreOpen} onClick={() => setMoreOpen(v => !v)}
                    data-testid="lab-more-signals">
              {moreOpen ? 'Fewer signals' : `More signals (${frequent.length})`}
            </button>
          )}
        </section>
      )}

      {shownViews.length > 0 && (
        <section className={styles.section} aria-label="My views">
          <div className={styles.label}>My views</div>
          {shownViews.map(v => (
            <button key={v.name} type="button" className={styles.row} onClick={() => onApplyView?.(v)}>
              <span className={styles.name}>{v.name}</span>
            </button>
          ))}
        </section>
      )}
    </aside>
  )
}
