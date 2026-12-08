// Widget Settings — its own window (spike, 2026-12-07; owner: "its whole own section, like Canvas
// and Chart settings, findable on a board with no charts").
//
// Same frame as Chart settings (its left rail, header and body styles are reused as-is), with two
// kinds of page:
//   · Whole board — Looks (the 14-look gallery) and the four groups of board-wide settings.
//   · One page per widget on this board — the real widget drawn live on the left (a look-only second
//     render at its real size, scaled to fit), and on the right the widget's OWN ⚙ settings, docked
//     into the window (density/widgetDock): same rows, same saved values, and the board changes too.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import UIcon from '../../../components/ui/UIcon'
import WidgetSettingsSection from './WidgetSettingsSection'
import { GROUPS, matchPreset, PRESETS, DEFAULT_DENSITY } from './boardDensity'
import ms from '../../../components/chart/ChartSettingsModal.module.css'
import styles from './WidgetSettingsWindow.module.css'

// Widget types whose ⚙ has settings to dock. The rest follow the board look only (said on the page).
export const HAS_OWN_SETTINGS = new Set(['news', 'alerts', 'aisearch', 'calendar', 'notebook', 'optionsflow', 'profile',
  'tradeExchangeNews', 'researchLibrary', 'breadth', 'fundamentals', 'nhnl', 'nhnlPulse', 'scatter', 'volumescan',
  'themes'])
// Their ⚙ settings live inside the list picker (the rail); not docked into the window yet.
const IN_PICKER = new Set(['watchlist', 'scanner'])

const BOARD_PAGES = [
  ['looks', 'Looks', 'board'],
  ['headers', 'Headers and controls', 'columns'],
  ['rows', 'Rows and text', 'rows'],
  ['charts', 'Charts', 'chart'],
  ['frame', 'Frame', 'sliders'],
]

/** The real widget at its board size, scaled down to fit the preview area. */
function LivePreview({ widget, size, renderPreview, densityDom, theme }) {
  const areaRef = useRef(null)
  const [scale, setScale] = useState(1)
  useLayoutEffect(() => {
    const el = areaRef.current
    if (!el) return undefined
    const fit = () => {
      const pad = 28
      const s = Math.min((el.clientWidth - pad) / size.w, (el.clientHeight - pad) / size.h)
      setScale(Math.max(0.3, Math.min(1.3, s)))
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
        style={{ width: size.w, height: size.h, transform: `scale(${scale})` }} inert="">
        {renderPreview(widget)}
      </div>
    </div>
  )
}

export default function WidgetSettingsWindow({ page, setPage, onClose, widgets, labelOf, iconOf, density, setDensity,
  densityDom, theme, renderPreview, setSlotEl }) {
  const look = matchPreset(density)
  const lookLabel = look ? PRESETS.find(p => p.id === look)?.label : 'Your own mix'
  // Widgets on this board, charts excluded (they keep Chart settings); repeats numbered.
  const items = useMemo(() => {
    const seen = {}
    return widgets.filter(w => w.type !== 'chart').map(w => {
      seen[w.type] = (seen[w.type] || 0) + 1
      return { w, n: seen[w.type] }
    }).map(({ w, n }) => ({ w, label: labelOf(w.type) + (widgets.filter(x => x.type === w.type).length > 1 ? ` ${n}` : '') }))
  }, [widgets, labelOf])
  const charts = widgets.filter(w => w.type === 'chart').length

  const widgetId = page?.startsWith('w:') ? page.slice(2) : null
  const current = widgetId ? items.find(i => i.w.id === widgetId) : null
  const board = BOARD_PAGES.find(p => p[0] === page)

  // The widget's size on the board (its frame), so the preview is true to size.
  const [size, setSize] = useState({ w: 420, h: 360 })
  useLayoutEffect(() => {
    if (!widgetId) return
    const el = document.querySelector(`[data-widget-id="${CSS.escape(widgetId)}"]`)
    const r = el?.getBoundingClientRect()
    if (r && r.width > 40 && r.height > 40) setSize({ w: Math.round(r.width), h: Math.round(r.height) })
  }, [widgetId])

  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      if (document.querySelector('[data-color-panel], [data-choice-menu]')) return   // close those first
      onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  const title = current ? current.label : board ? board[1] : 'Widget settings'
  const sub = current
    ? (HAS_OWN_SETTINGS.has(current.w.type) ? 'This widget only. Changes show here and on your board.' : 'Follows the board look.')
    : page === 'looks' ? `Every widget on this board · ${lookLabel}` : 'Every widget on this board'

  return createPortal(
    <div className={styles.backdrop} onMouseDown={onClose} role="dialog" aria-modal="true" aria-label="Widget settings" data-testid="widget-settings-window">
      <div className={`${ms.panel} ${styles.win}`} onMouseDown={e => e.stopPropagation()}>
        <div className={ms.shell}>
          <aside className={`${ms.side} ${styles.side}`}>
            <div className={ms.header}><span className={ms.title}>Widget settings</span></div>
            <div className={`${ms.tabs} ${styles.rail}`} role="tablist" aria-orientation="vertical">
              <div className={styles.railGroup}>Whole board</div>
              {BOARD_PAGES.map(([id, label, icon]) => (
                <button key={id} type="button" role="tab" aria-selected={page === id}
                  className={`${ms.tab} ${page === id ? ms.tabActive : ''}`} onClick={() => setPage(id)}>
                  <UIcon name={icon} size={14} gold={false} aria-hidden="true" /><span>{label}</span>
                  {id === 'looks' && <span className={styles.railNote}>{lookLabel}</span>}
                </button>
              ))}
              <div className={styles.railGroup}>On this board</div>
              {items.length === 0 && <div className={styles.railEmpty}>No widgets yet</div>}
              {items.map(({ w, label }) => (
                <button key={w.id} type="button" role="tab" aria-selected={widgetId === w.id} data-ws-widget={w.type}
                  className={`${ms.tab} ${widgetId === w.id ? ms.tabActive : ''}`} onClick={() => setPage(`w:${w.id}`)}>
                  <UIcon name={iconOf(w.type)} size={14} gold={false} aria-hidden="true" /><span>{label}</span>
                  {w.opts?.settings && <span className={styles.customDot} title="Customized" />}
                </button>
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
            <div className={styles.head}>
              <div>
                <div className={styles.headTitle}>{title}</div>
                <div className={styles.headSub}>{sub}</div>
              </div>
              <button type="button" className={ms.close} onClick={onClose} aria-label="Close">✕</button>
            </div>
            {current ? (
              <div className={styles.widgetPage}>
                <LivePreview widget={current.w} size={size} renderPreview={renderPreview} densityDom={densityDom} theme={theme} />
                <div className={styles.inspector}>
                  {HAS_OWN_SETTINGS.has(current.w.type)
                    ? <div className={styles.slot} ref={setSlotEl} data-testid="widget-settings-slot" />
                    : IN_PICKER.has(current.w.type) ? (
                      <div className={styles.noOwn}>
                        <b>Settings are in its list picker</b>
                        <span>{current.label}'s colours and columns open from the gear inside its list picker. Moving them into this window is next.</span>
                      </div>
                    ) : (
                      <div className={styles.noOwn}>
                        <b>No settings of its own yet</b>
                        <span>{current.label} follows the board look. Change it under Looks or the board groups on the left.</span>
                        <button type="button" onClick={() => setPage('looks')}>Open Looks</button>
                      </div>
                    )}
                </div>
              </div>
            ) : (
              <div className={`${ms.body} ${styles.boardBody}`}>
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
