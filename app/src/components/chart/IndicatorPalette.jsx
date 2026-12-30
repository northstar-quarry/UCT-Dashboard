// app/src/components/chart/IndicatorPalette.jsx
//
// ─── ⭐ CTRL/CMD+K: FIND ANYTHING FOR THIS CHART (2026-12-02, Create Indicator UI part 2) ──────────────────
//
// One search box over everything a chart can take: what is on it (by pane, with Edit and Remove), the member's own
// indicators, members' shared ones, UCT's house set, the standard catalogue by category, templates, drawing tools and
// actions. Tabs narrow it; typing filters every section at once and always offers to build what was typed with Create
// Indicator. Rows come from `indicatorPaletteModel.js`; every write goes through the door that already owns it.
//
// KEYBOARD: the box keeps focus. Up and Down move through the rows, Enter takes the highlighted one, Delete removes a
// highlighted row that is on the chart, Left and Right (with the box empty) or Ctrl+Left/Right move between tabs,
// Escape closes. Every row is a real button as well, so a pointer or a screen reader's own navigation works too.

import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import Sheet from '../mobile/Sheet'
import { toggledRow } from './IndicatorLibraryDialog'
import { removeInstance } from './engine/instanceControls'
import { catalogGeneration } from './indicatorCatalog'
import { subscribeServerDefinitions, serverDefinitionsVersion } from './engine/serverCompute'
import { fetchDefinitionLibrary } from '../../hooks/useUserDefinitions'
import { loadHouseSet } from './IndicatorHouseTab'
import { paletteSections, paletteTabs, houseRows, sharedRows } from './indicatorPaletteModel'
import usePreferences from '../../hooks/usePreferences'
// (2026-12-02) a keyed reader (hooks/usePreferences `keys`): this renders again only when one of these changes, not on
// every save of any preference (the board saves its layout and linked tickers while the member works)
const PREF_KEYS = ['indicator_templates']
import { indicatorTemplatesEnabled, parseIndicatorTemplates, applyIndicatorTemplate, applySummary } from './builder/indicatorTemplates'
import styles from './IndicatorPalette.module.css'

const KIND_WORDS = Object.freeze({ instance: 'Edit', catalog: 'Add', house: 'Open', shared: 'Open', build: 'Build', template: 'Apply', drawing: 'Draw', action: 'Run' })

