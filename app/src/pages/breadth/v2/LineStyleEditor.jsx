/**
 * (owner 2026-12-08: "id also like to be able to edit every plot. the color, opacity, line style, area, etc.") One
 * line's look, opened from its color dot in the legend: color (the chart palette or any), opacity, solid / dashed /
 * dotted, width, and an area under the line with its own opacity. Every change applies at once and is saved; Reset
 * goes back to the chart's own look. UCT Signature: a floating #111214 panel, soft rows, the chosen one ✓.
 */
import { useEffect, useRef } from 'react'
import { DASHES, WIDTHS, AREA_OPACITY } from './chartOption'
import { STICKY_COLOURS } from './stickyColours'
import { ToggleRow, MenuRow } from './ChartsToolbar'
import { sig } from '../signature/sigKit'
import Input from '../../../components/ui/Input'
import Slider from '../../../components/ui/Slider'
import { registerShortcuts } from '../../command/shortcutRegistry'
import styles from './BreadthChartsV2.module.css'

const DASH_LABEL = { solid: 'Solid', dashed: 'Dashed', dotted: 'Dotted' }
// the chart's own series colors (no gold / green / red, which mean chosen / up / down), then two neutrals; any other via the picker
const PALETTE = [...new Set([...Object.values(STICKY_COLOURS), '#f8f7f3', '#a9a59b'])].slice(0, 14)

export default function LineStyleEditor({ label, colour, style, onChange, onReset, onClose }) {
  const ref = useRef(null)
  useEffect(() => {
    const onDown = (e) => { if (!ref.current?.contains(e.target)) onClose() }
    document.addEventListener('mousedown', onDown, true)
    const unbind = registerShortcuts({ 'breadth.lineStyleEscape': () => onClose() })
    return () => { document.removeEventListener('mousedown', onDown, true); unbind() }
  }, [onClose])
  const s = style ?? {}
  const set = patch => onChange({ ...s, ...patch })
  const opacity = Math.round((s.opacity ?? 1) * 100)
  const areaOpacity = Math.round((s.areaOpacity ?? AREA_OPACITY) * 100)
  return (
    <div ref={ref} className={`${sig.pop} ${styles.styleEditor}`} role="dialog" aria-label={`${label} line style`}
         data-testid="v2-line-style">
      <div className={styles.styleHead}>
        <span className={styles.swatch} style={{ background: colour }} aria-hidden="true" />
        <span className={styles.styleTitle}>{label}</span>
      </div>

      <div className={sig.popLabel}>Color</div>
      <div className={styles.styleSwatches}>
        {PALETTE.map(c => (
          <button key={c} type="button" aria-label={`Color ${c}`} aria-pressed={colour.toLowerCase() === c.toLowerCase()}
                  className={styles.styleSwatch} style={{ background: c }} onClick={() => set({ color: c })} />
        ))}
        <label className={styles.styleCustom} title="Any color">
          <Input type="color" value={/^#[0-9a-f]{6}$/i.test(colour) ? colour : '#ffffff'} data-testid="v2-style-color"
                 onChange={e => set({ color: e.target.value })} aria-label="Any color" />
        </label>
      </div>

      <div className={sig.popLabel}>Opacity · {opacity}%</div>
      <Slider min="10" max="100" step="5" value={opacity} className={styles.styleRange}
             aria-label="Line opacity" data-testid="v2-style-opacity"
             onChange={e => set({ opacity: Number(e.target.value) / 100 })} />

      <div className={sig.popLabel}>Line</div>
      {DASHES.map(d => (
        <MenuRow key={d} on={(s.dash ?? 'solid') === d} testId={`v2-style-dash-${d}`} onClick={() => set({ dash: d })}>
          <span className={styles.dashPreview} style={{ borderTopStyle: d, borderTopColor: colour }} aria-hidden="true" />
          {DASH_LABEL[d]}
        </MenuRow>
      ))}

      <div className={sig.popLabel}>Width</div>
      <div className={styles.styleWidths}>
        {WIDTHS.map(w => (
          <button key={w} type="button" aria-pressed={(s.width ?? null) === w} data-testid={`v2-style-width-${w}`}
                  className={`${sig.btn} ${styles.styleWidth}`} onClick={() => set({ width: w })}>
            <span style={{ height: w, background: colour }} aria-hidden="true" />
            {w}px
          </button>
        ))}
      </div>

      <div className={sig.popLabel}>Area</div>
      <ToggleRow on={!!s.area} label="Fill under the line" testId="v2-style-area" onToggle={v => set({ area: v })} />
      {s.area && (
        <>
          <div className={sig.popLabel}>Fill opacity · {areaOpacity}%</div>
          <Slider min="5" max="60" step="5" value={areaOpacity} className={styles.styleRange}
                 aria-label="Fill opacity" data-testid="v2-style-area-opacity"
                 onChange={e => set({ areaOpacity: Number(e.target.value) / 100 })} />
        </>
      )}

      <div className={styles.styleFoot}>
        <button type="button" className={sig.btn} data-testid="v2-style-reset" onClick={onReset}>Reset</button>
      </div>
    </div>
  )
}
