// app/src/components/chart/DrawnThings.jsx
//
// ─── "WHAT IT DRAWS": ONE ROW PER LINE, MARKER OR TABLE, OPENED FOR ITS SETTINGS (layout A, owner's pick 2026-12-12) ───
//
// The controls are the panel's own elements, with the writers they always had; this file only says where each one sits
// (`engine/drawnEntries.js::ownerOf`). ⛔ A CLOSED ROW KEEPS ITS CONTROLS MOUNTED, hidden: a text typed and not yet
// committed survives a close, and a door that points at a setting still finds it.
import { useState, useSyncExternalStore } from 'react'
import Switch from '../ui/Switch'
import { colourRows, flat, sortRows } from './drawnRows'
import { TABLE_PLACES, familiesDrawn, subscribeTables, tableChoice, tablesDrawn } from './engine/drawnTables'
import { FAMILIES, drawnColour, drawnDash, drawnHidden, drawnWidth } from './engine/drawnColours'
import { safeCssColour } from './engine/objectColour'

const DASH = { dashed: '5 3', dotted: '1.5 3' }
const GREY = '#92918c'

/** What an entry looks like on the chart: its shape, colours, width and dash. Decoration: the name beside it says what it is. */
export function Sample({ kind, color, down, width = 2, dash, shape, className }) {
  const c = safeCssColour(color) || GREY
  const d = safeCssColour(down) || c
  const line = { fill: 'none', stroke: c, strokeWidth: Math.min(4, Math.max(1, Number(width) || 1)), strokeDasharray: DASH[dash], strokeLinejoin: 'round' }
  return (
    <svg className={className} viewBox="0 0 48 22" aria-hidden="true" data-sample={kind}>
      {kind === 'line' && <path d="M4 15 15 8.5 25 12.500 34 6 44 10" {...line} />}
      {kind === 'step' && <path d="M4 15H14V8.500H25V12.500H34V6H44" {...line} />}
      {kind === 'area' && <><path d="M4 15 15 8.5 25 12.500 34 6 44 10V20H4z" fill={c} opacity="0.25" /><path d="M4 15 15 8.5 25 12.500 34 6 44 10" {...line} /></>}
      {kind === 'histogram' && [3, 6, 8, 4, -4, -7, -4, 2].map((h, i) => (
        <rect key={i} x={5 + i * 5} width="3.4" y={h > 0 ? 11 - h : 11} height={Math.abs(h)} fill={h > 0 ? c : d} />))}
      {kind === 'reading' && <text x="24" y="15.5" textAnchor="middle" fontSize="11" fontWeight="600" fill={c} style={{ fontVariantNumeric: 'tabular-nums' }}>1.23</text>}
      {kind === 'candles' && [[8, 12, 7, c], [19, 8, 8, d], [30, 5, 8, c]].map(([x, y, h, fill]) => (
        <g key={x} fill={fill}><rect x={x + 2.6} y={y - 3} width="1.2" height={h + 6} /><rect x={x} y={y} width="6.400" height={h} /></g>))}
      {kind === 'marker' && (/down/i.test(shape || '') ? <path d="M24 17 30 6H18z" fill={c} />
        : /up/i.test(shape || '') ? <path d="M24 5 30 16H18z" fill={c} />
          // (2026-12-20, set n N118: "the flag marker shows as a square in the settings preview") a flag is a pole and a pennant
          : /flag/i.test(shape || '') ? <g data-shape="flag"><path d="M20 4V18" stroke={c} strokeWidth="1.6" /><path d="M20.800 4 30 7.500 20.800 11z" fill={c} /></g>
          : /square/i.test(shape || '') ? <rect x="19" y="6" width="10" height="10" fill={c} />
            : /^xcross$/i.test(shape || '') ? <path d="M19 6 29 16M29 6 19 16" stroke={c} strokeWidth="2.4" />
            : /cross/i.test(shape || '') ? <path data-shape="cross" d="M24 5V17M18 11H30" stroke={c} strokeWidth="2.4" />
              : /diamond/i.test(shape || '') ? <path d="M24 4.500 30.500 11 24 17.500 17.500 11z" fill={c} />
              : <circle cx="24" cy="11" r="4.200" fill={c} />)}
      {kind === 'background' && <><rect x="4" y="2" width="16" height="18" fill={c} opacity="0.45" /><rect x="28" y="2" width="16" height="18" fill={d} opacity="0.45" /></>}
      {kind === 'box' && <rect x="10" y="4" width="28" height="14" fill={c} fillOpacity="0.3" stroke={c} strokeWidth="1.4" />}
      {kind === 'label' && <path d="M9 4h30v10H26l-2 3.500-2-3.500H9z" fill={c} />}
      {kind === 'table' && [5, 10, 15].flatMap((y) => [10, 25].map((x) => <rect key={`${x}${y}`} x={x} y={y - 1} width="13" height="2.400" fill={GREY} />))}
    </svg>
  )
}

