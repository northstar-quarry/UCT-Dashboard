/**
 * ⭐ Charts tab · the one toolbar row (UCT Signature, owner 2026-11-30). Replaces the four
 * rows of pills (presets, studies, six category dropdowns, range + toggles) with:
 *   left  = Chart ▾ (presets and studies in one grouped menu) · Series ▾ (the six groups)
 *   right = range as underline tabs · Display ▾ (soft squares) · table button
 *
 * The menus stay MOUNTED while closed (`hidden`), so their state and test ids live on and
 * opening is instant. Built from the Breadth kit (../signature); gold appears only as the
 * range underline.
 */
import { Fragment, useCallback, useEffect, useId, useRef, useState } from 'react'
import Input from '../../../components/ui/Input'
import { guardEscape } from '../escapeGuard'
import { sig, Chevron } from '../signature/sigKit'
import { registerShortcuts } from '../../command/shortcutRegistry'
import Checkbox from '../../../components/ui/Checkbox'
import styles from './BreadthChartsV2.module.css'

/** A soft button that opens a Signature popover. `children` may be `(close) => …`. */
export function Popover({ label, ariaLabel, title, align = 'left', testId, panelClassName = '', className = '', children }) {
  const [open, setOpen] = useState(false)
  const wrap = useRef(null)
  const btn = useRef(null)
  const id = useId()
  const close = useCallback(() => setOpen(false), [])
  useEffect(() => {
    if (!open) return undefined
    const onDown = (e) => { if (!wrap.current?.contains(e.target)) setOpen(false) }
    document.addEventListener('mousedown', onDown, true)
    return () => document.removeEventListener('mousedown', onDown, true)
  }, [open])
  // Escape closes the menu and returns focus to its button (through the shortcut registry, TERM-063)
  useEffect(() => {
    if (!open) return undefined
    try { return registerShortcuts({ 'breadth.popoverEscape': guardEscape(() => { setOpen(false); btn.current?.focus?.() }) }) } catch { return undefined }
  }, [open])
  return (
    <div className={`${sig.popWrap} ${className}`} ref={wrap}>
      <button
        ref={btn}
        type="button"
        className={`${sig.btn} ${open ? styles.btnOpen : ''}`}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={id}
        aria-label={ariaLabel}
        title={title}
        data-testid={testId}
        onClick={() => setOpen(v => !v)}
      >
        {label} <Chevron />
      </button>
      <div id={id} className={`${sig.pop} ${align === 'left' ? styles.popLeft : ''} ${panelClassName}`} hidden={!open}>
        {typeof children === 'function' ? children(close) : children}
      </div>
    </div>
  )
}

/** A menu row: 13px label (optional faint hint under it), a white ✓ (CSS) on the current one. */
export function MenuRow({ on, title, hint, testId, onClick, children, disabled = false }) {
  return (
    <button
      type="button"
      className={`${styles.menuRow} ${on ? styles.menuRowOn : ''}`}
      aria-pressed={on}
      title={title}
      data-testid={testId}
      disabled={disabled}
      onClick={onClick}
    >
      <span className={styles.menuRowText}>
        {children}
        {hint ? <span className={styles.rowHint}>{hint}</span> : null}
      </span>
    </button>
  )
}

/** "Save current view…" → an inline name field inside the Chart ▾ menu. */
function SaveViewForm({ onSave, onDone }) {
  const [name, setName] = useState('')
  const submit = (e) => {
    e.preventDefault()
    if (!name.trim()) return
    onSave(name)
    setName('')
    onDone()
  }
  return (
    <form className={styles.saveForm} onSubmit={submit}>
      <Input
        className={styles.saveInput}
        value={name}
        maxLength={40}
        placeholder="Name this view"
        aria-label="Saved view name"
        data-testid="v2-save-view-name"
        onChange={e => setName(e.target.value)}
        // The popover closes on Escape; keep typing keys inside the field.
        onKeyDown={e => e.stopPropagation()}
      />
      <button type="submit" className={`${sig.btn} ${sig.btnPrimary}`} data-testid="v2-save-view-submit" disabled={!name.trim()}>
        Save
      </button>
    </form>
  )
}

