// Widget Settings — its own window (owner 2026-12-07: "its whole own section, like Canvas and Chart
// settings, findable on a board with no charts").
//
// Chart settings' frame (its rail, header and body styles are reused as-is), with two kinds of page (owner 12-09):
//   · One page per widget on this board — what each widget's ⚙ opens (it replaced the widgets' own side menus).
//     Tabs: Settings (its own ⚙ panel: what it shows, its look and colors — drawn INSIDE the window,
//     density/widgetDock), Spacing (Follow board, or its own), Copy look to…; on the right the real widget drawn
//     live (a look-only second render at its board size, fit to the column's width).
//   · Board look — "Match the chart", the 8 look cards, Your looks, and Customize (headers, rows and text, frame).
//     Chart header / tools / legend / range buttons are not here: Chart settings → Header & legend.
// "Show on board" folds the window into a side panel and outlines the real widget, so a change is
// seen in place.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import UIcon from '../../../components/ui/UIcon'
import ChoiceMenu from '../../../components/chart/ChoiceMenu'
import { WIDGET_CATEGORIES } from '../../../widgets/registry'
import { useWorkspace } from '../WorkspaceContext'
import BoardPage from './BoardPage'
import { useWidgetLook } from './WidgetSettingsSection'
import {
  GROUPS, matchPreset, matchSavedLook, PRESETS, WIDGET_OVERRIDE_SETTINGS, resolveWidgetDensity, optionLabel,
} from './boardDensity'
import { isWidgetCustomized, settingsAreOwn } from './widgetDefaults'
import { orderedWidgetTabList, resolveActiveTab, resolveWidgetTab, setActiveWidgetTab } from '../widgetTabs'
import { registerShortcuts } from '../../command/shortcutRegistry'
import ms from '../../../components/chart/ChartSettingsModal.module.css'
import styles from './WidgetSettingsWindow.module.css'

// Widget types whose ⚙ has settings to dock (drawn in the window's settings column).
export const HAS_OWN_SETTINGS = new Set(['news', 'alerts', 'aisearch', 'calendar', 'notebook', 'optionsflow', 'profile',
  'tradeExchangeNews', 'researchLibrary', 'breadth', 'fundamentals', 'nhnl', 'nhnlPulse', 'scatter', 'volumescan',
  'themes', 'watchlist', 'scanner', 'indexes', 'marketcontext', 'indicators', 'portfolio', 'periodsort', 'screenResults', 'screenWhy', 'screenList',
  'screenNumber', 'screenGroups', 'screenSpread', 'screenPlot', 'screenHeat', 'screenDays', 'screenCompare',
  'screenOptList', 'screenOptVolume', 'screenOptRank', 'screenOptInterest', 'screenOptContract'])

// The rule (owner 12-09, "multiple areas… overlap"): the BOARD sets the defaults, a WIDGET can be an exception,
// CHARTS are set in Chart settings. One board-wide page, Board: Colors (Match the chart, or one UCT theme for every
// widget — the only "all widgets" anywhere), the look cards, Your looks and, folded under Customize, Headers and
// controls · Rows and text · Frame. Each widget's ⚙ opens its own page: Following the board / Back to board.
const BOARD_PAGES = [
  ['looks', 'Board', 'board'],
]
const SEARCH_FROM = 9   // the widget list gets a search box once it is this long
/** True when this widget type's settings are one set shared by every widget of the type. */
export function sharesSettings(type) {
  return HAS_OWN_SETTINGS.has(type) && !settingsAreOwn(type)
}

const CATEGORY_OF = Object.fromEntries(WIDGET_CATEGORIES.flatMap(c => c.items.map(id => [id, c.label])))

export const PREVIEW_MAX_SCALE = 2

export const PREVIEW_PAD = 12          // the dotted margin around the widget
export const PREVIEW_LABEL_H = 22     // the label line above the box

