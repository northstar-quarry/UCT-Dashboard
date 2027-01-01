import { useState, useRef, useEffect, useLayoutEffect, useContext } from 'react'
import useKeepOnScreen from '../../hooks/useKeepOnScreen'
import { useLongPressBinder } from '../../components/mobile/useLongPress'
import MoreDoor from '../../components/mobile/MoreDoor'
import { createPortal } from 'react-dom'
import UIcon from '../../components/ui/UIcon'
import { WIDGET_TAB_PICKER_TYPES, WIDGET_TAB_MENU_LABEL } from './widgetTabs'
import { catalogMeta } from '../../widgets/registry'
import { HostWidgetsContext } from './hostWidgets'
import styles from './ChartsWorkspace.module.css'
import Input from '../../components/ui/Input'
import { nextGroup, isSuspendedGroup } from './colorGroups'
import useExtraGroupsEnabled from './useExtraGroupsEnabled'
import { HeaderShotButton } from './share/WidgetShotButton'

// 'N' = grey "not linked": the widget syncs its ticker with nothing. The cycle
// (A B C D [E F G H] N) comes from colorGroups.js — E-H only while
// CHARTS_EXTRA_GROUPS_ENABLED is on (COV-10 remainder).
// ⚰️ COV-10: the OFF cycle used to be retyped here as `COLORS` so the terminal rail could
// read it; that rail now reads colorGroups.js itself, and the literal is gone.

const SCROLL_NONE = Object.freeze({ over: false, atStart: true, atEnd: true })