export default function IndicatorPalette({
  open, onClose, settings, onChange, registry,
  onOpenInstanceSettings = null, onCreateIndicator = null, onOpenLibrary = null,
  drawingTools = null, onPickDrawingTool = null, actions = null,
  loadHouse = loadHouseSet, fetchShared = fetchDefinitionLibrary, sheetClassName = '',
}) {
  const uid = useId()
  const inputRef = useRef(null)
  const listRef = useRef(null)
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState('all')
  const [active, setActive] = useState(0)
  const [note, setNote] = useState(null)
  useEffect(() => {
    if (!open) return
    setQuery(''); setTab('all'); setActive(0); setNote(null)
    const t = setTimeout(() => inputRef.current?.focus(), 0)
    return () => clearTimeout(t)
  }, [open])

  // the house set and the members' shared list: read once, the first time the palette opens
  const [house, setHouse] = useState(null)
  const [shared, setShared] = useState(null)
  const asked = useRef(false)
  useEffect(() => {
    if (!open || asked.current) return
    asked.current = true
    Promise.resolve().then(() => loadHouse()).then((items) => setHouse(houseRows(items))).catch(() => setHouse([]))
    Promise.resolve().then(() => fetchShared({ limit: 24 })).then((r) => setShared(r && r.ok ? sharedRows(r.entries) : [])).catch(() => setShared([]))
  }, [open, loadHouse, fetchShared])

  // the member's indicator templates, where that feature is switched on (`IndicatorTemplatesBar`'s own store)
  const { prefs } = usePreferences(true, { keys: PREF_KEYS })
  const templatesOn = indicatorTemplatesEnabled()
  const rawTemplates = prefs?.indicator_templates
  const templates = useMemo(() => (templatesOn ? parseIndicatorTemplates(rawTemplates) : null), [templatesOn, rawTemplates])

  const generation = catalogGeneration(registry)
  const serverVersion = useSyncExternalStore(subscribeServerDefinitions, serverDefinitionsVersion, () => 0)
  const extras = useMemo(() => ({
    house: house || [], shared: shared || [], canBuild: typeof onCreateIndicator === 'function',
    templatesEnabled: Array.isArray(templates),
    templates: (templates || []).map((t) => ({ kind: 'template', id: `tpl:${t.id}`, name: t.name,
      line: `${(t.instances || []).length} indicator${(t.instances || []).length === 1 ? '' : 's'}`, template: t })),
    drawings: (drawingTools || []).map((t) => ({ kind: 'drawing', id: `draw:${t.id}`, name: String(t.label || t.id).split(' — ')[0], line: 'Drawing tool', tool: t })),
    actions: (actions || []).map((a) => ({ kind: 'action', id: `act:${a.id}`, name: a.label, line: a.line || '', action: a })),
  }), [house, shared, onCreateIndicator, templates, drawingTools, actions])
  const tabs = useMemo(() => paletteTabs(extras), [extras])
  const sections = useMemo(() => (open ? paletteSections({ tab, query, settings, registry, extras }) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- generation / serverVersion are the registry's versions
    [open, tab, query, settings, registry, extras, generation, serverVersion])
  const flat = useMemo(() => sections.flatMap((s) => s.rows), [sections])
  useEffect(() => { setActive(0) }, [query, tab])
  const activeRow = flat[Math.min(active, Math.max(0, flat.length - 1))] || null
  useEffect(() => {
    if (!activeRow || !listRef.current) return
    const el = listRef.current.querySelector(`[data-row-id="${CSS.escape(activeRow.id)}"]`)
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' })
  }, [activeRow])

  const write = useCallback((next) => { if (next && next !== settings && onChange) onChange(next) }, [settings, onChange])
  const take = useCallback((row) => {
    if (!row) return
    if (row.kind === 'build') { onClose?.(); onCreateIndicator?.(row.text); return }
    if (row.kind === 'instance') { if (onOpenInstanceSettings) { onClose?.(); onOpenInstanceSettings(row.instanceId) } return }
    if (row.kind === 'catalog') {
      const next = toggledRow(row.row, settings, registry)
      if (next === settings) { setNote(`${row.name} could not be changed on this chart.`); return }
      write(next)
      setNote(row.on ? `${row.name} hidden.` : `${row.name} added to the chart.`)
      return
    }
    if (row.kind === 'house') { onClose?.(); onOpenLibrary?.({ shelf: 'house', query: row.name }); return }
    if (row.kind === 'shared') { onClose?.(); onOpenLibrary?.({ shelf: 'members', query: row.name }); return }
    if (row.kind === 'template') {
      const res = applyIndicatorTemplate(settings, row.template, registry)
      if (res && res.ok && res.changed) write(res.cs)
      setNote(applySummary(row.name, res))
      return
    }
    if (row.kind === 'drawing') { onPickDrawingTool?.(row.tool.id); onClose?.(); return }
    if (row.kind === 'action') { onClose?.(); row.action.run?.() }
  }, [onClose, onCreateIndicator, onOpenInstanceSettings, settings, registry, write, onOpenLibrary, onPickDrawingTool])
  const remove = useCallback((row) => {
    if (!row || row.kind !== 'instance') return
    const next = removeInstance(settings, row.instanceId, registry)
    if (next === settings) { setNote(`${row.name} could not be removed.`); return }
    write(next)
    setNote(`${row.name} removed from the chart.`)
  }, [settings, registry, write])

  const moveTab = (dir) => {
    const i = tabs.findIndex(([k]) => k === tab)
    const next = tabs[(i + dir + tabs.length) % tabs.length]
    if (next) setTab(next[0])
  }
  const onKey = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(flat.length - 1, a + 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)) }
    else if (e.key === 'Home' && (e.ctrlKey || !query)) { e.preventDefault(); setActive(0) }
    else if (e.key === 'End' && (e.ctrlKey || !query)) { e.preventDefault(); setActive(Math.max(0, flat.length - 1)) }
    else if (e.key === 'Enter') { e.preventDefault(); take(activeRow) }
    // Its list is always open, and a window leaves Escape to an open list (Sheet.jsx): so the window is closed from here.
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose?.() }
    else if (e.key === 'Delete' && activeRow && activeRow.kind === 'instance') { e.preventDefault(); remove(activeRow) }
    else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && (e.ctrlKey || !query)) { e.preventDefault(); moveTab(e.key === 'ArrowRight' ? 1 : -1) }
  }

  const optionId = (row) => `${uid}-opt-${row.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`
  return (
    <Sheet open={open} onClose={onClose} variant="auto" title="Search" maxWidth={680} className={sheetClassName}
      ariaLabel="Search indicators, templates, drawings and actions">
      <div className={styles.root} data-testid="indicator-palette">
        <div className={styles.searchRow}>
          <svg className={styles.searchIcon} viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
            <path fill="currentColor" d="M10 4a6 6 0 1 0 3.87 10.59l4.27 4.27 1.41-1.41-4.27-4.27A6 6 0 0 0 10 4Zm0 2a4 4 0 1 1 0 8 4 4 0 0 1 0-8Z" />
          </svg>
          <input ref={inputRef} className={styles.search} type="text" value={query} placeholder="Search indicators, or describe one to build"
            role="combobox" aria-expanded="true" aria-controls={`${uid}-list`} aria-autocomplete="list"
            aria-activedescendant={activeRow ? optionId(activeRow) : undefined}
            aria-label="Search indicators, templates, drawings and actions" data-testid="indicator-palette-input"
            onChange={(e) => setQuery(e.target.value)} onKeyDown={onKey} />
          <kbd className={styles.kbd} aria-hidden="true">Esc</kbd>
        </div>
        <div className={styles.tabs} role="tablist" aria-label="What to search">
          {tabs.map(([key, label]) => (
            <button key={key} type="button" role="tab" aria-selected={tab === key} tabIndex={tab === key ? 0 : -1}
              className={tab === key ? `${styles.tab} ${styles.tabOn}` : styles.tab} data-testid={`indicator-palette-tab-${key}`}
              onClick={() => { setTab(key); inputRef.current?.focus() }}
              onKeyDown={(e) => { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); moveTab(e.key === 'ArrowRight' ? 1 : -1) } }}>{label}</button>
          ))}
        </div>
        <div ref={listRef} className={styles.list} id={`${uid}-list`} role="listbox" aria-label="Results" data-testid="indicator-palette-results">
          {sections.length === 0 && (
            <p className={styles.empty} role="status">Nothing matches “{query}”.{typeof onCreateIndicator === 'function' ? ' Switch to All to build it with Create Indicator.' : ''}</p>
          )}
          {sections.map((s) => (
            <div key={s.key} role="group" aria-label={s.label} className={styles.section} data-testid="indicator-palette-section" data-section={s.key}>
              <div className={styles.sectionHead} aria-hidden="true">{s.label}</div>
              {s.rows.map((row) => {
                const on = activeRow === row
                return (
                  <div key={row.id} className={on ? `${styles.row} ${styles.rowOn}` : styles.row} data-row-id={row.id}>
                    <button type="button" role="option" id={optionId(row)} aria-selected={on} tabIndex={-1}
                      className={styles.rowMain} data-testid="indicator-palette-row" data-kind={row.kind} data-on={row.on ? 'true' : 'false'}
                      onMouseMove={() => { const i = flat.indexOf(row); if (i >= 0 && i !== active) setActive(i) }}
                      onClick={() => take(row)}>
                      <span className={row.on ? `${styles.dot} ${styles.dotOn}` : styles.dot} aria-hidden="true" />
                      <span className={styles.rowText}>
                        <span className={styles.rowName}>{row.name}{row.on && row.kind !== 'instance' ? <span className={styles.srOnly}> (on this chart)</span> : null}</span>
                        {row.line && <span className={styles.rowLine}>{row.line}</span>}
                      </span>
                      <span className={styles.rowVerb} aria-hidden="true">{row.kind === 'catalog' && row.on ? 'Hide' : KIND_WORDS[row.kind]}</span>
                    </button>
                    {row.kind === 'instance' && (
                      <span className={styles.rowTools}>
                        {onOpenInstanceSettings && <button type="button" className={styles.tool} aria-label={`Edit ${row.name}`} data-testid="indicator-palette-edit"
                          onClick={() => take(row)}>Edit</button>}
                        <button type="button" className={styles.tool} aria-label={`Remove ${row.name} from the chart`} data-testid="indicator-palette-remove"
                          onClick={() => remove(row)}>Remove</button>
                      </span>
                    )}
                  </div>
                )
              })}
            </div>
          ))}
        </div>
        <div className={styles.foot}>
          <span className={styles.note} role="status" aria-live="polite" data-testid="indicator-palette-note">{note || ''}</span>
          <span className={styles.keys} aria-hidden="true"><kbd>↑</kbd><kbd>↓</kbd> move <kbd>Enter</kbd> choose <kbd>Del</kbd> remove</span>
        </div>
      </div>
    </Sheet>
  )
}
