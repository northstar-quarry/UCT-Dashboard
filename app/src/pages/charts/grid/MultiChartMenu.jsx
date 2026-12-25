// app/src/pages/charts/grid/MultiChartMenu.jsx
//
// The grid-size popover (owner 2026-12-04, "option 1"). Multi chart is no longer a dropdown in the
// Layouts menu: it is a permanent built-in tab in the Layout Dock, and while the grid is open the
// top bar's "▦ 3×3 ⌄" button opens THIS — a hover-to-size 4×4 matrix and the Groups mode switch.
// Nothing else (the owner removed the sync toggles, the group list, Prev/Next, Refresh and saved
// grids from here on purpose: "we will add that somewhere else"). The sync state each member
// already has is untouched — it just has no switch here.
//
// UCT Signature (docs/uct-signature-style.md): #111214 panel, 1px #383b41, 12px radius, a settings
// card for the switch. The matrix's hover is neutral grey; gold is not used here.
//
// Every preset of the old menu is a cell of the matrix (Side by side = 1×2, Stacked = 2×1, …), and
// each cell carries `multiChart.preset.<r>x<c>` so the in-app guide and the UCT Agent still find it.
// makeLayout clamps rows and columns to 4, so the 4×4 matrix reaches every grid the app can make.
//
// `features.groups` lets a host outside /charts drop the Groups switch (the screener's Charts view:
// its board is a screen's results, a group would replace them).
import { useEffect, useRef, useState } from 'react'
import { LAYOUTS, GRID_MAX_CELLS, parseLayoutId } from './gridLayouts'
import styles from './MultiChartGrid.module.css'
import Switch from '../../../components/ui/Switch'

const ALL_FEATURES = { groups: true }
// The matrix IS the ceiling a member can reach: its side is derived from GRID_MAX_CELLS (16 => 4x4), never typed.
const SIDE = Math.floor(Math.sqrt(GRID_MAX_CELLS))

function sizeLabel(r, c) {
  const preset = LAYOUTS.find(l => l.rows === r && l.cols === c)
  return preset && !/^\d/.test(preset.label) ? `${preset.label} · ${r * c} charts` : `${r} × ${c} · ${r * c} charts`
}

export default function MultiChartMenu({ mc, onClose, features = ALL_FEATURES, alignRight = false, anchorRef = null }) {
  const show = { ...ALL_FEATURES, ...features }
  const cur = parseLayoutId(mc.state.layout)
  const [hov, setHov] = useState(null)
  const rootRef = useRef(null)
  const shown = hov || [cur.rows, cur.cols]

  // A popover: an outside press closes it. A press on the button that opened it is the button's own
  // toggle, so it is left alone here (otherwise it would close and reopen).
  useEffect(() => {
    const doc = rootRef.current?.ownerDocument || document
    const onDown = (e) => {
      if (rootRef.current?.contains(e.target) || anchorRef?.current?.contains(e.target)) return
      onClose?.()
    }
    doc.addEventListener('mousedown', onDown, true)
    return () => doc.removeEventListener('mousedown', onDown, true)
  }, [onClose, anchorRef])

  // Escape is ELEMENT-scoped (TERM-063: no new document key listener outside the shortcut registry):
  // the dialog takes focus when it opens, so its own onKeyDown hears Escape, and focus goes back to
  // the button that opened it.
  useEffect(() => { rootRef.current?.focus({ preventScroll: true }) }, [])
  const onKeyDown = (e) => {
    if (e.key !== 'Escape') return
    e.stopPropagation()
    onClose?.()
    anchorRef?.current?.focus?.()
  }

  const pick = (r, c) => { mc.applyCustomLayout(r, c); onClose?.() }

  return (
    <div
      ref={rootRef}
      className={styles.mcMenu}
      data-guide="multiChart.flyout"
      role="dialog"
      aria-label="Grid size"
      tabIndex={-1}
      onKeyDown={onKeyDown}
      style={alignRight ? { left: 'auto', right: 0 } : undefined}
    >
      <div className={styles.mcHead}>
        <span className={styles.mcTitle}>Grid size</span>
        <span className={styles.mcSize} aria-live="polite">{sizeLabel(shown[0], shown[1])}</span>
      </div>
      <div className={styles.mcMatrix} onMouseLeave={() => setHov(null)}>
        {Array.from({ length: SIDE * SIDE }, (_, i) => {
          const r = Math.floor(i / SIDE) + 1
          const c = (i % SIDE) + 1
          const id = `${r}x${c}`
          const inShown = r <= shown[0] && c <= shown[1]
          const isCur = r === cur.rows && c === cur.cols
          return (
            <button
              key={id}
              type="button"
              className={`${styles.mcCell} ${inShown ? (hov ? styles.mcCellHov : styles.mcCellOn) : ''}`}
              data-guide={`multiChart.preset.${id}`}
              aria-label={sizeLabel(r, c)}
              aria-pressed={isCur}
              onMouseEnter={() => setHov([r, c])}
              onFocus={() => setHov([r, c])}
              onBlur={() => setHov(null)}
              onClick={() => pick(r, c)}
            />
          )
        })}
      </div>
      {show.groups && (
        <div className={styles.mcCard}>
          {/* The whole row toggles (UCT Signature); the switch itself is the shared primitive. */}
          <div className={styles.mcTog} onClick={() => mc.setGroupsMode(!mc.state.groupsMode)}>
            <span className={styles.mcTogTxt}>
              <span>Peer fill</span>
              <span className={styles.mcHint}>Type a ticker on any chart and the other charts fill with its peers</span>
            </span>
            <Switch
              checked={!!mc.state.groupsMode}
              aria-label="Peer fill"
              className={styles.mcSwitch}
              checkedClassName={styles.mcSwitchOn}
              knobClassName={styles.mcKnob}
              onClick={(e) => { e.stopPropagation(); mc.setGroupsMode(!mc.state.groupsMode) }}
            />
          </div>
        </div>
      )}
    </div>
  )
}
