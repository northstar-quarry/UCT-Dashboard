// Widget Settings — its own window (owner 2026-12-07: "its whole own section, like Canvas and Chart
// settings, findable on a board with no charts").
//
// Chart settings' frame (its rail, header and body styles are reused as-is), with two kinds of page:
//   · Whole board — Looks (the 14-look gallery + "Match the chart") and the board-wide groups.
//   · One page per widget on this board — the real widget drawn live on the left (a look-only second
//     render at its board size, scaled to fit), and on the right one column in the same order for
//     every widget: its own ⚙ settings (Look, Colors, then its own options — drawn INSIDE the window,
//     density/widgetDock), its Layout (Follow board, or its own spacing), and Copy look to….
// "Show on board" folds the window into a side panel and outlines the real widget, so a change is
// seen in place.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import UIcon from '../../../components/ui/UIcon'
import Switch from '../../../components/ui/Switch'
import ChoiceMenu from '../../../components/chart/ChoiceMenu'
import { WIDGET_CATEGORIES } from '../../../widgets/registry'
import { useWorkspace } from '../WorkspaceContext'
import WidgetSettingsSection from './WidgetSettingsSection'
import {
  GROUPS, matchPreset, PRESETS, DEFAULT_DENSITY, WIDGET_OVERRIDE_SETTINGS, resolveWidgetDensity, optionLabel,
} from './boardDensity'
import { isWidgetCustomized, lookKeysFor, settingsAreOwn } from './widgetDefaults'
import { orderedWidgetTabList, resolveActiveTab, resolveWidgetTab, setActiveWidgetTab } from '../widgetTabs'
import ms from '../../../components/chart/ChartSettingsModal.module.css'
import styles from './WidgetSettingsWindow.module.css'

// Widget types whose ⚙ has settings to dock (drawn in the window's settings column).
export const HAS_OWN_SETTINGS = new Set(['news', 'alerts', 'aisearch', 'calendar', 'notebook', 'optionsflow', 'profile',
  'tradeExchangeNews', 'researchLibrary', 'breadth', 'fundamentals', 'nhnl', 'nhnlPulse', 'scatter', 'volumescan',
  'themes', 'watchlist', 'scanner', 'indexes', 'marketcontext', 'periodsort'])

const BOARD_PAGES = [
  ['looks', 'Looks', 'board'],
  ['headers', 'Headers and controls', 'columns'],
  ['rows', 'Rows and text', 'rows'],
  ['charts', 'Charts', 'chart'],
  ['frame', 'Frame', 'sliders'],
]
const SEARCH_FROM = 9   // the widget list gets a search box once it is this long
/** True when this widget type's settings are one set shared by every widget of the type. */
export function sharesSettings(type) {
  return HAS_OWN_SETTINGS.has(type) && !settingsAreOwn(type)
}

/** The docked panel's reset button: names the type when the reset reaches every widget of it. */
export function resetLabelFor(type, label) {
  return sharesSettings(type) ? `Reset ${label}` : 'Reset this widget'
}

const CATEGORY_OF = Object.fromEntries(WIDGET_CATEGORIES.flatMap(c => c.items.map(id => [id, c.label])))

export const PREVIEW_MAX_SCALE = 2

/** The real widget at its board size, scaled to fit the preview area. */
function LivePreview({ widget, size, renderPreview, densityDom, theme }) {
  const areaRef = useRef(null)
  const [scale, setScale] = useState(1)
  useLayoutEffect(() => {
    const el = areaRef.current
    if (!el) return undefined
    const fit = () => {
      // Fill the area: 24px each side, 32px above and below (the label sits in the top margin).
      // Up to twice the board size, so a small widget is big enough to judge text and colours.
      const s = Math.min((el.clientWidth - 48) / size.w, (el.clientHeight - 64) / size.h)
      const next = Math.max(0.3, Math.min(PREVIEW_MAX_SCALE, s))
      setScale(prev => (Math.abs(prev - next) < 0.005 ? prev : next))
    }
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(el)
    return () => ro.disconnect()
  }, [size.w, size.h])
  return (
    <div className={styles.previewArea} ref={areaRef}>
      <div className={styles.previewLabel}>Live preview · {Math.round(scale * 100)}% of its size on your board</div>
      <div className={styles.previewBoard} data-charts-theme={theme} {...densityDom}
        style={{ width: size.w, height: size.h, transform: `scale(${scale})` }} inert>
        {renderPreview(widget)}
      </div>
    </div>
  )
}

