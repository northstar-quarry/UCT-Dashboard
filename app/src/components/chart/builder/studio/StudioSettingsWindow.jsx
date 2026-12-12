// app/src/components/chart/builder/studio/StudioSettingsWindow.jsx
//
// ─── ⭐ THE SETTINGS WINDOW OF THE INDICATOR BEING BUILT (2026-12-02, Create Indicator UI part 2) ──────────
//
// The shape a chart's own settings window has (Inputs / Style / Visibility, with a Defaults menu), for the indicator in
// the studio, in plain words. NOTHING HERE IS A SECOND ENGINE:
//
//   Inputs      the numbers of the formula (`derivedSettings.js`), one group per line of the indicator, each changed
//               through `settingTurn` (the ordinary `set_slot` op): `SettingsFields`, the studio's own fields.
//   Style       one row per output: shown or hidden, how it draws, its colour, its line. Each change is the ordinary
//               `set_style` op (`styleTurn`; a marks output's colour is its marker's, `set_marker`). One Undo step each.
//   Visibility  on which chart timeframes it draws: the chart's own policy and words (`instanceTimeframe.js`), stored on
//               the chart's copy when it is added (`setInstanceVisibility`), so it is the same setting as any indicator's.
//   Defaults    Reset (the looks it was built with, all timeframes), Save as my defaults, Load my defaults: the member's
//               preferred looks (by line, in order) and timeframes, kept per member in this browser.
//
// The window looks like the chart's own (`IndicatorSettingsDialog.module.css`) and opens in the shared `Sheet`.

import { shownPlotLabel } from '../../engine/labelText'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import Sheet from '../../../mobile/Sheet'
import SettingsFields from './SettingsFields'
import Switch from '../../../ui/Switch'
import { VISIBILITY_PRESETS, visibilityChoices, normalizeVisibility, visibilitySummary, timeframeWord } from '../../engine/instanceTimeframe'
import { plainText } from './plainWords'
import dialog from '../../IndicatorSettingsDialog.module.css'
import styles from './IndicatorStudio.module.css'

export const DRAW_WORDS = Object.freeze([
  ['line', 'Line'], ['stepline', 'Steps'], ['histogram', 'Columns'], ['area', 'Area'], ['baseline', 'Above and below a level'],
])
export const LINE_WORDS = Object.freeze([['solid', 'Solid'], ['dashed', 'Dashed'], ['dotted', 'Dotted'], ['largeDashed', 'Long dashes']])
const LINE_STYLES = new Set(['line', 'stepline', 'baseline'])

/** Local-storage key of one member's look defaults for indicators made here. */
export const LOOKS_KEY = 'uct.createIndicator.lookDefaults'
export const looksKey = (userId) => `${LOOKS_KEY}:${userId === null || userId === undefined || userId === '' ? 'anon' : String(userId)}`

/** A plot field as drawn: `$key` reads the definition's own input of that key (its default). */
function resolved(def, v) {
  if (typeof v !== 'string' || !v.startsWith('$')) return v
  const inp = ((def && def.inputs) || []).find((i) => i && i.key === v.slice(1))
  return inp ? inp.default : undefined
}

/** One output's look, as the window shows it. */
export function lookOf(plot, def = null) {
  if (!plot) return null
  const marks = plot.style === 'markers'
  const color = resolved(def, (marks && plot.marker && plot.marker.color) || plot.color)
  const width = resolved(def, plot.width)
  return {
    hidden: plot.hidden === true,
    style: marks ? 'markers' : (plot.style || 'line'),
    color: typeof color === 'string' ? color : null,
    lineStyle: resolved(def, plot.lineStyle) || 'solid',
    width: Number.isInteger(width) ? Math.min(4, Math.max(1, width)) : 1,
  }
}

/** The looks of a definition's outputs, in order. */
export const looksOf = (def) => ((def && def.plots) || []).filter((p) => p && typeof p.key === 'string').map((p) => ({ key: p.key, ...lookOf(p, def) }))