export default function WidgetHeader({
  label, color, onColorChange, onRemove, onPopOut, atBottom = false, style,
  // Maximize (owner 2026-12-21): a chart widget can fill the whole board and go back, like a Multi Chart cell.
  onMaximize = null, maximized = false,
  // Widget-level tabs: one slot can hold several widgets of different types.
  tabs = null,          // widgetTabList() — [{id, isMain, type, label}] (base first)
  activeIndex = 0,      // 0 = base tab, 1..N = extra tabs
  onSelectTab,          // (index) => void
  onCloseTab,           // (tabId) => void
  onRenameTab,          // (tabId, name) => void — double-click a tab to rename it
  onMoveTab,            // (tabId, dir) => void — right-click a tab → Move left / right (owner 11-14)
  onAddTab,             // (type) => void — add a new tab of this widget type
  tabsOnly = false,     // merged mode: render ONLY the tab strip (no header chrome)
  // Chart widget's integrated header (/charts board): the chart has NO header bar of its
  // own — its identity row hosts the chrome. 'dot' renders ONLY the link-colour button,
  // 'controls' ONLY the window controls (add tab · float · pop out · close). null (default)
  // = the full header bar, unchanged for every other widget.
  part = null,
  // 'uct' = the /charts board's header (chart-widget style); null = the classic bar.
  look = null,
  icon = null,          // (look='uct') the widget's catalog icon name
  slotRef = null,       // (look='uct') callback ref for the one-row slot (uctHeaderSlot.js)
  ctrlSlotRef = null,   // (look='uct') callback ref for the gear slot at the start of the controls
  iconOnly = false,     // (look='uct') show the icon alone — the name stays for screen readers
  // In-canvas float: pop a widget off the grid to float on top of another widget.
  onFloat,              // (grid mode) => pop this widget out to a floating panel
  floating = false,     // true while this header is inside a floating panel
  onDock,               // (floating) => dock back into the grid as its own widget
  floatTabTargets = [], // (floating) [{id,label}] widgets it can be moved into as a tab
  onFloatToTab,         // (floating) (targetId) => move this widget into that widget's tabs
  linkedToChart = false, // (floating) a grey dot that still follows ONE chart, itself not linked (FloatingListWindow)
  onHeaderDragStart,    // (floating) pointerdown on the grip → the panel begins dragging
  onShot = null,        // (button) => open the "share a picture" window (share/widgetShotContext.js)
}) {
  const extraGroupsOn = useExtraGroupsEnabled()
  const host = useContext(HostWidgetsContext)   // the page's own widget types, offered as tabs too (hostWidgets.js)
  const addTypes = host?.tabTypes || WIDGET_TAB_PICKER_TYPES   // what "Add a tab" lists
  // A stored E-H while the flag is off: kept, shown grey, and SAID — never a silent
  // fifth group (colorGroups.effectiveGroup).
  const suspended = isSuspendedGroup(color, extraGroupsOn)
  const isNone = color === 'N'
  const noneSaid = linkedToChart ? 'Linked to the chart it was opened on. Click to link to a color group instead.' : null
  const [addOpen, setAddOpen] = useState(false)
  const [addPos, setAddPos] = useState(null)         // fixed-position anchor for the portaled menu
  const addBtnRef = useRef(null)
  // The UCT bar drags by a NATIVE listener while floating: a widget portals its own title and controls into the bar, and
  // React sends a portal's events up the widget's tree, never to the bar around them, so most of it did not drag.
  const uctBarRef = useRef(null)
  const dragStartRef = useRef(onHeaderDragStart)
  useLayoutEffect(() => { dragStartRef.current = onHeaderDragStart })
  useEffect(() => {
    const bar = uctBarRef.current
    if (!floating || look !== 'uct' || !bar) return undefined
    const down = (e) => {
      if (e.button || e.target.closest?.('button, input, textarea, a, select, [role="tab"], [role="button"]')) return
      dragStartRef.current?.(e)
    }
    bar.addEventListener('pointerdown', down)
    return () => bar.removeEventListener('pointerdown', down)
  }, [floating, look])
  // Move-into-another-widget's-tabs menu (floating mode) — portaled + fixed like addControl.
  const [floatTabOpen, setFloatTabOpen] = useState(false)
  const [floatTabPos, setFloatTabPos] = useState(null)
  const floatTabBtnRef = useRef(null)
  const [confirmCloseId, setConfirmCloseId] = useState(null)
  const confirmTimer = useRef(null)
  useEffect(() => () => clearTimeout(confirmTimer.current), [])
  // Inline rename (double-click a tab).
  const [editingId, setEditingId] = useState(null)
  const [draft, setDraft] = useState('')
  const renameInputRef = useRef(null)
  useEffect(() => {
    if (editingId && renameInputRef.current) { renameInputRef.current.focus(); renameInputRef.current.select() }
  }, [editingId])
  const startRename = (tab) => { setConfirmCloseId(null); setEditingId(tab.id); setDraft(tab.label) }
  const commitRename = () => {
    if (editingId != null) onRenameTab?.(editingId, draft)
    setEditingId(null); setDraft('')
  }
  // Only render the tab strip once there's ≥1 EXTRA tab, so a plain single-widget
  // slot looks exactly as before (just the new "+" add-tab affordance appears).
  const showTabs = Array.isArray(tabs) && tabs.length > 1

  // Horizontal scroll state for the tab strip: when more tabs are open than fit,
  // chevrons appear on each side so every tab (incl. its close ×) stays reachable.
  const stripRef = useRef(null)
  const [scroll, setScrollState] = useState(SCROLL_NONE)
  const scrollRef = useRef(SCROLL_NONE)
  // (a functional updater still renders the header to find "no change"; the last stored value, read here, does not)
  const setScroll = (next) => {
    const p = scrollRef.current
    if (p.over === next.over && p.atStart === next.atStart && p.atEnd === next.atEnd) return
    scrollRef.current = next
    setScrollState(next)
  }
  // ⚡ (2026-12-04, the owner's board: a tab press 40-112 ms, its click handler 17-55 ms, the largest single cost this
  // effect) MEASURED WHEN THE STRIP'S TABS CHANGE, NOT ON EVERY TAB PRESS, AND STORED ONLY WHEN IT CHANGED. It ran on
  // `activeIndex` and `tabs` (a new array each press), read scrollWidth inside the commit (a forced layout of the whole
  // board) and always stored a NEW object, so every press rendered and committed the header twice. A press changes which
  // tab is gold, not how wide the strip is: the scroll listener and the ResizeObserver keep the chevrons right after it.
  const tabsKey = showTabs ? JSON.stringify(tabs.map((t) => [t?.id ?? null, t?.label ?? ''])) : ''
  useLayoutEffect(() => {
    const el = stripRef.current
    if (!showTabs || !el) { setScroll(SCROLL_NONE); return }
    const win = el.ownerDocument?.defaultView || window
    const update = () => {
      const over = el.scrollWidth > el.clientWidth + 1
      const atStart = el.scrollLeft <= 1
      const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 1
      setScroll({ over, atStart, atEnd })
    }
    update()
    el.addEventListener('scroll', update, { passive: true })
    win.addEventListener('resize', update)
    let ro
    try { ro = new win.ResizeObserver(update); ro.observe(el) } catch { /* no RO */ }
    return () => { el.removeEventListener('scroll', update); win.removeEventListener('resize', update); if (ro) ro.disconnect() }
  }, [showTabs, tabsKey])   // eslint-disable-line react-hooks/exhaustive-deps
  const scrollBy = (dir) => stripRef.current?.scrollBy({ left: dir * Math.max(80, stripRef.current.clientWidth * 0.6), behavior: 'smooth' })

  // The add-tab menu is portaled to the button's OWN document (so it works inside a
  // popped-out window too) and positioned `fixed`, because the widget itself is
  // overflow:hidden and would otherwise clip a dropdown on a short widget.
  useLayoutEffect(() => {
    const btn = addBtnRef.current
    if (!addOpen || !btn) { setAddPos(null); return }
    const doc = btn.ownerDocument
    const win = doc.defaultView || window
    const place = () => {
      const r = btn.getBoundingClientRect()
      const W = 224  // .wtabAddMenu.tbMenu: the longest name beside the scrollbar
      const left = Math.max(6, Math.min(r.right - W, win.innerWidth - W - 6))
      // Under the button, or over it when it does not fit there and that side has more room; never
      // taller than its side, so the last type can always be scrolled to.
      const tall = 33 * addTypes.length + 42, under = win.innerHeight - r.bottom - 10, over = r.top - 10
      const spot = tall > under && over > under ? { bottom: Math.round(win.innerHeight - r.top + 4), maxHeight: Math.round(over) } : { top: Math.round(r.bottom + 4), maxHeight: Math.round(under) }
      // Capture the portal target here (the button's own document) so the render
      // path never has to read a ref — works in popped-out windows too.
      setAddPos({ style: { left: Math.round(left), ...spot }, target: doc.body })
    }
    place()
    win.addEventListener('resize', place)
    win.addEventListener('scroll', place, true)
    return () => { win.removeEventListener('resize', place); win.removeEventListener('scroll', place, true) }
  }, [addOpen, addTypes])

  // Close on any outside click / Escape.
  useEffect(() => {
    if (!addOpen) return
    const doc = addBtnRef.current?.ownerDocument || document
    const onDown = (e) => {
      if (addBtnRef.current?.contains(e.target)) return
      if (e.target.closest?.('[data-wtab-add-menu]')) return
      setAddOpen(false)
    }
    const onKey = (e) => { if (e.key === 'Escape') setAddOpen(false) }
    doc.addEventListener('mousedown', onDown, true)
    doc.addEventListener('keydown', onKey)
    return () => { doc.removeEventListener('mousedown', onDown, true); doc.removeEventListener('keydown', onKey) }
  }, [addOpen])

  // Position + outside-close for the "move into another widget's tabs" menu
  // (floating mode) — same portaled/fixed approach as the add-tab menu so it can't
  // be clipped by the floating panel's overflow:hidden.
  useLayoutEffect(() => {
    const btn = floatTabBtnRef.current
    if (!floatTabOpen || !btn) { setFloatTabPos(null); return }
    const doc = btn.ownerDocument
    const win = doc.defaultView || window
    const place = () => {
      const r = btn.getBoundingClientRect()
      const W = 180
      const left = Math.max(6, Math.min(r.right - W, win.innerWidth - W - 6))
      setFloatTabPos({ top: Math.round(r.bottom + 4), left: Math.round(left), target: doc.body })
    }
    place()
    win.addEventListener('resize', place)
    win.addEventListener('scroll', place, true)
    return () => { win.removeEventListener('resize', place); win.removeEventListener('scroll', place, true) }
  }, [floatTabOpen])
  useEffect(() => {
    if (!floatTabOpen) return
    const doc = floatTabBtnRef.current?.ownerDocument || document
    const onDown = (e) => {
      if (floatTabBtnRef.current?.contains(e.target)) return
      if (e.target.closest?.('[data-float-tab-menu]')) return
      setFloatTabOpen(false)
    }
    const onKey = (e) => { if (e.key === 'Escape') setFloatTabOpen(false) }
    doc.addEventListener('mousedown', onDown, true)
    doc.addEventListener('keydown', onKey)
    return () => { doc.removeEventListener('mousedown', onDown, true); doc.removeEventListener('keydown', onKey) }
  }, [floatTabOpen])

  // Right-click a tab (owner 11-14): a small menu — Rename · Move left · Move right · Close tab.
  // Portaled to the tab's own document (popped-out windows too), fixed at the pointer.
  const [tabMenu, setTabMenu] = useState(null)   // { id, x, y, target }
  const tabMenuRef = useRef(null)
  useKeepOnScreen(tabMenuRef, !!tabMenu)   // by its measured size (it was clamped by an assumed 176 x 150)
  useEffect(() => {
    if (!tabMenu) return undefined
    const doc = tabMenu.target.ownerDocument
    const onDown = (e) => { if (!tabMenuRef.current?.contains(e.target)) setTabMenu(null) }
    const onKey = (e) => { if (e.key === 'Escape') setTabMenu(null) }
    const onAway = () => setTabMenu(null)
    doc.addEventListener('mousedown', onDown, true)
    doc.addEventListener('keydown', onKey)
    doc.defaultView?.addEventListener('blur', onAway)
    doc.defaultView?.addEventListener('resize', onAway)
    return () => {
      doc.removeEventListener('mousedown', onDown, true)
      doc.removeEventListener('keydown', onKey)
      doc.defaultView?.removeEventListener('blur', onAway)
      doc.defaultView?.removeEventListener('resize', onAway)
    }
  }, [tabMenu])
  // Touch: a 500 ms hold on a tab opens the same menu (iOS never fires contextmenu).
  const tabPressFor = useLongPressBinder()
  const openTabMenu = (e, tab) => {
    e.preventDefault()
    e.stopPropagation()
    setTabMenu({
      id: tab.id,
      x: Math.max(6, e.clientX),
      y: Math.max(6, e.clientY + 2),
      target: e.currentTarget.ownerDocument.body,
    })
  }

  // Two-stage close so a stray click can't nuke a tab.
  const handleCloseClick = (tabId) => {
    if (confirmCloseId === tabId) { clearTimeout(confirmTimer.current); setConfirmCloseId(null); onCloseTab?.(tabId); return }
    clearTimeout(confirmTimer.current)
    setConfirmCloseId(tabId)
    confirmTimer.current = setTimeout(() => setConfirmCloseId(null), 3000)
  }

  // The scrollable tab strip (chips + overflow chevrons). Shared by the full
  // header and merged mode's tabs-only bar, so switching/renaming/closing tabs
  // works in both — merged mode just drops the surrounding header chrome.
  const menuTab = tabMenu ? tabs?.find(t => t.id === tabMenu.id) : null
  const activeTabEntry = tabs?.find((t, i) => (Number.isInteger(t.index) ? t.index : i) === activeIndex) || null
  const menuPos = menuTab ? tabs.indexOf(menuTab) : -1
  const tabMenuEl = menuTab ? createPortal(
    <div ref={tabMenuRef} className={styles.wtabCtxMenu} style={{ left: tabMenu.x, top: tabMenu.y }} role="menu" aria-label={`${menuTab.label} tab`}
      // touch-menu: none here: this only keeps the browser's own menu off the drag bar
      onContextMenu={(e) => e.preventDefault()}>
      {onRenameTab && (
        <button type="button" role="menuitem" className={styles.wtabCtxItem}
          onClick={() => { setTabMenu(null); startRename(menuTab) }}>
          <UIcon name="edit" size={13} gold={false} aria-hidden="true" /><span>Rename</span>
        </button>
      )}
      {onMoveTab && (<>
        <button type="button" role="menuitem" className={styles.wtabCtxItem} disabled={menuPos <= 0}
          onClick={() => { setTabMenu(null); onMoveTab(menuTab.id, -1) }}>
          <UIcon name="chevronLeft" size={13} gold={false} aria-hidden="true" /><span>Move left</span>
        </button>
        <button type="button" role="menuitem" className={styles.wtabCtxItem} disabled={menuPos >= tabs.length - 1}
          onClick={() => { setTabMenu(null); onMoveTab(menuTab.id, 1) }}>
          <UIcon name="chevronRight" size={13} gold={false} aria-hidden="true" /><span>Move right</span>
        </button>
      </>)}
      {!menuTab.isMain && onCloseTab && (<>
        <div className={styles.wtabCtxDivider} role="separator" />
        <button type="button" role="menuitem" className={styles.wtabCtxItem}
          onClick={() => { setTabMenu(null); onCloseTab(menuTab.id) }}>
          <UIcon name="x" size={13} gold={false} aria-hidden="true" /><span>Close tab</span>
        </button>
      </>)}
    </div>,
    tabMenu.target,
  ) : null

  const tabRegion = showTabs ? (
        <div className={styles.wtabRegion}>
          {scroll.over && (
            <button
              type="button"
              className={styles.wtabScroll}
              onClick={() => scrollBy(-1)}
              disabled={scroll.atStart}
              aria-label="Scroll tabs left"
              title="Scroll tabs left"
            >‹</button>
          )}
          <div className={styles.wtabStrip} ref={stripRef} role="tablist" aria-label="Widget tabs" data-guide="workspace.widgetTabs">
            {tabs.map((tab, i) => {
              const si = Number.isInteger(tab.index) ? tab.index : i   // storage index (strip order may differ)
              const active = si === activeIndex
              const editing = editingId === tab.id
              return (
                <div
                  key={tab.id}
                  role="tab"
                  aria-selected={active}
                  className={`${styles.wtabChip}${active ? ' ' + styles.wtabChipActive : ''}`}
                  onClick={() => { if (!editing) { setConfirmCloseId(null); onSelectTab?.(si) } }}
                  {...tabPressFor((e) => openTabMenu(e, tab))}
                  onDoubleClick={() => onRenameTab && startRename(tab)}
                  title={`${tab.label} tab — right-click for options`}
                >
                  {editing ? (
                    <Input aria-label="Rename tab"
                      ref={renameInputRef}
                      className={styles.wtabRename}
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') { e.preventDefault(); commitRename() }
                        else if (e.key === 'Escape') { e.preventDefault(); setEditingId(null); setDraft('') }
                      }}
                      onBlur={commitRename}
                      maxLength={24}
                      placeholder="Name"
                    />
                  ) : (
                    // data-label: the bold width is reserved (CSS), so selecting a tab never shifts the strip
                    <span className={styles.wtabLabel} data-label={tab.label}>{tab.label}</span>
                  )}
                  {/* uct look (owner 11-14): no × on the tabs — Close tab is in the right-click
                      menu, so it can never be hit by accident. Old look: the active tab's ×. */}
                  {!tab.isMain && active && look !== 'uct' && !editing && (
                    <span
                      data-guide="workspace.widgetTabClose"
                      className={`${styles.wtabClose}${confirmCloseId === tab.id ? ' ' + styles.wtabCloseConfirm : ''}`}
                      role="button"
                      aria-label={confirmCloseId === tab.id ? `Confirm close ${tab.label} tab` : `Close ${tab.label} tab`}
                      title={confirmCloseId === tab.id ? 'Click again to close tab' : 'Close tab'}
                      onClick={(e) => { e.stopPropagation(); handleCloseClick(tab.id) }}
                    >{confirmCloseId === tab.id ? '✓' : '×'}</span>
                  )}
                </div>
              )
            })}
          </div>
          {scroll.over && (
            <button
              type="button"
              className={styles.wtabScroll}
              onClick={() => scrollBy(1)}
              disabled={scroll.atEnd}
              aria-label="Scroll tabs right"
              title="Scroll tabs right"
            >›</button>
          )}
          {/* Touch: the visible door to the open tab's menu (the hold above is invisible). The same openTabMenu. */}
          {activeTabEntry && (
            <MoreDoor label={`${activeTabEntry.label} tab`} onOpen={(e) => openTabMenu(e, activeTabEntry)} />
          )}
          {tabMenuEl}
        </div>
  ) : null

  const addControl = onAddTab ? (
    <>
      <button
        ref={addBtnRef}
        type="button"
        className={styles.wtabAdd}
        onClick={() => setAddOpen(o => !o)}
        // aria-expanded also keeps a Show-on-hover header open while this menu is (boardDensity.css).
        aria-haspopup="menu"
        aria-expanded={addOpen}
        data-guide="widget.addTab"
        aria-label="Add a tab to this widget"
        title="Add a tab — hold multiple widgets in this one slot"
      >{part || look === 'uct' ? <UIcon name="plus" size={16} strokeWidth={1.9} gold={false} /> : '+'}</button>
      {addOpen && addPos && createPortal(
        <div
          data-wtab-add-menu
          // Owner 11-14: the board's menu style (the Widgets / Layouts / Tools look) — always
          // dark like every other board menu, so it no longer takes the widget's canvas colour.
          className={`${styles.wtabAddMenu} ${styles.tbMenu}`}
          style={addPos.style}
        >
          <div className={styles.addMenuGroupLabel}>Add a tab</div>
          {addTypes.map(t => (
            <button
              key={t}
              type="button"
              className={styles.addMenuItem}
              onClick={() => { onAddTab(t); setAddOpen(false) }}
            >
              <span className={styles.tbGlyph} aria-hidden="true"><UIcon name={(WIDGET_TAB_MENU_LABEL[t] ? null : host?.types[t]?.icon) || catalogMeta(t).icon} size={15} /></span>
              <span className={styles.tbLbl}>{WIDGET_TAB_MENU_LABEL[t] || host?.types[t]?.label || t}</span>
            </button>
          ))}
        </div>,
        addPos.target,
      )}
    </>
  ) : null

  // Merged mode: no header chrome (drag grip / color dot / close), just the tab
  // strip floating at the top-left so multi-tab slots stay switchable without
  // breaking the seamless merged look. Nothing renders for a single-tab slot.
  // ── Chart widget integrated header pieces (see the `part` prop) ──
  if (part === 'dot') {
    return (
        <button
          type="button"
          className={`${styles.colorDot} ${styles[`colorDot${suspended ? 'N' : color}`]} charts-no-drag`}
          onClick={() => onColorChange(nextGroup(color, extraGroupsOn))}
          data-group-suspended={suspended ? color : undefined}
          data-guide="widget.link"
          aria-label={suspended
            ? `Group ${color} is switched off: not linked — click to pick a color group`
            : isNone ? 'Not linked (grey) — click to link to a color group' : `Color group ${color} (click to cycle)`}
          title={suspended
            ? `Group ${color} is switched off: not linked. This widget keeps group ${color} in the saved layout and links again when extra groups are on. Click to pick a color group.`
            : isNone
            ? 'Not linked — this widget’s ticker syncs with nothing. Click to cycle to a color group.'
            : `Color group ${color} — click to cycle (grey = not linked)`}
        />
    )
  }
  // Maximize / restore — the same expand / collapse icons as a Multi Chart cell.
  const maximizeBtn = onMaximize ? (
    <button
      type="button"
      className={styles.popOutBtn}
      onClick={onMaximize}
      data-guide="widget.maximize"
      aria-pressed={maximized}
      aria-label={maximized ? 'Restore board' : 'Maximize this chart'}
      title={maximized ? 'Restore board: show every widget again' : 'Maximize this chart to fill the board'}
    ><UIcon name={maximized ? 'collapse' : 'expand'} size={14} gold={false} /></button>
  ) : null
  if (part === 'controls') {
    // Grid mode only (WidgetHost never integrates a floating widget). The group is
    // charts-no-drag, so the gaps between buttons can't start a widget drag.
    return (
      <span className={`${styles.ctrlGroup} charts-no-drag`} data-guide="widget.controls">
        <HeaderShotButton onShot={onShot} className={styles.popOutBtn} />
        {addControl}
        {onFloat && (
          <button
            type="button"
            className={styles.popOutBtn}
            onClick={onFloat}
            data-guide="widget.float"
            aria-label="Float widget on top of another"
            title="Pop out to float on top of another widget (e.g. onto a chart)"
          ><UIcon name="copy" size={15} strokeWidth={1.9} gold={false} /></button>
        )}
        {onPopOut && (
          <button
            type="button"
            className={styles.popOutBtn}
            onClick={onPopOut}
            data-guide="widget.popOut"
            aria-label="Pop out widget"
            title="Open this widget in its own window you can drag to another monitor"
          ><UIcon name="newWindow" size={15} strokeWidth={1.9} gold={false} /></button>
        )}
        {/* Owner 2026-12-23: maximize sits last before close, where a Multi Chart cell has it (far right). */}
        {maximizeBtn}
        {onRemove && (
          <button
            type="button"
            className={styles.closeBtn}
            onClick={onRemove}
            data-guide="widget.close"
            aria-label="Close widget"
            title="Remove this widget"
          ><UIcon name="x" size={15} strokeWidth={1.9} gold={false} /></button>
        )}
      </span>
    )
  }

  // The full header's window controls (+ · float · pop out · dock · move-to-tab · close).
  // iconic=false renders the classic glyphs exactly as before; true = the UCT header's icons.
  const ico = (name) => <UIcon name={name} size={15} strokeWidth={1.9} gold={false} />
  const windowButtons = (iconic) => (
    <>
      <HeaderShotButton onShot={onShot} className={styles.popOutBtn} />
      {addControl}
      {/* Grid mode: pop this widget out to float on top of another widget. */}
      {!floating && onFloat && (
        <button
          type="button"
          className={styles.popOutBtn}
          onClick={onFloat}
          data-guide="widget.float"
          aria-label="Float widget on top of another"
          title="Pop out to float on top of another widget (e.g. onto a chart)"
        >{iconic ? ico('copy') : '▣'}</button>
      )}
      {!floating && onPopOut && (
        <button
          type="button"
          className={styles.popOutBtn}
          onClick={onPopOut}
          data-guide="widget.popOut"
          aria-label="Pop out widget"
          title="Open this widget in its own window you can drag to another monitor"
        >{iconic ? ico('newWindow') : '⧉'}</button>
      )}
      {/* Floating: dock back to the grid. */}
      {floating && onDock && (
        <button
          type="button"
          className={styles.popOutBtn}
          onClick={onDock}
          aria-label="Dock widget into the grid"
          title="Dock back into the grid as its own widget"
        >{iconic ? ico('board') : '⊞'}</button>
      )}
      {/* Floating: move this widget into another widget's tab group. */}
      {floating && onFloatToTab && floatTabTargets.length > 0 && (
        <>
          <button
            ref={floatTabBtnRef}
            type="button"
            className={styles.popOutBtn}
            onClick={() => setFloatTabOpen(o => !o)}
            aria-label="Move into another widget's tabs"
            title="Move into another widget's tabs"
          >{iconic ? ico('columns') : '⧉'}</button>
          {floatTabOpen && floatTabPos && createPortal(
            <div
              data-float-tab-menu
              className={`${styles.wtabAddMenu} ${styles.tbMenu}`}
              style={{ top: floatTabPos.top, left: floatTabPos.left, minWidth: 180 }}
            >
              {floatTabTargets.map(t => (
                <button
                  key={t.id}
                  type="button"
                  className={styles.addMenuItem}
                  onClick={() => { onFloatToTab(t.id); setFloatTabOpen(false) }}
                >{t.label}</button>
              ))}
            </div>,
            floatTabPos.target,
          )}
        </>
      )}
      {/* Close only when there IS somewhere to close TO — same idiom as the float /
          pop-out / dock controls above, and as Watchlists' back button. A host that
          owns exactly two widgets (the breadth drill modal, which closes as a unit)
          passes no onRemove and gets no dead ✕. Every /charts + mobile call site
          passes one, so nothing on the board loses its close button. */}
      {maximizeBtn}
      {onRemove && (
        <button
          type="button"
          className={styles.closeBtn}
          onClick={onRemove}
          data-guide="widget.close"
          aria-label="Close widget"
          title="Remove this widget"
        >{iconic ? ico('x') : <UIcon name="x" size={13} />}</button>
      )}
    </>
  )

  const linkDot = (
    <button
      type="button"
      className={`${styles.colorDot} ${styles[`colorDot${suspended ? 'N' : color}`]} charts-no-drag`}
      onClick={() => onColorChange(nextGroup(color, extraGroupsOn))}
      data-group-suspended={suspended ? color : undefined}
      data-guide="widget.link"
      aria-label={suspended
        ? `Group ${color} is switched off: not linked — click to pick a color group`
        : isNone ? noneSaid || 'Not linked (grey) — click to link to a color group' : `Color group ${color} (click to cycle)`}
      title={suspended
        ? `Group ${color} is switched off: not linked. This widget keeps group ${color} in the saved layout and links again when extra groups are on. Click to pick a color group.`
        : isNone
        ? noneSaid || 'Not linked — this widget’s ticker syncs with nothing. Click to cycle to a color group.'
        : `Color group ${color} — click to cycle (grey = not linked)`}
    />
  )

  // ── UCT header (look='uct', the /charts board — owner 11-13): the chart widget's
  // "one surface" style for every widget. [icon + link badge] Title (or the tab strip)
  // · · · [+ float pop-out close]. Same drag handle, same controls, same handlers. ──
  if (look === 'uct') {
    return (
      <div
        ref={uctBarRef}
        className={`${styles.widgetHeader} ${styles.uctHeader}${atBottom ? ' ' + styles.widgetHeaderBottom : ''}${!floating ? ' charts-widget-drag-handle' : ''}`}
        style={{ ...(style || {}), cursor: 'grab' }}
        data-guide="widget.headerBar"
        data-uct-header=""
      >
        <span className={styles.uctIdent}>
          {icon && <span className={styles.uctIconWrap} data-uct-icon=""><UIcon name={icon} size={17} strokeWidth={1.8} gold={false} /></span>}
          {linkDot}
        </span>
        {/* Icon-only header: the hairline after the icon stays at every width (owner 11-13). */}
        {/* the hairline after the icon stays with tabs too (owner 11-14) */}
        {(iconOnly || tabRegion) && <span className={styles.uctIdentSep} aria-hidden="true" />}
        {tabRegion || (
          <>
            <span className={iconOnly ? styles.widgetLabel : styles.uctTitle} data-uct-title="">{label}</span>
            {slotRef && <span className={styles.uctSlot} ref={slotRef} data-uct-slot="" />}
            <span className={styles.headerSpacer} />
          </>
        )}
        <span className={`${styles.ctrlGroup} ${styles.uctCtrl} charts-no-drag`} data-guide="widget.controls">
          {ctrlSlotRef && <span className={styles.uctCtrlSlot} ref={ctrlSlotRef} data-uct-ctrl-slot="" />}
          {windowButtons(true)}
        </span>
      </div>
    )
  }

  if (tabsOnly) {
    if (!tabRegion) return null
    return <div className={styles.wtabMergedBar}>{tabRegion}</div>
  }

  return (
    // The ENTIRE header is the drag handle — grab anywhere in the top border to move
    // the widget (grid mode via RGL's `charts-widget-drag-handle`; floating mode via
    // onHeaderDragStart). The old ⋮⋮ grip dots are gone; the color dot sits top-left
    // where they were. Interactive controls carry `charts-no-drag` (+ RGL's
    // draggableCancel exempts every <button>) so a click on them acts, never drags.
    <div
      className={`${styles.widgetHeader}${atBottom ? ' ' + styles.widgetHeaderBottom : ''}${!floating ? ' charts-widget-drag-handle' : ''}`}
      style={{ ...(style || {}), cursor: 'grab' }}
      data-guide="widget.headerBar"
      onPointerDown={floating ? (e) => {
        if (e.target.closest('button, input, textarea, a, select, [role="tab"]')) return
        onHeaderDragStart?.(e)
      } : undefined}
    >
      <button
        type="button"
        className={`${styles.colorDot} ${styles[`colorDot${suspended ? 'N' : color}`]} charts-no-drag`}
        onClick={() => onColorChange(nextGroup(color, extraGroupsOn))}
        data-group-suspended={suspended ? color : undefined}
        data-guide="widget.link"
        aria-label={suspended
          ? `Group ${color} is switched off: not linked — click to pick a color group`
          : isNone ? 'Not linked (grey) — click to link to a color group' : `Color group ${color} (click to cycle)`}
        title={suspended
          ? `Group ${color} is switched off: not linked. This widget keeps group ${color} in the saved layout and links again when extra groups are on. Click to pick a color group.`
          : isNone
          ? 'Not linked — this widget’s ticker syncs with nothing. Click to cycle to a color group.'
          : `Color group ${color} — click to cycle (grey = not linked)`}
      />
      {tabRegion || (
        <>
          <span className={styles.widgetLabel}>{label}</span>
          <span className={styles.headerSpacer} />
        </>
      )}
      {windowButtons(false)}
    </div>
  )
}
