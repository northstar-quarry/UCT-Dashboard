// app/src/pages/charts/grid/MultiChartMenu.jsx
//
// The "Multi Charts ▾" dropdown rendered in the ChartsWorkspace header: layout
// presets (with mini grid-shape icons), a custom N×M form, the Sync-crosshair
// toggle, chart-settings access, saved multichart layouts (backed by the same
// /api/charts/layouts service as workspace templates, marked kind:'multichart'
// and filtered by kind on both sides), and Back to workspace.
//
// Unlike workspace templates (arrangement-only), grid templates DO save the
// tickers + timeframes — a saved multi-chart layout IS its watch set.
//
// `features` lets a host outside /charts show the parts that apply to its board (2026-10-18): the
// screener's Charts view is a screen's results, so it keeps Layout, Custom, the sync toggles,
// Chart settings and Save grid as… (the page's tickers become a /charts grid), and hides opening a
// saved grid, Groups and Back to workspace, which would replace or leave the results. Every
// section is on by default, so /charts is unchanged.
const ALL_FEATURES = { templates: true, groups: true, workspace: true }

import { useState } from 'react'
import { useAuth } from '../../../context/AuthContext'
import useChartLayouts from '../../../hooks/useChartLayouts'
import { LAYOUTS, GRID_MAX_CELLS, makeLayout, gridTemplateLayout } from './gridLayouts'
import { stepGroup as stepGroup_, refreshGroup, isIndustryGroup as industryGroup } from './gridGroupActions'
import GroupPicker from './GroupPicker'
import styles from './MultiChartGrid.module.css'
import Checkbox from '../../../components/ui/Checkbox'
import Input from '../../../components/ui/Input'

// A soft-square on/off row: the whole row toggles (UCT Signature). `hint` is a sibling, NOT inside the label,
// so the label's text stays the one name the in-app guide and the UCT Agent look the control up by.
function Toggle({ checked, onChange, label, hint }) {
  return (
    <>
      <label className={`${styles.mcRow} ${styles.mcToggle}`}>
        <Checkbox className={styles.mcSquare} checked={checked} onChange={e => onChange(e.target.checked)} />
        <span className={styles.mcRowName}>{label}</span>
      </label>
      {hint && <div className={styles.mcHint}>{hint}</div>}
    </>
  )
}

function LayoutIcon({ rows, cols }) {
  return (
    <span
      className={styles.layoutIcon}
      style={{ gridTemplateRows: `repeat(${rows}, 5px)`, gridTemplateColumns: `repeat(${cols}, 5px)` }}
      aria-hidden="true"
    >
      {Array.from({ length: rows * cols }, (_, i) => (
        <span key={i} className={styles.layoutIconCell} />
      ))}
    </span>
  )
}