/** The changes that put `def`'s outputs back on `looks` (matched by key, else by order), as `{output, change}`. */
export function looksChanges(def, looks, { byOrder = false } = {}) {
  const now = looksOf(def)
  const out = []
  now.forEach((cur, i) => {
    const want = byOrder ? looks[i] : looks.find((l) => l.key === cur.key)
    if (!want) return
    const change = {}
    if (want.hidden !== cur.hidden) change.hidden = want.hidden
    if (cur.style === 'markers') {
      if (want.color && want.color !== cur.color) change.color = want.color
    } else {
      if (want.style && want.style !== 'markers' && want.style !== cur.style) change.style = want.style
      if (want.color && want.color !== cur.color) change.color = want.color
      if (want.lineStyle && want.lineStyle !== cur.lineStyle) change.lineStyle = want.lineStyle
      if (Number.isInteger(want.width) && want.width !== cur.width) change.width = want.width
    }
    if (Object.keys(change).length) out.push({ output: cur.key, change })
  })
  return out
}

export function readLookDefaults(userId) {
  try {
    const raw = window.localStorage.getItem(looksKey(userId))
    const v = raw ? JSON.parse(raw) : null
    return v && Array.isArray(v.looks) ? { looks: v.looks, visibility: normalizeVisibility(v.visibility) } : null
  } catch { return null }
}
export function writeLookDefaults(userId, value) {
  try { window.localStorage.setItem(looksKey(userId), JSON.stringify(value)); return true } catch { return false }
}