/** Layout — this widget's own spacing, each row "Follow board" until set. */
function LayoutSection({ widget, density, onOpts }) {
  const own = resolveWidgetDensity(widget.opts?.density)
  const set = (id, v) => {
    const next = { ...own }
    if (v === '') delete next[id]; else next[id] = v
    onOpts({ ...(widget.opts || {}), density: Object.keys(next).length ? next : undefined })
  }
  const groups = GROUPS.filter(g => WIDGET_OVERRIDE_SETTINGS.some(s => s.group === g.id))
  return (
    <section className={styles.sec} data-testid="widget-layout-section">
      <div className={styles.secHead}>
        <span>Layout</span>
        {Object.keys(own).length > 0 && (
          <button type="button" className={styles.secAction} onClick={() => onOpts({ ...(widget.opts || {}), density: undefined })}>
            Follow board for all
          </button>
        )}
      </div>
      {groups.map(g => (
        <div key={g.id}>
          <div className={styles.secSub}>{g.label}</div>
          {WIDGET_OVERRIDE_SETTINGS.filter(s => s.group === g.id).map(s => (
            <div key={s.id} className={styles.row}>
              <div className={styles.rowLabel}>
                {s.label}
                {own[s.id] && <span className={styles.ownTag}>own</span>}
              </div>
              <ChoiceMenu ariaLabel={`${s.label} for this widget`} value={own[s.id] ?? ''}
                options={[{ value: '', label: `Follow board (${optionLabel(s.id, density[s.id])})` },
                  ...s.options.map(([v, l]) => ({ value: v, label: l }))]}
                onChange={(v) => set(s.id, v)} />
            </div>
          ))}
        </div>
      ))}
    </section>
  )
}

