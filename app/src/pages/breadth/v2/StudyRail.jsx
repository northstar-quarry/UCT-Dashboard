import { useState } from 'react'
import Input from '../../../components/ui/Input'
import { RARE_SIGNALS } from './signalMarkers'
import styles from './LabRail.module.css'

const norm = s => String(s ?? '').toLowerCase()

/**
 * ⭐ THE STUDY PANEL (owner 2026-12-04, Charts "command center" A + B's rail). The chart owns the whole tab; this panel
 * opens from "+ Add study" beside it and closes back to a full-width chart. Three lists, each a control on the ONE chart:
 *   - On the chart: every drawn series — the square shows/hides it, × takes it off;
 *   - Add to the chart: the whole metric library by group (search finds across groups);
 *   - Signals: mark every firing on the chart (rare ones first, the rest on request).
 * ⚰️ Not the 12-02 library rail (views / studies tiles) — the owner retired that; this one only edits what is drawn.
 */
export default function StudyRail({
  items = [], hidden = new Set(), onToggleHidden, onRemove,
  groups = [], selected = [], full = false, maxKeys, onAdd,
  signals = [], picked = new Set(), onToggleSignal, onOpenSignal, openSignal = null, loading = false,
  onClose,
}) {
  const [q, setQ] = useState('')
  const [open, setOpen] = useState({})
  const [moreOpen, setMoreOpen] = useState(false)
  const query = norm(q).trim()
  const hit = (...parts) => !query || parts.some(p => norm(p).includes(query))

  const shownItems = items.filter(i => hit(i.label))
  const shownGroups = groups
    .map(g => ({ ...g, metrics: g.metrics.filter(m => !selected.includes(m.key) && hit(m.label, g.group)) }))
    .filter(g => g.metrics.length)
  const matching = signals.filter(s => hit(s.label, s.what, s.definition))
  const isRare = s => RARE_SIGNALS.includes(s.key)
  const rare = matching.filter(s => isRare(s) || picked.has(s.key))
  const frequent = matching.filter(s => !isRare(s) && !picked.has(s.key))
  const shownSignals = query || moreOpen ? [...rare, ...frequent] : rare
  const nothing = query && !shownItems.length && !shownGroups.length && !shownSignals.length
  const removable = items.filter(i => !i.price).length > 1

  return (
    <aside className={`${styles.rail} ${styles.railIn}`} aria-label="Studies" data-testid="study-rail">
      <div className={styles.head}>
        <label className={styles.find}>
          <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
          <Input type="text" value={q} onChange={e => setQ(e.target.value)} placeholder="Find a series or signal"
                 aria-label="Find a series or signal" data-testid="study-rail-find" />
        </label>
        <button type="button" className={styles.close} onClick={onClose} aria-label="Close studies" title="Close studies"
                data-testid="study-rail-close">
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
      </div>

      {nothing && <p className={styles.empty}>Nothing matches “{q.trim()}”.</p>}

      {shownItems.length > 0 && (
        <section className={styles.section} aria-label="On the chart">
          <div className={styles.label}>On the chart</div>
          {shownItems.map(i => {
            const on = !hidden.has(i.key)
            return (
              <div key={i.key} className={styles.sigRow} data-testid={`study-on-${i.key}`}>
                <button type="button" role="checkbox" aria-checked={on} className={styles.sq} data-on={on || undefined}
                        aria-label={`Show ${i.label}`} onClick={() => onToggleHidden?.(i.key)}>
                  {on ? '✓' : ''}
                </button>
                <span className={styles.swatch} style={{ background: i.colour }} aria-hidden="true" />
                <span className={`${styles.name} ${styles.itemName}`} data-off={on ? undefined : true}>{i.label}</span>
                {(i.price || removable) && (
                  <button type="button" className={styles.rowX} aria-label={`Remove ${i.label}`} title="Remove"
                          onClick={() => onRemove?.(i.key)}>×</button>
                )}
              </div>
            )
          })}
        </section>
      )}

      {shownGroups.length > 0 && (
        <section className={styles.section} aria-label="Add to the chart">
          <div className={styles.label}>
            Add to the chart
            {full && <span className={styles.labelNote}> · {maxKeys} at most, remove one first</span>}
          </div>
          {shownGroups.map(g => {
            const expanded = Boolean(query) || Boolean(open[g.group])
            return (
              <div key={g.group}>
                <button type="button" className={styles.row} aria-expanded={expanded}
                        onClick={() => setOpen(o => ({ ...o, [g.group]: !o[g.group] }))}
                        data-testid={`study-group-${g.group}`}>
                  <span className={styles.chev} data-open={expanded || undefined} aria-hidden="true">›</span>
                  <span className={styles.name}>{g.group}</span>
                </button>
                {expanded && g.metrics.map(m => (
                  <button key={m.key} type="button" className={`${styles.row} ${styles.addRow}`} disabled={full}
                          onClick={() => onAdd?.(m.key)} data-testid={`study-add-${m.key}`}>
                    <span className={styles.plus} aria-hidden="true">+</span>
                    <span className={styles.name}>{m.label}</span>
                  </button>
                ))}
              </div>
            )
          })}
        </section>
      )}

      {shownSignals.length > 0 && (
        <section className={styles.section} aria-label="Signals on the chart">
          <div className={styles.label}>
            Signals
            {loading && <span className={styles.labelNote}> · scanning…</span>}
          </div>
          {shownSignals.map(s => {
            const on = picked.has(s.key)
            return (
              <div key={s.key} className={styles.sigRow} data-open={openSignal === s.key || undefined} data-testid={`study-signal-${s.key}`}>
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
            <button type="button" className={styles.more} aria-expanded={moreOpen} onClick={() => setMoreOpen(v => !v)}>
              {moreOpen ? 'Fewer signals' : `More signals (${frequent.length})`}
            </button>
          )}
        </section>
      )}
    </aside>
  )
}