/**
 * Chart ▾ — every way to choose what is plotted, in one grouped menu: the member's own
 * saved views, the quick presets, the grouped presets, then the studies. Picking the
 * current study again returns to the chart.
 */
export function ChartChooser({
  presets, groupOrder, activePreset, studies, activeStudy, onPreset, onStudy,
  views = null, onApplyView, onSaveView, onDeleteView,
  questions = [], activeQuestion = null, onQuestion = null, activeViewName = null,
}) {
  const [saving, setSaving] = useState(false)
  const core = presets.filter(p => !p.group)
  const groups = groupOrder.filter(g => presets.some(p => p.group === g))
  const study = studies.find(s => s.id === activeStudy)
  const preset = presets.find(p => p.id === activePreset)
  const question = questions.find(q => q.id === activeQuestion)
  // (2026-12-02) a question view names itself by its question
  const current = question?.name ?? study?.label ?? activeViewName ?? preset?.label ?? 'Custom selection'
  const presetRow = (p, close) => (
    <MenuRow key={p.id} on={!study && activePreset === p.id} title={p.hint} onClick={() => { onPreset(p); close() }}>
      {p.label}
    </MenuRow>
  )
  return (
    <Popover
      label={<><span className={styles.btnKey}>Chart</span>{current}</>}
      ariaLabel={`Chart: ${current}`}
      testId="v2-chart-chooser"
      panelClassName={styles.menu}
    >
      {close => (
        <>
          {views && (
            <div data-testid="v2-saved-views">
              <div className={sig.popLabel}>My views</div>
              {views.map(v => (
                <div key={v.name} className={styles.viewRow}>
                  <MenuRow title={`Open "${v.name}"`} onClick={() => { onApplyView(v); close() }}>{v.name}</MenuRow>
                  <button
                    type="button"
                    className={`${sig.iconBtn} ${styles.viewDelete}`}
                    aria-label={`Delete saved view ${v.name}`}
                    title="Delete"
                    onClick={() => onDeleteView(v.name)}
                  >
                    ×
                  </button>
                </div>
              ))}
              {saving
                ? <SaveViewForm onSave={onSaveView} onDone={() => { setSaving(false); close() }} />
                : (
                  <MenuRow testId="v2-save-view" hint="Series, range, price pane and overlays" onClick={() => setSaving(true)}>
                    Save current view…
                  </MenuRow>
                )}
            </div>
          )}
          {questions.length > 0 && onQuestion && (
            <div data-testid="v2-questions">
              <div className={sig.popLabel}>Views</div>
              {questions.map(q => (
                <MenuRow key={q.id} on={activeQuestion === q.id} title={`${q.question} ${q.hint}`} testId={`v2-question-${q.id}`}
                         onClick={() => { onQuestion(q); close() }}>
                  {q.name}
                </MenuRow>
              ))}
            </div>
          )}
          <div className={sig.popLabel}>Presets</div>
          {core.map(p => presetRow(p, close))}
          {groups.map(g => (
            <Fragment key={g}>
              <div className={sig.popLabel}>{g}</div>
              {presets.filter(p => p.group === g).map(p => presetRow(p, close))}
            </Fragment>
          ))}
          <div className={sig.popLabel}>Studies</div>
          {studies.map(s => {
            const on = s.id === activeStudy
            return (
              <MenuRow key={s.id} on={on} title={s.hint} testId={`study-chip-${s.id}`} onClick={() => { onStudy(on ? null : s.id); close() }}>
                {s.label}
              </MenuRow>
            )
          })}
        </>
      )}
    </Popover>
  )
}