/** Copy look to… — this widget's background, text and up/down colours (and its Layout) onto others. */
function CopySection({ current, items, onOptsFor }) {
  const [open, setOpen] = useState(false)
  const [picked, setPicked] = useState(() => new Set())
  const [done, setDone] = useState(null)
  const src = current.w
  const targets = items.filter(i => i.w.id !== src.id && settingsAreOwn(i.w.type))
  if (!settingsAreOwn(src.type) || targets.length === 0) return null
  const toggle = (id) => setPicked(p => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const apply = () => {
    const from = src.opts?.settings || {}
    for (const t of targets) {
      if (!picked.has(t.w.id)) continue
      const same = t.w.type === src.type
      const keys = same ? Object.keys(from) : lookKeysFor(t.w.type).filter(k => k in from)
      const look = Object.fromEntries(keys.map(k => [k, from[k]]))
      const settings = same ? (src.opts?.settings ? { ...from } : null) : { ...(t.w.opts?.settings || {}), ...look }
      onOptsFor(t.w.id, { ...(t.w.opts || {}), settings, density: src.opts?.density })
    }
    setDone(picked.size)
    setPicked(new Set())
    setOpen(false)
  }
  return (
    <section className={styles.sec} data-testid="widget-copy-section">
      <div className={styles.secHead}><span>Copy look to…</span></div>
      {!open ? (
        <div className={styles.copyIntro}>
          <span>Give other widgets this one’s background, text and up / down colors, and its Layout.</span>
          <button type="button" className={styles.ghostBtn} onClick={() => { setOpen(true); setDone(null) }}>Choose widgets</button>
          {done != null && <span className={styles.copyDone}>Copied to {done} {done === 1 ? 'widget' : 'widgets'}.</span>}
        </div>
      ) : (
        <div className={styles.copyList}>
          {targets.map(t => (
            <label key={t.w.id} className={styles.copyRow}>
              <input type="checkbox" checked={picked.has(t.w.id)} onChange={() => toggle(t.w.id)} />
              <span>{t.label}</span>
            </label>
          ))}
          <div className={styles.copyBtns}>
            <button type="button" className={styles.primaryBtn} disabled={picked.size === 0} onClick={apply}>
              Copy to {picked.size || ''} {picked.size === 1 ? 'widget' : 'widgets'}
            </button>
            <button type="button" className={styles.ghostBtn} onClick={() => { setOpen(false); setPicked(new Set()) }}>Cancel</button>
          </div>
        </div>
      )}
    </section>
  )
}

/** "Match the chart" — the board-wide switch, on the Looks page (a widget page keeps only its own exception). */
function MatchChartRow() {
  const ws = useWorkspace()
  if (typeof ws?.setMatchChart !== 'function') return null
  const on = !!ws.matchChart?.on
  return (
    <div className={styles.matchRow}>
      <div>
        <div className={styles.matchTitle}>Match the chart</div>
        <div className={styles.matchHint}>Every widget wears your chart’s background, gradient and up / down colors, and follows it when it changes.</div>
      </div>
      <Switch checked={on} onClick={() => ws.setMatchChart(!on)} aria-label="All widgets match the chart"
        className={ms.toggle} checkedClassName={ms.toggleOn} knobClassName={ms.toggleKnob} />
    </div>
  )
}

// A page per widget, and per TAB when a slot holds several widgets as tabs. A tabbed slot's pages are keyed
// `<slot id>~<tab id>` ('__main__' the base tab); `w` is that tab's own type / colour / opts, with the page key as id.
export function windowItems(widgets, labelOf) {
  const entries = []
  for (const slot of widgets) {
    const tabs = orderedWidgetTabList(slot)
    if (tabs.length < 2) {
      if (slot.type !== 'chart') entries.push({ key: slot.id, slot, slotId: slot.id, tabId: null, tabIndex: 0, w: slot })
      continue
    }
    for (const t of tabs) {
      const tab = resolveWidgetTab(slot, t.id)
      if (!tab || tab.type === 'chart') continue
      const key = `${slot.id}~${t.id}`
      entries.push({ key, slot, slotId: slot.id, tabId: t.id, tabIndex: t.index,
        w: { id: key, type: tab.type, color: tab.color, opts: tab.opts } })
    }
  }
  const count = {}
  for (const e of entries) count[e.w.type] = (count[e.w.type] || 0) + 1
  const seen = {}
  return entries.map(e => {
    seen[e.w.type] = (seen[e.w.type] || 0) + 1
    return { ...e, label: labelOf(e.w.type) + (count[e.w.type] > 1 ? ` ${seen[e.w.type]}` : '') }
  })
}

/** The page for a `w:` id: an exact page key, or a slot id (a ⚙ on the board) = the tab that slot is showing. */
export function findItem(items, id) {
  if (!id) return null
  return items.find(i => i.key === id)
    || items.find(i => i.slotId === id && i.tabIndex === resolveActiveTab(i.slot).index)
    || items.find(i => i.slotId === id) || null
}

export default function WidgetSettingsWindow({ page, setPage, onClose, widgets, labelOf, iconOf, density, setDensity,
  densityDom, theme, renderPreview, setSlotEl, onOptsFor, onShowTab }) {
  const look = matchPreset(density)
  const lookLabel = look ? PRESETS.find(p => p.id === look)?.label : 'Your own mix'
  // Widgets on this board (each tab of a tabbed slot its own page), charts excluded (they keep Chart settings);
  // repeats numbered.
  const items = useMemo(() => windowItems(widgets, labelOf), [widgets, labelOf])
  const charts = widgets.filter(w => w.type === 'chart').length
  const [query, setQuery] = useState('')
  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase()
    const shown = q ? items.filter(i => i.label.toLowerCase().includes(q)) : items
    const order = [...WIDGET_CATEGORIES.map(c => c.label), 'Other']
    const by = {}
    for (const i of shown) (by[CATEGORY_OF[i.w.type] || 'Other'] ||= []).push(i)
    return order.filter(g => by[g]).map(g => [g, by[g]])
  }, [items, query])

  const current = page?.startsWith('w:') ? findItem(items, page.slice(2)) : null
  const widgetId = current?.slotId ?? null   // the slot on the board (its frame is what the preview sizes to)
  // A tab's page brings that tab to the front on the board, so its own ⚙ is the one that docks here.
  const showTab = current?.tabId && resolveActiveTab(current.slot).index !== current.tabIndex ? current : null
  useEffect(() => {
    if (showTab) onShowTab?.(showTab.slotId, showTab.tabIndex)
  }, [showTab, onShowTab])
  const board = BOARD_PAGES.find(p => p[0] === page)

  // The widget's size on the board (its frame), so the preview is true to size.
  const [size, setSize] = useState({ w: 420, h: 360 })
  useLayoutEffect(() => {
    if (!widgetId) return
    const el = document.querySelector(`[data-widget-id="${CSS.escape(widgetId)}"]`)
    const r = el?.getBoundingClientRect()
    if (r && r.width > 40 && r.height > 40) setSize(prev => (prev.w === Math.round(r.width) && prev.h === Math.round(r.height) ? prev : { w: Math.round(r.width), h: Math.round(r.height) }))
  }, [widgetId])

  // Show on board: the window folds to a side panel and the real widget is outlined.
  const [peek, setPeek] = useState(false)
  const [peekLeft, setPeekLeft] = useState(false)   // the folded window sits on the side AWAY from the widget
  useEffect(() => {
    if (!peek || !widgetId) { setPeekLeft(false); return undefined }
    const el = document.querySelector(`[data-widget-id="${CSS.escape(widgetId)}"]`)
    const r = el?.getBoundingClientRect()
    setPeekLeft(!!r && r.left + r.width / 2 > window.innerWidth / 2)
    el?.setAttribute('data-ws-focus', '')
    el?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    return () => el?.removeAttribute('data-ws-focus')
  }, [peek, widgetId])

  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      // A colour picker, a choice list or the theme gallery closes first (each handles its own Escape).
      if (document.querySelector('[data-color-panel], [data-choice-menu], [data-uct-theme-gallery]')) return
      if (e.target?.closest?.('input, textarea')) { e.target.blur(); return }
      onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  // ↑ / ↓ move through the rail (board pages, then widgets) and open the page.
  const railRef = useRef(null)
  const onRailKey = (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const tabs = [...(railRef.current?.querySelectorAll('[role="tab"]') || [])]
    const at = tabs.indexOf(document.activeElement)
    if (at < 0) return
    e.preventDefault()
    const next = tabs[Math.max(0, Math.min(tabs.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))]
    next.focus()
    next.click()
  }

  // Drag by the header (like Chart settings): moved by direct style while dragging, committed once.
  const winRef = useRef(null)
  const [pos, setPos] = useState(null)
  const startDrag = useCallback((e) => {
    if (e.button !== 0 || e.target.closest?.('button, input, [data-choice-menu]')) return
    const el = winRef.current
    const r = el?.getBoundingClientRect(); if (!r) return
    e.preventDefault()
    const d = { sx: e.clientX, sy: e.clientY, ox: r.left, oy: r.top, w: r.width, h: r.height }
    let raf = 0, last = null, committed = null
    const flush = () => {
      raf = 0; if (!last) return
      const nx = Math.max(8, Math.min(window.innerWidth - d.w - 8, d.ox + (last.clientX - d.sx)))
      const ny = Math.max(8, Math.min(window.innerHeight - d.h - 8, d.oy + (last.clientY - d.sy)))
      committed = { left: nx, top: ny }
      el.style.position = 'fixed'; el.style.margin = '0'; el.style.left = `${nx}px`; el.style.top = `${ny}px`
      last = null
    }
    const move = (ev) => { last = ev; if (!raf) raf = requestAnimationFrame(flush) }
    const up = () => {
      if (raf) cancelAnimationFrame(raf)
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up)
      if (committed) setPos(committed)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }, [])

  const title = current ? current.label : board ? board[1] : 'Widget settings'
  const sub = current
    ? (sharesSettings(current.w.type)
      ? `Shared by every ${labelOf(current.w.type)} widget you have. Changes show here and on your board.`
      : 'This widget only. Changes show here and on your board.')
    : page === 'looks' ? `Every widget on this board · ${lookLabel}` : 'Every widget on this board'
  const winStyle = peek ? undefined : pos ? { position: 'fixed', margin: 0, left: pos.left, top: pos.top } : undefined

  return createPortal(
    <div className={`${styles.backdrop}${peek ? ' ' + styles.backdropPeek : ''}${peek && peekLeft ? ' ' + styles.backdropPeekLeft : ''}`} onMouseDown={peek ? undefined : onClose}
      role="dialog" aria-modal={peek ? 'false' : 'true'} aria-label="Widget settings" data-testid="widget-settings-window">
      <div ref={winRef} className={`${ms.panel} ${styles.win}${peek ? ' ' + styles.winPeek : ''}`} style={winStyle}
        onMouseDown={e => e.stopPropagation()}>
        <div className={ms.shell}>
          <aside className={`${ms.side} ${styles.side}`}>
            <div className={ms.header} onPointerDown={peek ? undefined : startDrag} style={peek ? undefined : { cursor: 'move' }}>
              <span className={ms.title}>Widget settings</span>
            </div>
            <div className={`${ms.tabs} ${styles.rail}`} role="tablist" aria-orientation="vertical" ref={railRef} onKeyDown={onRailKey}>
              <div className={styles.railGroup}>Whole board</div>
              {BOARD_PAGES.map(([id, label, icon]) => (
                <button key={id} type="button" role="tab" aria-selected={page === id} tabIndex={page === id ? 0 : -1}
                  className={`${ms.tab} ${page === id ? ms.tabActive : ''}`} onClick={() => setPage(id)}>
                  <UIcon name={icon} size={14} gold={false} aria-hidden="true" /><span>{label}</span>
                  {id === 'looks' && <span className={styles.railNote}>{lookLabel}</span>}
                </button>
              ))}
              <div className={styles.railGroup}>On this board</div>
              {items.length >= SEARCH_FROM && (
                <input className={styles.railSearch} type="search" placeholder="Find a widget" value={query}
                  onChange={e => setQuery(e.target.value)} aria-label="Find a widget" />
              )}
              {items.length === 0 && <div className={styles.railEmpty}>No widgets yet. Add one with Add widget.</div>}
              {items.length > 0 && grouped.length === 0 && <div className={styles.railEmpty}>No widget called “{query}”.</div>}
              {grouped.map(([group, list]) => (
                <div key={group} role="presentation">
                  <div className={styles.railCat}>{group}</div>
                  {list.map(({ w, key, tabId, label }) => {
                    const custom = isWidgetCustomized(w, theme)
                    const on = current?.key === key
                    return (
                      <button key={key} type="button" role="tab" aria-selected={on} data-ws-widget={w.type}
                        tabIndex={on ? 0 : -1}
                        className={`${ms.tab} ${on ? ms.tabActive : ''}`} onClick={() => setPage(`w:${key}`)}>
                        <UIcon name={iconOf(w.type)} size={14} gold={false} aria-hidden="true" /><span>{label}</span>
                        {tabId && <span className={styles.railNote} title="One of several widgets in one spot, as tabs">tab</span>}
                        {custom && <span className={styles.customDot} title="Changed from its default" aria-label="changed" />}
                      </button>
                    )
                  })}
                </div>
              ))}
              {charts > 0 && <div className={styles.railHint}>{charts === 1 ? 'Your chart keeps its own Chart settings.' : `Your ${charts} charts keep their own Chart settings.`}</div>}
            </div>
            <div className={ms.sideFoot}>
              <button type="button" className={ms.resetBtn} onClick={() => setDensity({ ...DEFAULT_DENSITY })}>
                <UIcon name="refresh" size={14} gold={false} aria-hidden="true" /><span>Restore board look</span>
              </button>
            </div>
          </aside>
          <div className={ms.main}>
            <div className={styles.head} onPointerDown={peek ? undefined : startDrag}>
              <div>
                <div className={styles.headTitle}>{title}</div>
                <div className={styles.headSub}>{sub}</div>
              </div>
              <div className={styles.headBtns}>
                {(current || page === 'looks') && (
                  <button type="button" className={`${styles.ghostBtn}${peek ? ' ' + styles.ghostOn : ''}`} aria-pressed={peek}
                    onClick={() => setPeek(p => !p)} data-testid="widget-settings-peek"
                    title={peek ? 'Back to the full window' : 'Fold this window to the side and see the change on your board'}>
                    {peek ? 'Full window' : 'Show on board'}
                  </button>
                )}
                <button type="button" className={ms.close} onClick={onClose} aria-label="Close">✕</button>
              </div>
            </div>
            {current ? (
              <div className={styles.widgetPage}>
                {!peek && <LivePreview widget={current.tabId ? setActiveWidgetTab(current.slot, current.tabIndex) : current.slot} size={size} renderPreview={renderPreview} densityDom={densityDom} theme={theme} />}
                <div className={styles.inspector} data-testid="widget-inspector">
                  {HAS_OWN_SETTINGS.has(current.w.type)
                    ? <div className={styles.slot} ref={setSlotEl} data-testid="widget-settings-slot" />
                    : (
                      <div className={styles.noOwn}>
                        <b>No look settings of its own</b>
                        <span>{current.label} follows the board look. Its Layout below can still differ from the board.</span>
                      </div>
                    )}
                  <LayoutSection widget={current.w} density={density} onOpts={(o) => onOptsFor(current.w.id, o)} />
                  <CopySection key={current.key} current={current} items={items} onOptsFor={onOptsFor} />
                </div>
              </div>
            ) : (
              <div className={`${ms.body} ${styles.boardBody}`}>
                {page === 'looks' && <MatchChartRow />}
                <WidgetSettingsSection ms={ms} part={page === 'looks' ? 'looks' : GROUPS.find(g => g.id === page)?.id || 'looks'} />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
