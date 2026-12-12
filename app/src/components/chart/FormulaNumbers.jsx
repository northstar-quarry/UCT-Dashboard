// app/src/components/chart/FormulaNumbers.jsx
//
// ⭐⭐ (2026-12-12, fix lane U) THE NUMBERS INSIDE A FORMULA INDICATOR, IN THE CHART'S SETTINGS PANEL: "RSI length 14",
// "MACD fast length 12", a guide level. Which numbers, and what a change writes, is `builder/authoring/panelNumbers.js`
// (one source with Create Indicator), loaded with this row list and never by the chart. A change is on this chart only.
import { useMemo, useState } from 'react'
import { panelNumbers } from './builder/authoring/panelNumbers'

/** One number's box and what it says when it cannot take a value. */
function useNumber({ n, value, onWrite, styles, idBase, widthOf, name = null }) {
  const [text, setText] = useState(null)
  const [why, setWhy] = useState(null)
  const id = `${idBase}-${n.id.replace(/[^A-Za-z0-9]+/g, '-')}`
  const commit = () => {
    if (text === null) return
    const v = text.trim() === '' ? NaN : Number(text)
    const no = n.refusal(v)
    const entries = no ? null : n.write(v)
    if (entries) { setWhy(null); if (v !== value) onWrite(n.keys, entries) } else setWhy(no || 'This number cannot take that value here. Change it in Create Indicator.')
    setText(null)
  }
  return {
    id,
    box: (
        <input type="number" className={styles.indNum} style={widthOf ? widthOf(text === null ? value : text) : undefined} {...(name ? { 'aria-label': name } : { 'aria-labelledby': `${id}-l` })} aria-describedby={why ? `${id}-w` : undefined} aria-invalid={why ? 'true' : undefined}
          step={n.whole ? 1 : 'any'} min={n.min ?? undefined} value={text === null ? String(value) : text}
          onChange={(e) => setText(e.target.value)} onBlur={commit}
          onKeyDown={(e) => { if (e.key === 'Enter') commit(); else if (e.key === 'Escape') { setText(null); setWhy(null) } }} />
    ),
    note: why && <span id={`${id}-w`} role="alert" className={styles.menuNote}>{why}</span>,
  }
}

function NumberRow(props) {
  const { n, styles } = props
  const { id, box, note } = useNumber(props)
  return (
    <div className={styles.insField} data-field={`__number__:${n.id}`} data-measure="num">
      <span id={`${id}-l`} className={styles.insFieldLabel} title={n.hint}>{n.name}</span>
      <span className={styles.insFieldCtl}>{box}</span>
      {note}
    </div>
  )
}

function GuideBox(props) {
  const { box, note } = useNumber({ ...props, name: props.n.name })
  return <span className={props.styles.guideBox} data-field={`__number__:${props.n.id}`} title={props.n.hint}>{box}{note}</span>
}
/** The lines drawn across the pane, on one row with a box each. */
function GuideRow({ list, valueOf, styles, ...rest }) {
  return (
    <div className={styles.insField} data-measure="num" data-guide-levels="">
      <span className={styles.insFieldLabel}>Guide levels</span>
      <span className={styles.guideBoxes}>{list.map((n) => <GuideBox key={n.id} n={n} value={valueOf(n)} styles={styles} {...rest} />)}</span>
    </div>
  )
}

/** The rows, in an Inputs section of their own unless `bare` (the panel already has one); nothing when the indicator has no
 *  number of its own. `onWrite(keys, entries)` is `instanceControls.setInstanceNumbers`. */
export default function FormulaNumbers({ def, inst, onWrite, styles, idBase, bare = false, widthOf = null }) {
  const list = useMemo(() => { try { return panelNumbers(def) } catch { return [] } }, [def])
  if (!list.length) return null
  const guides = list.filter((n) => n.drawnLevel)
  const own = guides.length > 1 ? list.filter((n) => !n.drawnLevel) : list
  const valueOf = (n) => n.read(inst && inst.numbers)
  const shared = { onWrite, styles, idBase, widthOf }
  const rows = own.map((n) => <NumberRow key={n.id} n={n} value={valueOf(n)} {...shared} />)
  if (guides.length > 1) rows.push(<GuideRow key="guides" list={guides} valueOf={valueOf} {...shared} />)
  return bare ? rows : (
    <section className={styles.insSection} data-section="numbers">
      <div className={styles.insSectionLabel}>Inputs</div>
      <div className={styles.card}>{rows}</div>
    </section>
  )
}