/** On/off as the Signature soft square, announced with aria-pressed. */
export function ToggleRow({ on, label, hint, onToggle, testId, disabled = false }) {
  return (
    <button type="button" aria-pressed={on} data-testid={testId} className={sig.checkRow} disabled={disabled} onClick={() => onToggle(!on)}>
      <span className={`${sig.check} ${on ? sig.checkOn : ''}`} aria-hidden="true" />
      <span>
        {label}
        {hint ? <span className={styles.rowHint}>{hint}</span> : null}
      </span>
    </button>
  )
}

/**
 * Series ▾ — the six metric groups inside one popover (an accordion), each metric a soft
 * square. The count on the button is grey.
 */
export function SeriesMenu({ groups, selected, maxKeys, expanded, onToggleGroup, onToggleKey, groupListId, showExtremes, onExtremes }) {
  const full = selected.length >= maxKeys
  return (
    <Popover
      label={<>Series <span className={styles.count}>{selected.length}</span></>}
      ariaLabel={`Series, ${selected.length} selected`}
      panelClassName={`${styles.menu} ${styles.seriesMenu}`}
      className={styles.seriesWrap}
    >
      <div data-testid="v2-metric-picker">
        {full && (
          <p role="status" className={styles.menuHint} data-testid="v2-picker-full">
            Up to {maxKeys} series at a time. Remove one to add another.
          </p>
        )}
        <div data-testid="v2-metric-group-buttons">
          {groups.map(g => {
            const n = g.metrics.filter(m => selected.includes(m.key)).length
            const open = Boolean(expanded[g.group])
            return (
              <Fragment key={g.group}>
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={groupListId(g.group)}
                  data-testid={`v2-metric-group-toggle-${g.group}`}
                  className={styles.groupRow}
                  onClick={() => onToggleGroup(g.group)}
                >
                  <span className={`${styles.groupChev} ${open ? styles.groupChevOpen : ''}`}><Chevron /></span>
                  <span className={styles.groupName}>{g.group}</span>
                  {n > 0 && <span className={styles.count}>{n}</span>}
                </button>
                {open && (
                  <div id={groupListId(g.group)} className={styles.groupList} data-testid={`v2-metric-group-${g.group}`}>
                    {g.group === 'MA Breadth' && (
                      <ToggleRow
                        on={showExtremes}
                        label="Notable extremes"
                        hint="Shade 80–100 and 0–20 on the % panel"
                        testId="v2-extremes"
                        onToggle={onExtremes}
                      />
                    )}
                    {g.metrics.map(m => {
                      const checked = selected.includes(m.key)
                      const disabled = !checked && full
                      return (
                        <label key={m.key} className={`${sig.checkRow} ${disabled ? styles.rowDisabled : ''}`}>
                          <Checkbox
                            className={styles.srOnly}
                            checked={checked}
                            disabled={disabled}
                            onChange={() => onToggleKey(m.key)}
                          />
                          <span className={`${sig.check} ${checked ? sig.checkOn : ''}`} aria-hidden="true" />
                          <span>{m.label}</span>
                        </label>
                      )
                    })}
                  </div>
                )}
              </Fragment>
            )
          })}
        </div>
      </div>
    </Popover>
  )
}

/** Range as underline tabs (the one gold mark on the toolbar). */
export function RangeTabs({ ranges, value, onChange, custom, onCustom }) {
  return (
    <div className={sig.seg} role="group" aria-label="Date range" data-testid="v2-extended-days">
      {ranges.map(r => {
        const on = value === r.id
        return (
          <button
            key={r.id}
            type="button"
            aria-pressed={on}
            data-testid={`v2-days-${r.id}`}
            className={`${sig.segBtn} ${on ? sig.segOn : ''}`}
            onClick={() => onChange(r.id)}
          >
            {r.label}
          </button>
        )
      })}
      {custom && (
        <button
          type="button"
          aria-pressed={value === 'custom'}
          data-testid="v2-days-custom"
          className={`${sig.segBtn} ${value === 'custom' ? sig.segOn : ''}`}
          onClick={onCustom}
        >
          Custom
        </button>
      )}
    </div>
  )
}