export default function MultiChartMenu({ mc, onClose, flyout = false, features = ALL_FEATURES, alignRight = false }) {
  const show = { ...ALL_FEATURES, ...features }
  const { user } = useAuth()
  const isAdmin = user?.role === 'admin'
  const { global: globalLayouts, mine: myLayouts, saveLayout, deleteLayout } = useChartLayouts()
  const gridGlobal = globalLayouts.filter(t => t.layout?.kind === 'multichart')
  const gridMine = myLayouts.filter(t => t.layout?.kind === 'multichart')

  const [rows, setRows] = useState(3)
  const [cols, setCols] = useState(3)
  const [nxmErr, setNxmErr] = useState('')
  const [groupErr, setGroupErr] = useState('')
  const [saveName, setSaveName] = useState('')
  const [saveScope, setSaveScope] = useState('user')
  const [saveErr, setSaveErr] = useState('')

  const inGrid = mc.state.mode === 'grid'
  // Industry cohorts (orphan fallback) aren't themes: they have no Prev/Next
  // neighbors in the theme list and no /top endpoint to refresh from.
  const isIndustryGroup = industryGroup(mc.state.group)

  const pickPreset = (id) => { mc.enterGrid(id); onClose() }

  const applyCustom = () => {
    const r = Math.max(1, parseInt(rows, 10) || 0)
    const c = Math.max(1, parseInt(cols, 10) || 0)
    // Cap by TOTAL cells, not per-dimension: ultrawide 2×6 / 1×8 boards are
    // legal (mega-review — the old max-4-per-dimension made them impossible).
    if (r * c > GRID_MAX_CELLS) {
      setNxmErr(`Max ${GRID_MAX_CELLS} charts (${r}×${c} = ${r * c}) — try 2×6, 2×8, or 4×4`)
      return
    }
    setNxmErr('')
    mc.applyCustomLayout(r, c)
    onClose()
  }

  const applyTemplate = (tpl) => { mc.applyGridTemplate(tpl); onClose() }

  // Prev / Next and ↻ Refresh are gridGroupActions — the same functions the UCT Agent runs. Never silent: each fills or explains.
  const stepGroup = async (dir) => {
    setGroupErr('')
    const r = await stepGroup_(mc, dir)
    if (!r.ok) setGroupErr(r.error)
  }

  const handleSaveAs = async () => {
    const nm = saveName.trim()
    if (!nm) { setSaveErr('Name required'); return }
    try {
      await saveLayout({
        name: nm,
        // widgets:[] satisfies the backend's arrangement-shape validation; kind marks it so the workspace Open-layout menu
        // filters it out (gridTemplateLayout — the same shape the UCT Agent saves).
        layout: gridTemplateLayout(mc.state),
        groups: null,
        scope: isAdmin ? saveScope : 'user',
      })
      setSaveName(''); setSaveErr('')
      onClose()
    } catch (e) {
      setSaveErr(e.message || 'Save failed')
    }
  }

  const curLayout = mc.state.layout

  return (
    <div
      className={styles.mcMenu}
      data-guide="multiChart.flyout"
      style={{
        // Viewport-bounded: on laptops the full menu is taller than the screen (mega-review #11).
        maxHeight: flyout ? 'calc(100vh - 220px)' : 'calc(100vh - 160px)',
        overflowY: 'auto',
        // Flyout: open BESIDE the hosting row, CONTIGUOUS with it (mega-review #16).
        ...(flyout ? { left: '100%', top: -6, marginLeft: 0 } : {}),
        ...(alignRight && !flyout ? { left: 'auto', right: 0 } : {}),
      }}
    >
      <div className={styles.mcLabel}>Layout</div>
      <div className={styles.mcPills}>
        {LAYOUTS.map(l => (
          <button
            key={l.id}
            type="button"
            className={`${styles.mcPill} ${inGrid && curLayout === l.id ? styles.mcPillOn : ''}`}
            data-guide={`multiChart.preset.${l.id}`}
            aria-pressed={inGrid && curLayout === l.id}
            onClick={() => pickPreset(l.id)}
            title={l.label}
          >
            <LayoutIcon rows={l.rows} cols={l.cols} />
            {l.label}
          </button>
        ))}
      </div>
      <div className={styles.mcCustom}>
        <span>Custom</span>
        <Input
          className={styles.mcNum}
          type="number" min="1" max="8"
          value={rows}
          onChange={e => { setRows(e.target.value); setNxmErr('') }}
          aria-label="Rows"
        />
        <span>×</span>
        <Input
          className={styles.mcNum}
          type="number" min="1" max="8"
          value={cols}
          onChange={e => { setCols(e.target.value); setNxmErr('') }}
          aria-label="Columns"
        />
        <button type="button" className={`${styles.mcBtn} ${styles.mcApply}`} data-guide="multiChart.customApply" onClick={applyCustom}>Apply</button>
      </div>
      {nxmErr && <div className={styles.mcErr}>{nxmErr}</div>}

      <div className={styles.mcSep} />
      <Toggle label="Sync crosshair across charts" hint="One crosshair moves across every chart."
        checked={mc.state.syncCrosshair} onChange={mc.setSyncCrosshair} />
      <Toggle label="Sync time range across charts" hint="Every chart shows the same dates."
        checked={mc.state.syncTimeRange} onChange={mc.setSyncTimeRange} />
      {show.groups && (
        <Toggle label="Groups mode" hint="Type a ticker on any chart to fill the grid with its group."
          checked={mc.state.groupsMode} onChange={mc.setGroupsMode} />
      )}
      {inGrid && (
        <button type="button" className={styles.mcRow} onClick={() => { mc.setSettingsOpen(true); onClose() }}>
          <span className={styles.mcRowName}>Chart settings…</span>
        </button>
      )}

      {show.groups && <div className={styles.mcSep} />}
      {show.groups && <GroupPicker mc={mc} onClose={onClose} />}

      {show.groups && mc.state.group && (
        <>
          {!isIndustryGroup && (
            <div className={styles.mcStep}>
              <button type="button" className={styles.mcBtn} onClick={() => stepGroup(-1)} aria-label="Previous group">‹ Prev</button>
              <button type="button" className={styles.mcBtn} onClick={() => stepGroup(1)} aria-label="Next group">Next ›</button>
            </div>
          )}
          <button type="button" className={styles.mcRow} onClick={async () => {
            setGroupErr('')
            const r = await refreshGroup(mc)
            if (r.ok) onClose()
            else setGroupErr(r.error)
          }}><span className={styles.mcRowName}>↻ Refresh group</span></button>
          {groupErr && <div className={styles.mcErr}>{groupErr}</div>}
          <button type="button" className={styles.mcRow} onClick={() => { mc.setGroupsMode(false); onClose() }}>
            <span className={styles.mcRowName}>Exit Groups</span>
          </button>
        </>
      )}

      {show.templates && (gridGlobal.length > 0 || gridMine.length > 0) && <div className={styles.mcSep} />}
      {show.templates && gridGlobal.length > 0 && <div className={styles.mcLabel}>Prebuilt grids</div>}
      {show.templates && gridGlobal.map(t => (
        <div key={`g${t.id}`} className={styles.mcGridRow}>
          <button type="button" className={styles.mcRow} onClick={() => applyTemplate(t)}><span className={styles.mcRowName}>{t.name}</span></button>
          {isAdmin && (
            <button type="button" className={styles.mcDel} title="Delete prebuilt grid" aria-label={`Delete ${t.name}`} onClick={() => deleteLayout(t.id)}>✕</button>
          )}
        </div>
      ))}
      {show.templates && gridMine.length > 0 && <div className={styles.mcLabel}>My grids</div>}
      {show.templates && gridMine.map(t => (
        <div key={`m${t.id}`} className={styles.mcGridRow}>
          <button type="button" className={styles.mcRow} onClick={() => applyTemplate(t)}><span className={styles.mcRowName}>{t.name}</span></button>
          <button type="button" className={styles.mcDel} title="Delete" aria-label={`Delete ${t.name}`} onClick={() => deleteLayout(t.id)}>✕</button>
        </div>
      ))}

      {inGrid && (
        <>
          <div className={styles.mcSep} />
          <div className={styles.mcLabel}>Save grid as…</div>
          <div className={styles.mcSaveForm}>
            <Input aria-label="Grid name"
              className={styles.mcSearch}
              style={{ margin: 0 }}
              placeholder="Grid name"
              value={saveName}
              maxLength={60}
              onChange={e => { setSaveName(e.target.value); setSaveErr('') }}
              onKeyDown={e => { if (e.key === 'Enter') handleSaveAs() }}
            />
            {isAdmin && (
              <Toggle label="Prebuilt (available to all users)"
                checked={saveScope === 'global'} onChange={on => setSaveScope(on ? 'global' : 'user')} />
            )}
            <button type="button" className={`${styles.mcBtn} ${styles.mcBtnPrimary}`} style={{ alignSelf: 'flex-start' }} onClick={handleSaveAs}>
              Save grid
            </button>
            {saveErr && <div className={styles.mcErr}>{saveErr}</div>}
          </div>
          {show.workspace && (
            <>
              <div className={styles.mcSep} />
              <button type="button" className={styles.mcRow} onClick={() => { mc.exitGrid(); onClose() }}>
                <span className={styles.mcRowName}>← Back to workspace</span>
              </button>
            </>
          )}
        </>
      )}
    </div>
  )
}
