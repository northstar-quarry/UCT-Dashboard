// app/src/pages/screener/shell/IndicatorColumnsPicker.jsx
//
// H15 (2026-11-29) - A SAVED INDICATOR AS A SCREENER COLUMN.
//
// The member picks any of their saved indicators' outputs (or a UCT house indicator) as a column of the results
// table. The cells are G11's (`POST /api/user-definitions/columns`, `api/services/indicator_columns.py`): the value,
// or yes / no for a signal, on the newest CLOSED daily bar, computed on the server lane the alerts and scans use,
// and a cell it cannot compute says why by name. The columns are the member's own view: they never enter the
// screener's server query (which refuses a column it does not declare), and the choice is kept in this browser.
//
// A saved indicator as a FILTER is the scan evaluator's door, already on this page: the Screener menu's saved
// formulas (`ScreensManager`, `onUseScan`), each a `scan` filter the server evaluates (`scan_evaluator`).
import { useEffect, useRef, useState } from 'react'
import { useIndicatorColumnCatalog } from '../../../hooks/useIndicatorColumns'
import { isIndicatorColumnKey } from '../../watchlist/indicatorColumns'
import Checkbox from '../../../components/ui/Checkbox'

export const STORAGE_KEY = 'uct.screener.indicatorColumns'
/** The server computes at most this many indicator columns per table (`indicator_columns.MAX_COLUMNS`). */
export const MAX_INDICATOR_COLUMNS = 8

/** The member's indicator columns, as kept in this browser (only well-formed keys, at most the cap). */
export function readIndicatorColumns(storage = globalThis.localStorage) {
  try {
    const raw = JSON.parse((storage && storage.getItem(STORAGE_KEY)) || '[]')
    return Array.isArray(raw) ? [...new Set(raw.filter(isIndicatorColumnKey))].slice(0, MAX_INDICATOR_COLUMNS) : []
  } catch {
    return []
  }
}

export function writeIndicatorColumns(keys, storage = globalThis.localStorage) {
  try { storage && storage.setItem(STORAGE_KEY, JSON.stringify(keys)) } catch { /* private mode: kept for the visit */ }
}

const S = {
  wrap: { position: 'relative', display: 'inline-block' },
  panel: {
    position: 'absolute', zIndex: 30, top: 'calc(100% + 4px)', left: 0, width: 'min(320px, 92vw)', maxHeight: 360,
    overflowY: 'auto', padding: 8, borderRadius: 8, background: 'var(--bg-elevated, #1c1c1f)',
    border: '1px solid var(--border, rgba(255,255,255,0.12))', boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
  },
  group: { margin: '6px 0 2px', fontSize: 11, opacity: 0.7, textTransform: 'uppercase', letterSpacing: 0.5 },
  item: { display: 'flex', alignItems: 'center', gap: 8, minHeight: 32, fontSize: 12.5, cursor: 'pointer', overflowWrap: 'anywhere' },
  note: { margin: '4px 0', fontSize: 11.5, opacity: 0.8 },
  sub: { margin: '4px 0 0', fontSize: 12, fontWeight: 600, opacity: 0.9, overflowWrap: 'anywhere' },
  link: { background: 'none', border: 0, padding: 0, color: 'var(--ut-gold)', cursor: 'pointer', fontSize: 11.5, textDecoration: 'underline' },
}

/**
 * @param {object} props
 * @param {string[]} props.value the chosen indicator column keys
 * @param {Function} props.onChange `(keys) => void`
 * @param {string} [props.className] the toolbar button's class
 */
export default function IndicatorColumnsPicker({ value, onChange, className, conditions = [], settingsKeys = [],
  onRemoveCondition = null, onResetSettings = null }) {
  const [open, setOpen] = useState(false)
  const catalog = useIndicatorColumnCatalog(open)
  const ref = useRef(null)
  useEffect(() => {
    if (!open) return undefined
    const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false) }
    document.addEventListener('mousedown', onDown)
    return () => { document.removeEventListener('mousedown', onDown) }
  }, [open])
  const chosen = Array.isArray(value) ? value : []
  // ⭐ (2026-12-12, plan item 4) yes/no condition columns ("Scan with my indicator") share the server's 8
  const conds = Array.isArray(conditions) ? conditions : []
  const atMine = new Set(Array.isArray(settingsKeys) ? settingsKeys : [])
  const used = chosen.length + conds.length
  const toggle = (key) => {
    const next = chosen.includes(key) ? chosen.filter((k) => k !== key) : [...chosen, key]
    onChange(next.slice(0, Math.max(0, MAX_INDICATOR_COLUMNS - conds.length)))
  }
  const groups = [
    ['Your indicators', catalog.filter((c) => !String(c.key).startsWith('ind:h:'))],
    ['UCT indicators', catalog.filter((c) => String(c.key).startsWith('ind:h:'))],
  ]
  return (
    <span style={S.wrap} ref={ref}>
      <button type="button" className={className} aria-expanded={open} data-testid="indicator-columns-button"
        onClick={() => setOpen((o) => !o)}>
        Indicator columns{used ? ` (${used})` : ''}
      </button>
      {open && (
        <div style={S.panel} role="dialog" aria-label="Indicator columns" data-testid="indicator-columns-panel">
          <p style={S.note}>Each cell is the indicator on the newest closed daily bar. A cell it cannot compute says why.</p>
          {catalog.length === 0 && <p style={S.note}>Loading your indicators...</p>}
          {groups.map(([label, items]) => (items.length ? (
            <div key={label}>
              <div style={S.group}>{label}</div>
              {items.map((c, i) => {
                const on = chosen.includes(c.key)
                const full = !on && used >= MAX_INDICATOR_COLUMNS
                // a many-output indicator's outputs sit under its name once (the catalog's `indicator` / `output`)
                const sub = c.output && c.indicator
                const head = sub && (i === 0 || items[i - 1].indicator !== c.indicator || !items[i - 1].output)
                return (
                  <div key={c.key}>
                    {head && <div style={S.sub} data-indicator-group={c.indicator}>{c.indicator}</div>}
                    <label style={sub ? { ...S.item, paddingLeft: 12 } : S.item} data-indicator-option={c.key} title={c.label}>
                      <Checkbox checked={on} disabled={full} onChange={() => toggle(c.key)} />
                      <span>{sub ? c.output : c.label}</span>
                    </label>
                    {on && atMine.has(c.key) && (
                      <div style={{ ...S.note, paddingLeft: sub ? 40 : 28 }} data-at-my-settings={c.key}>
                        At your settings{onResetSettings && (
                          <> · <button type="button" style={S.link} onClick={() => onResetSettings(c.key)}>use defaults</button></>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          ) : null))}
          {conds.length > 0 && (
            <div data-testid="indicator-condition-columns">
              <div style={S.group}>Yes/no conditions</div>
              {conds.map((c) => (
                <div key={c.key} style={S.item} data-condition-column={c.key}>
                  <span style={{ flex: 1 }}>{c.label || c.output}</span>
                  {onRemoveCondition && (
                    <button type="button" style={S.link} aria-label={`Remove the column ${c.label || c.output}`}
                      onClick={() => onRemoveCondition(c.key)}>Remove</button>
                  )}
                </div>
              ))}
            </div>
          )}
          {used >= MAX_INDICATOR_COLUMNS && <p style={S.note}>At most {MAX_INDICATOR_COLUMNS} indicator columns.</p>}
        </div>
      )}
    </span>
  )
}