function Entry({ e, open, onToggle, styles, Icon, label, id }) {
  const said = e.said || e.name                               // two levels of one name are told apart when spoken
  const Glyph = Icon
  const [more, setMore] = useState(false)
  const opens = e.rows.length + e.more.length > 0
  return (
    <div className={styles.drawn} data-drawn={e.id} data-open={open ? 'true' : undefined} data-hidden={e.hidden ? 'true' : undefined}>
      <div className={styles.drawnHead}>
        {e.onShown ? (
          <Switch checked={!e.hidden} aria-label={`${label} ${said} shown`} title={e.hidden ? `Show ${e.name}` : `Hide ${e.name}`}
            knob={false} className={styles.drawnEye} onClick={() => e.onShown(!!e.hidden)}>
            <Glyph name={e.hidden ? 'eyeoff' : 'eye'} size={16} />
          </Switch>
        ) : null}
        {opens ? (
          <button type="button" className={styles.drawnOpen} aria-expanded={open} aria-controls={id} aria-label={said === e.name ? undefined : said} onClick={onToggle}>
            <Sample className={styles.drawnSample} {...e.sample} />
            <span className={styles.drawnName}>{e.name}</span>
            <Glyph name={open ? 'chev' : 'chevr'} size={16} />
          </button>
        ) : (
          <span className={styles.drawnOpen}><Sample className={styles.drawnSample} {...e.sample} /><span className={styles.drawnName}>{e.name}</span></span>
        )}
      </div>
      {opens && (
        <div className={styles.drawnBody} id={id} role="group" aria-label={said} hidden={!open}>
          {e.rows}
          {e.more.length > 0 && (
            <>
              <button type="button" className={styles.drawnMore} aria-expanded={more} onClick={() => setMore((m) => !m)}>
                <Glyph name={more ? 'chev' : 'chevr'} size={13} />More: decimals, number format
              </button>
              <div className={styles.drawnMoreRows} hidden={!more}>{e.more}</div>
            </>
          )}
        </div>
      )}
    </div>
  )
}

const NONE = () => () => {}
const EMPTY = []
const NO_FAMILIES = {}

const placeWords = (p) => { const t = p.replace('_', ' ').replace('middle center', 'center'); return t[0].toUpperCase() + t.slice(1) }

/** Which corner one table stands in: its author's place is the default, stored as no choice. */
function tablePlaceRow({ inst, onWrite }, home, name, label, styles) {
  return (
    <div className={styles.insField} data-field={`__tablePlace__:${home}`} data-measure="medium" key={`place-${home}`}>
      <span className={styles.insFieldLabel}>Position</span>
      <span className={styles.insFieldCtl}>
        <select className={styles.indSelect} value={tableChoice(inst, home).position || home} aria-label={`${label} ${name} position`}
          onChange={(e) => onWrite(home, 'position', e.target.value === home ? null : e.target.value)}>
          {TABLE_PLACES.map((p) => <option key={p} value={p}>{placeWords(p)}</option>)}
        </select>
      </span>
    </div>
  )
}

const SAMPLE_OF = { line: 'line', polyline: 'line', box: 'box', label: 'label', linefill: 'area' }

function widthRow({ inst, onDrawn }, family, name, label, styles) {
  return (
    <div className={styles.insField} data-field={`__drawnWidth__:${family}`} data-measure="compact" key={`w-${family}`}>
      <span className={styles.insFieldLabel}>Width</span>
      <span className={styles.insFieldCtl}>
        <select className={styles.indSelect} value={drawnWidth(inst, family) || ''} aria-label={`${label} ${name} width`}
          onChange={(e) => onDrawn(family, 'width', e.target.value ? Number(e.target.value) : null)}>
          <option value="">As drawn</option>
          {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{`${n}px`}</option>)}
        </select>
      </span>
    </div>
  )
}