/** A colour the native picker can show (#rrggbb), from whatever the definition holds. */
const hex = (c) => {
  const s = String(c || '').trim()
  if (/^#[0-9a-f]{6}$/i.test(s)) return s
  if (/^#[0-9a-f]{3}$/i.test(s)) return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`
  const m = s.match(/rgba?\((\d+)\D+(\d+)\D+(\d+)/i)
  return m ? `#${[m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('')}` : '#dcbb5e'
}

export default function StudioSettingsWindow({
  open, onClose, def, settings = [], onSetNumber, onSetStyle, onSetLooks, builtLooks = null,
  visibility = null, onVisibility, userId = null, busy = false, extra = null, sheetClassName = '',
}) {
  const uid = useId()
  const [tab, setTab] = useState('inputs')
  const [menu, setMenu] = useState(false)
  const [note, setNote] = useState(null)
  const [problem, setProblem] = useState(null)
  const menuRef = useRef(null)
  useEffect(() => { if (open) { setTab('inputs'); setMenu(false); setNote(null); setProblem(null) } }, [open])
  useEffect(() => {
    if (!menu) return undefined
    const away = (e) => { if (menuRef.current && !menuRef.current.contains(e.target)) setMenu(false) }
    document.addEventListener('pointerdown', away, true)
    return () => document.removeEventListener('pointerdown', away, true)
  }, [menu])

  const plots = useMemo(() => ((def && def.plots) || []).filter((p) => p && typeof p.key === 'string'), [def])
  const nameOf = (key) => { const p = plots.find((x) => x.key === key); return plainText((p && shownPlotLabel(def, p)) || key) }
  // Inputs, grouped by the line of the indicator they sit in
  const groups = useMemo(() => {
    const by = new Map()
    for (const s of settings) {
      const at = Array.isArray(s.slots) && s.slots[0] ? String(s.slots[0]).split('#')[0] : ''
      const key = plots.some((p) => p.key === at) ? at : '__all'
      if (!by.has(key)) by.set(key, [])
      by.get(key).push(s)
    }
    return [...by.entries()].map(([key, list]) => ({ key, label: key === '__all' ? 'Numbers' : nameOf(key), list }))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- nameOf reads plots
  }, [settings, plots])

  const style = (output, change) => {
    setNote(null)
    const r = onSetStyle ? onSetStyle(output, change) : { ok: false }
    setProblem(r && !r.ok ? plainText(r.message || 'That could not be changed.') : null)
  }
  const vis = normalizeVisibility(visibility)
  const preset = vis ? vis.preset : 'all'
  const setPreset = (p) => {
    if (p === 'all') onVisibility?.(null)
    else if (p === 'custom') onVisibility?.({ preset: 'custom', tfs: vis && vis.preset === 'custom' ? vis.tfs : ['D'] })
    else onVisibility?.({ preset: p })
  }
  const toggleTf = (code) => {
    const now = vis && vis.preset === 'custom' ? vis.tfs : []
    const next = now.includes(code) ? now.filter((c) => c !== code) : [...now, code]
    onVisibility?.(next.length ? { preset: 'custom', tfs: next } : null)
  }

  const reset = () => {
    setMenu(false)
    const changes = builtLooks ? looksChanges(def, builtLooks) : []
    if (changes.length) onSetLooks?.(changes)
    onVisibility?.(null)
    setNote('Back to how it was built, on every timeframe.')
  }
  const save = () => {
    setMenu(false)
    writeLookDefaults(userId, { looks: looksOf(def).map(({ key: _k, ...rest }) => rest), visibility: vis })
    setNote('Saved as your defaults. Load them on the next indicator you make.')
  }
  const saved = open ? readLookDefaults(userId) : null
  const load = () => {
    setMenu(false)
    const d = readLookDefaults(userId)
    if (!d) { setNote('You have not saved defaults yet.'); return }
    const changes = looksChanges(def, d.looks, { byOrder: true })
    if (changes.length) onSetLooks?.(changes)
    onVisibility?.(d.visibility)
    setNote('Your defaults are loaded.')
  }

  const TABS = [['inputs', 'Inputs'], ['style', 'Style'], ['visibility', 'Visibility']]
  return (
    <Sheet open={open} onClose={onClose} variant="auto" title={`Settings: ${plainText((def && def.meta && def.meta.name) || 'your indicator')}`}
      maxWidth={560} className={sheetClassName} zIndex={9100}>
      <div className={dialog.root} data-testid="studio-settings-window">
        <div className={styles.settingsTop}>
          <div className={dialog.tabs} role="tablist" aria-label="Indicator settings">
            {TABS.map(([key, label]) => (
              <button key={key} type="button" role="tab" id={`${uid}-tab-${key}`} aria-selected={tab === key} aria-controls={`${uid}-panel`}
                tabIndex={tab === key ? 0 : -1} data-testid={`studio-settings-tab-${key}`}
                className={`${dialog.tab} ${tab === key ? dialog.tabActive : ''}`} onClick={() => setTab(key)}
                onKeyDown={(e) => {
                  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
                  e.preventDefault()
                  const i = TABS.findIndex(([k]) => k === tab)
                  const next = TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length][0]
                  setTab(next)
                  e.currentTarget.parentElement?.querySelector(`#${CSS.escape(`${uid}-tab-${next}`)}`)?.focus()
                }}>{label}</button>
            ))}
          </div>
          <div className={styles.defaultsMenu} ref={menuRef}>
            <button type="button" className={dialog.presetBtn} aria-haspopup="menu" aria-expanded={menu} data-testid="studio-settings-defaults"
              onClick={() => setMenu((v) => !v)}
              onKeyDown={(e) => { if (e.key === 'ArrowDown' && !menu) { e.preventDefault(); setMenu(true) } }}>Defaults ▾</button>
            {menu && (
              <div className={styles.moreMenu} role="menu" data-testid="studio-settings-defaults-menu"
                onKeyDown={(e) => {
                  if (e.key === 'Escape') { e.stopPropagation(); setMenu(false) }
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault()
                    const items = [...e.currentTarget.querySelectorAll('[role="menuitem"]:not(:disabled)')]
                    const i = items.indexOf(document.activeElement)
                    items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus()
                  }
                }}>
                <button type="button" role="menuitem" className={styles.moreItem} autoFocus onClick={reset} disabled={busy}>Reset to how it was built</button>
                <button type="button" role="menuitem" className={styles.moreItem} onClick={save} disabled={busy}>Save as my defaults</button>
                <button type="button" role="menuitem" className={styles.moreItem} onClick={load} disabled={busy || !saved}>Load my defaults</button>
              </div>
            )}
          </div>
        </div>

        <div className={dialog.body} role="tabpanel" id={`${uid}-panel`} aria-labelledby={`${uid}-tab-${tab}`}>
          {tab === 'inputs' && (
            groups.length
              ? groups.map((g) => (
                <div key={g.key} className={dialog.group} data-testid="studio-settings-group">
                  <SettingsFields settings={g.list} onSet={onSetNumber} disabled={busy} label={g.label} />
                </div>
              ))
              : <div className={dialog.empty}>This indicator has no numbers to change. Ask in the conversation to change what it does.</div>
          )}
          {tab === 'inputs' && extra}

          {tab === 'style' && plots.map((p) => {
            const look = lookOf(p, def)
            const marks = look.style === 'markers'
            const id = `${uid}-${p.key}`
            return (
              <div key={p.key} className={dialog.group} data-testid="studio-settings-style-row" data-output={p.key}>
                <div className={dialog.groupHead} role="heading" aria-level={3}>{nameOf(p.key)}</div>
                <div className={dialog.row}>
                  <span className={dialog.label} id={`${id}-vis`}>Show it</span>
                  <span className={dialog.control}>
                    <Switch checked={!look.hidden} aria-labelledby={`${id}-vis`} disabled={busy}
                      data-testid="studio-settings-visible" className={dialog.toggle} checkedClassName={dialog.toggleOn} knobClassName={dialog.toggleKnob}
                      onClick={() => style(p.key, { hidden: !look.hidden })} />
                  </span>
                </div>
                <div className={dialog.row}>
                  <label className={dialog.label} htmlFor={`${id}-type`}>Draw it as</label>
                  <span className={dialog.control}>
                    {marks ? <span id={`${id}-type`} className={styles.replyNote}>Marks on the bars</span> : (
                      <select id={`${id}-type`} className={dialog.sel} value={look.style} disabled={busy} data-testid="studio-settings-type"
                        onChange={(e) => style(p.key, { style: e.target.value })}>
                        {DRAW_WORDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                      </select>
                    )}
                  </span>
                </div>
                <div className={dialog.row}>
                  <label className={dialog.label} htmlFor={`${id}-color`}>Colour</label>
                  <span className={dialog.control}>
                    <input id={`${id}-color`} type="color" className={styles.colorInput} value={hex(look.color)} disabled={busy}
                      data-testid="studio-settings-color" onChange={(e) => style(p.key, { color: e.target.value })} />
                  </span>
                </div>
                {!marks && LINE_STYLES.has(look.style) && (
                  <>
                    <div className={dialog.row}>
                      <label className={dialog.label} htmlFor={`${id}-line`}>Line</label>
                      <span className={dialog.control}>
                        <select id={`${id}-line`} className={dialog.sel} value={look.lineStyle} disabled={busy} data-testid="studio-settings-line"
                          onChange={(e) => style(p.key, { lineStyle: e.target.value })}>
                          {LINE_WORDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                        </select>
                      </span>
                    </div>
                    <div className={dialog.row}>
                      <label className={dialog.label} htmlFor={`${id}-width`}>Thickness</label>
                      <span className={dialog.control}>
                        <select id={`${id}-width`} className={dialog.sel} value={look.width} disabled={busy} data-testid="studio-settings-width"
                          onChange={(e) => style(p.key, { width: Number(e.target.value) })}>
                          {[1, 2, 3, 4].map((w) => <option key={w} value={w}>{w === 1 ? 'Thin' : w === 4 ? 'Thickest' : `${w}`}</option>)}
                        </select>
                      </span>
                    </div>
                  </>
                )}
              </div>
            )
          })}

          {tab === 'visibility' && (
            <div className={dialog.group}>
              <fieldset className={styles.fieldset}>
                <legend className={dialog.label}>Show it on</legend>
                {VISIBILITY_PRESETS.map((p) => (
                  <label key={p.value} className={styles.radioRow}>
                    <input type="radio" name={`${uid}-vis`} value={p.value} checked={preset === p.value} data-testid={`studio-settings-vis-${p.value}`}
                      onChange={() => setPreset(p.value)} />
                    <span>{p.label.replace('…', '')}</span>
                  </label>
                ))}
              </fieldset>
              {preset === 'custom' && (
                <div className={styles.tfGrid} data-testid="studio-settings-tfs">
                  {visibilityChoices().map((g) => (
                    <fieldset key={g.group} className={styles.fieldset}>
                      <legend className={styles.replyNote}>{g.group}</legend>
                      {g.codes.map((c) => (
                        <label key={c} className={styles.checkRow}>
                          <input type="checkbox" checked={!!(vis && vis.tfs && vis.tfs.includes(c))} onChange={() => toggleTf(c)} />
                          <span>{timeframeWord(c)}</span>
                        </label>
                      ))}
                    </fieldset>
                  ))}
                </div>
              )}
              <p className={styles.replyNote} data-testid="studio-settings-vis-summary">
                {visibilitySummary(vis)}. This is kept with the indicator when you add it to the chart; until then the preview shows on this chart.
              </p>
            </div>
          )}
        </div>

        <p className={styles.settingsNote} role="status" aria-live="polite" data-testid="studio-settings-note">{problem || note || ''}</p>
        <div className={dialog.foot}>
          <button type="button" className={`${dialog.btn} ${dialog.btnPrimary}`} onClick={onClose} data-testid="studio-settings-done">Done</button>
        </div>
      </div>
    </Sheet>
  )
}