/** How the preview fits a column: scaled to the column's WIDTH (owner audit 12-08 — fitting the whole widget
 *  shrank a wide Watchlist to 59% and New Highs / Lows to 44% inside a mostly empty box), up to twice its size;
 *  a widget taller than the column is cut at the bottom (its top rows are what you judge a look by), and the
 *  dotted box is only as tall as the widget, so there is no empty frame above and below it. */
export function previewFit(col, size) {
  const s = (col.w - PREVIEW_PAD * 2) / size.w
  const scale = Number.isFinite(s) && s > 0 ? Math.max(0.3, Math.min(PREVIEW_MAX_SCALE, s)) : 1
  const full = size.h * scale + PREVIEW_PAD * 2
  const room = Math.max(0, col.h - PREVIEW_LABEL_H)
  return { scale, boxH: Math.min(full, room), cropped: full > room + 0.5 }
}

/** The real widget at its board size, scaled to the preview column's width. */
function LivePreview({ widget, size, renderPreview, densityDom, theme, label, picker = null }) {
  const colRef = useRef(null)
  const [col, setCol] = useState({ w: 400, h: 600 })
  useLayoutEffect(() => {
    const el = colRef.current
    if (!el) return undefined
    const measure = () => setCol(prev => (prev.w === el.clientWidth && prev.h === el.clientHeight ? prev : { w: el.clientWidth, h: el.clientHeight }))
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const { scale, boxH, cropped } = previewFit(col, size)
  return (
    <div className={styles.previewCol} ref={colRef}>
      <div className={styles.previewLabel} title={`${Math.round(scale * 100)}% of its size on your board`}>
        {picker ? <>Live preview · {Math.round(scale * 100)}%</> : <>Live preview{label ? ` · ${label}` : ''} · {Math.round(scale * 100)}%{cropped ? ' · top part' : ''}</>}
        {picker}
      </div>
      <div className={styles.previewArea} style={{ height: boxH }}>
        <div className={styles.previewBoard} data-charts-theme={theme} {...densityDom}
          style={{ width: size.w, height: size.h, transform: `scale(${scale})` }} inert>
          {renderPreview(widget)}
        </div>
      </div>
    </div>
  )
}

/** Spacing, folded under the widget's own settings: open by itself when this widget already has its own. */
function SpacingFold({ widget, density, onOpts }) {
  const ownCount = Object.keys(resolveWidgetDensity(widget.opts?.density)).length
  const [open, setOpen] = useState(ownCount > 0)
  return (
    <div className={styles.fold} data-testid="widget-spacing">
      <button type="button" className={styles.foldBtn} aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <span>Spacing</span>
        <span className={styles.foldSub}>{ownCount ? `${ownCount} of its own` : 'Follows the board'}</span>
        <UIcon name="chevronDown" size={13} gold={false} className={open ? styles.foldChevOpen : styles.foldChev} />
      </button>
      {open && <LayoutSection widget={widget} density={density} onOpts={onOpts} />}
    </div>
  )
}

/** Spacing rows — this widget's own header and row room, each "Follow board" until set. */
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
        <span />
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

/** True when this widget differs from the board: its own colors / text (settings of its own), its own spacing,
 *  or it stepped out of "Match the chart". */
export function isOwnLook(w, theme, matchOn) {
  return isWidgetCustomized(w, theme) || (!!matchOn && !!w?.opts?.ownLook)
}

/** What "Back to board" writes: no own spacing, back in "Match the chart", and (where its settings are its own)
 *  no own colors. A widget whose settings are shared by its type keeps them: its panel's own Reset does those. */
export function backToBoardOpts(w) {
  const next = { ...(w?.opts || {}) }
  delete next.density
  delete next.ownLook
  if (settingsAreOwn(w?.type)) next.settings = null
  return next
}

/** The ONE row on top of every widget page (owner 12-09: "why do all these widgets have different things at the
 *  top?"). Same place, same look on every page: "Changed from the board" on the left only when it is, and one Reset on
 *  the right. The widget panels draw no reset of their own in here (useDockedPanel hands theirs over) and Watchlist /
 *  Scanner templates sit at the bottom, so nothing else competes for the top.
 *  Reset = back to the board's look (own spacing, own colors, out of Match the chart). A type whose settings are
 *  SHARED by all its widgets (Theme Tracker, Breadth…) also has those put back to their defaults by its panel. */
export function WidgetTopRow({ current, theme, onOptsFor, onPanelReset, labelOf }) {
  const ws = useWorkspace()
  const own = isOwnLook(current.w, theme, ws?.matchChart?.on)
  const shared = sharesSettings(current.w.type)
  const label = labelOf ? labelOf(current.w.type) : current.w.type
  const title = shared
    ? `Back to the board's look, and every ${label} setting to its default (all your ${label} widgets share them)`
    : 'Back to the board’s look: its own colors and spacing go'
  return (
    <div className={`${styles.status}${own ? ' ' + styles.statusOwn : ''}`} data-testid="widget-top-row">
      {own
        ? <span className={styles.statusText} data-testid="widget-status"><span className={styles.statusDot} aria-hidden="true" />Changed from the board</span>
        : <span className={styles.statusText} />}
      <button type="button" className={styles.ghostBtn} data-testid="widget-reset" title={title}
        disabled={!own && !shared}
        onClick={() => { onOptsFor(current.w.id, backToBoardOpts(current.w)); if (shared) onPanelReset?.() }}>Reset</button>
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

export default function WidgetSettingsWindow({ page, setPage, onClose, widgets, labelOf, iconOf, density,
  densityDom, theme, renderPreview, setSlotEl, onOptsFor, onShowTab, onPanelReset, renderPlace = null }) {
  const look = matchPreset(density)
  const matchOn = !!useWorkspace()?.matchChart?.on
  const savedLooks = useWidgetLook()?.savedLooks
  const savedId = look ? null : matchSavedLook(density, savedLooks || [])
  const lookLabel = look ? PRESETS.find(p => p.id === look)?.label
    : (savedId && savedLooks.find(l => l.id === savedId)?.name) || 'Your own mix'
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
  // Any page that is not a widget is Board look (old links to Headers / Rows / Charts / Frame land there too).
  const board = current ? null : BOARD_PAGES[0]

  // The live preview is a widget page's (owner 12-09): Board look uses the full width for its cards and settings.
  // Board shows one of the board's widgets live too (owner 12-09: "so much empty space"), switchable.
  const [boardPick, setBoardPick] = useState(null)
  const previewItem = current || items.find(i => i.key === boardPick) || items[0] || null

  // A widget page is ONE column (owner 12-09, "too much"): whether it follows the board, its own ⚙ panel, then its
  // Spacing folded away. No tabs, no Copy look to (Board → Colors themes every widget).
  const previewSlotId = previewItem?.slotId ?? null

  // The widget's size on the board (its frame), so the preview is true to size.
  const [size, setSize] = useState({ w: 420, h: 360 })
  useLayoutEffect(() => {
    if (!previewSlotId) return
    const el = document.querySelector(`[data-widget-id="${CSS.escape(previewSlotId)}"]`)
    const r = el?.getBoundingClientRect()
    if (r && r.width > 40 && r.height > 40) setSize(prev => (prev.w === Math.round(r.width) && prev.h === Math.round(r.height) ? prev : { w: Math.round(r.width), h: Math.round(r.height) }))
  }, [previewSlotId])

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
      // A colour picker, a choice list or the theme gallery closes first (each handles its own Escape).
      if (document.querySelector('[data-color-panel], [data-choice-menu], [data-uct-theme-gallery]')) return
      if (e.target?.closest?.('input, textarea')) { e.target.blur(); return }
      onClose()
    }
    return registerShortcuts({ 'widgetSettings.windowEscape': onKey })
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

  const preview = previewItem && !peek ? (
    <LivePreview widget={previewItem.tabId ? setActiveWidgetTab(previewItem.slot, previewItem.tabIndex) : previewItem.slot}
      size={size} renderPreview={renderPreview} densityDom={densityDom} theme={theme}
      label={current ? null : previewItem.label}
      picker={current || items.length < 2 ? null : (
        <span className={styles.previewPick} role="group" aria-label="Preview which widget">
          {items.slice(0, 6).map(i => (
            <button key={i.key} type="button" aria-pressed={i.key === previewItem.key}
              className={`${styles.previewPickBtn}${i.key === previewItem.key ? ' ' + styles.previewPickOn : ''}`}
              onClick={() => setBoardPick(i.key)}>{i.label}</button>
          ))}
        </span>
      )} />
  ) : null

  const title = current ? current.label : board ? board[1] : 'Widget settings'
  const sub = current
    ? (sharesSettings(current.w.type)
      ? `Shared by every ${labelOf(current.w.type)} widget you have. Changes show here and on your board.`
      : 'This widget only. Changes show here and on your board.')
    : `How every widget on this board looks · ${lookLabel}`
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
              <div className={styles.railGroup}>All widgets</div>
              {BOARD_PAGES.map(([id, label, icon]) => (
                <button key={id} type="button" role="tab" aria-selected={!current} tabIndex={!current ? 0 : -1}
                  className={`${ms.tab} ${!current ? ms.tabActive : ''}`} onClick={() => setPage(id)}>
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
                  {/* no category labels (owner 12-08): one flat list, still in Add widget order */}
                  {list.map(({ w, key, tabId, label }) => {
                    const custom = isOwnLook(w, theme, matchOn)
                    const on = current?.key === key
                    return (
                      <button key={key} type="button" role="tab" aria-selected={on} data-ws-widget={w.type}
                        tabIndex={on ? 0 : -1}
                        className={`${ms.tab} ${on ? ms.tabActive : ''}`} onClick={() => setPage(`w:${key}`)}>
                        <UIcon name={iconOf(w.type)} size={14} gold={false} aria-hidden="true" /><span>{label}</span>
                        {tabId && <span className={styles.railNote} title="One of several widgets in one spot, as tabs">tab</span>}
                        {custom && <span className={styles.customDot} title="Its own look, changed from the board" aria-label="its own look" />}
                      </button>
                    )
                  })}
                </div>
              ))}
              {charts > 0 && <div className={styles.railHint}>{charts === 1 ? 'Your chart is set in Chart settings.' : `Your ${charts} charts are set in Chart settings.`}</div>}
            </div>
            {/* No "Restore board look" foot (12-09): Board look's own Reset to Standard does it, in one place. */}
          </aside>
          <div className={ms.main}>
            <div className={styles.head} onPointerDown={peek ? undefined : startDrag}>
              <div>
                <div className={styles.headTitle}>{title}</div>
                <div className={styles.headSub}>{sub}</div>
              </div>
              <div className={styles.headBtns}>
                {(current || board) && (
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
                <div className={styles.inspectorCol}>
                  <WidgetTopRow current={current} theme={theme} onOptsFor={onOptsFor} onPanelReset={onPanelReset} labelOf={labelOf} />
                  <div className={styles.inspector} data-testid="widget-inspector">
                    {HAS_OWN_SETTINGS.has(current.w.type)
                      ? <div className={styles.slot} ref={setSlotEl} data-testid="widget-settings-slot" />
                      : (
                        <div className={styles.noOwn}>
                          <b>No colors of its own</b>
                          <span>{current.label} wears the board look. Its spacing can still differ, below.</span>
                        </div>
                      )}
                    <SpacingFold key={current.key} widget={current.w} density={density} onOpts={(o) => onOptsFor(current.w.id, o)} />
                    {/* a host's own rows for where the widget sits (the Screener's boards; /charts has none) */}
                    {renderPlace?.(current)}
                  </div>
                </div>
                {preview}
              </div>
            ) : (
              <div className={styles.widgetPage}>
                <div className={`${ms.body} ${styles.boardBody}`}>
                  <BoardPage ms={ms} />
                </div>
                {preview}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