function dashRow({ inst, onDrawn }, thing, name, label, styles) {
  return (
    <div className={styles.insField} data-field={`__drawnStyle__:${thing}`} data-measure="compact" key={`d-${thing}`}>
      <span className={styles.insFieldLabel}>Line style</span>
      <span className={styles.insFieldCtl}>
        <select className={styles.indSelect} value={drawnDash(inst, thing) || ''} aria-label={`${label} ${name} line style`}
          onChange={(e) => onDrawn(thing, 'style', e.target.value || null)}>
          <option value="">As drawn</option>
          {['solid', 'dashed', 'dotted'].map((s) => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}
        </select>
      </span>
    </div>
  )
}

/** The section. `tables` (`{inst, onWrite}`) adds one entry per table the chart drew last. */
export default function DrawnThings({ def, entries, rows, look = null, label, styles, Icon, idBase, tables = null }) {
  const homes = useSyncExternalStore(tables ? subscribeTables : NONE, () => (tables ? tablesDrawn(tables.inst.instanceId) : EMPTY))
  const families = useSyncExternalStore(tables ? subscribeTables : NONE, () => (tables ? familiesDrawn(tables.inst.instanceId) : NO_FAMILIES))
  const unsaid = (c) => !(tables && tables.said && tables.said.has(c))
  const tableName = (home) => (homes.length > 1 ? `Table (${placeWords(home).toLowerCase()})` : 'Table')
  // the lines drawn across the pane: their width and stroke are this section's own (they are no output of the indicator)
  const own = entries.map((e) => (e.guide && tables ? { ...e, extra: [...(e.extra || []), widthRow(tables, e.id, e.said || e.name, label, styles), dashRow(tables, e.id, e.said || e.name, label, styles)] } : e))
  const all = [...own, ...homes.map((home) => ({
    id: `table:${home}`, name: tableName(home), sample: { kind: 'table' },
    hidden: tableChoice(tables.inst, home).hidden, onShown: (show) => tables.onWrite(home, 'hidden', show ? null : true),
    // (a table's colours are one palette, whichever corner it stands in)
    extra: home === homes[0] && families.table ? colourRows({ thing: 'table', colours: families.table.colours.filter(unsaid).map((from) => ({ from })), more: families.table.more, inst: tables.inst, swatch: tables.swatch, label: 'Table', styles }) : [],
  })), ...Object.keys(FAMILIES).filter((k) => k !== 'table' && families[k]).map((k) => {
    const { colours, more } = families[k]
    const at = (i) => (colours[i] ? drawnColour(tables.inst, k, colours[i]) : undefined)
    return {
      id: `drawn:${k}`, name: FAMILIES[k].name, sample: { kind: SAMPLE_OF[k], color: at(0), down: at(1), width: drawnWidth(tables.inst, k) || 2 },
      hidden: drawnHidden(tables.inst, k), onShown: (show) => tables.onDrawn(k, 'hidden', show ? null : true),
      extra: [...colourRows({ thing: k, colours: colours.filter(unsaid).map((from) => ({ from })), more, inst: tables.inst, swatch: tables.swatch, label: FAMILIES[k].name, styles }),
        ...(FAMILIES[k].width ? [widthRow(tables, k, FAMILIES[k].name, label, styles)] : [])],
    }
  })]
  const sorted = sortRows([...flat(rows), ...homes.map((home) => tablePlaceRow(tables, home, tableName(home), label, styles))], def, all)
  // one thing drawn: its settings are in view; several: the member opens the one they came for
  const [openId, setOpenId] = useState(null)
  const main = all.filter((e) => !e.guide && !e.unseen)
  const current = openId === null && main.length === 1 ? main[0].id : openId
  if (!all.length && !sorted.shared.length && !look) return null
  return (
    <section className={styles.insSection} data-section="appearance">
      <div className={styles.drawnTitle}><span className={styles.insSectionLabel}>What it draws</span>{look}</div>
      {sorted.entries.length > 0 && (
        <div className={styles.card}>
          {sorted.entries.map((e, i) => (
            <Entry key={e.id} e={e} id={`${idBase}-${i}`} open={current === e.id} onToggle={() => setOpenId(current === e.id ? '' : e.id)}
              styles={styles} Icon={Icon} label={label} />
          ))}
        </div>
      )}
      {sorted.shared.length > 0 && <div className={`${styles.card} ${sorted.entries.length ? styles.drawnShared : ''}`} data-drawn-shared="">{sorted.shared}</div>}
    </section>
  )
}
