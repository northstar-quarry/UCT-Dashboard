// The filters of an Option contracts widget: one button that says them all, and a panel with a line for each.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import Input from '../../../../components/ui/Input'
import Facts from '../../focus/Facts'
import useFloatMenu from '../../focus/floatMenus'
import focus from '../../focus/FocusScreener.module.css'
import css from '../analysis/Analysis.module.css'
import { Down } from '../analysis/marks'
import table from '../Table.module.css'
import { FILTERS, cleanRules, sayRules } from './asks'
import own from './Options.module.css'
import useTyped from './useTyped'

const SIZE = { width: 372, height: 470 }
const TYPES = [{ value: 'any', label: 'Calls and puts' }, { value: 'call', label: 'Calls' }, { value: 'put', label: 'Puts' }]

/** `now`: rulesOf's answer. `onRules(rules)`: null goes back to the ready-made set. */
export default function Rules({ now, onRules }) {
  const [open, setOpen] = useState(false)
  const btn = useRef(null)
  const float = useFloatMenu(open, btn, SIZE)
  const said = sayRules(now.rules)
  const close = back => { setOpen(false); if (back) btn.current?.focus() }
  return (
    <>
      <button ref={btn} type="button" className={`${focus.linkBtn} ${css.choice} ${own.rules}`} aria-haspopup="dialog" aria-expanded={open} aria-label={`Filters: ${said.join(', ') || 'none'}. Change`} title={said.join(' · ') || undefined} onClick={() => setOpen(o => !o)}>
        Filters <b><Facts text={said.join(' · ') || 'none'} /></b><Down />
      </button>
      {open && (!float.floats || float.style) && float.draw(<Panel now={now} onRules={onRules} button={btn} close={close} style={float.style ? { ...float.style, height: 'auto' } : { width: SIZE.width }} />)}
    </>
  )
}

function Panel({ now, onRules, button, close, style }) {
  const root = useRef(null), closer = useRef(close)
  useLayoutEffect(() => { closer.current = close })
  useEffect(() => {
    root.current.focus()
    const doc = root.current.ownerDocument
    const outside = e => { if (!root.current?.contains(e.target) && !button.current?.contains(e.target) && !e.target.closest?.('[role="listbox"]')) closer.current(false) }
    doc.addEventListener('pointerdown', outside)
    return () => doc.removeEventListener('pointerdown', outside)
  }, [button])
  const change = patch => { const next = cleanRules({ ...now.rules, ...patch }); if (JSON.stringify(next) !== JSON.stringify(now.rules)) onRules(next) }
  return (
    <div ref={root} tabIndex={-1} role="dialog" aria-label="Filters" className={`${focus.menu} ${table.panel} ${css.panel} ${own.panel}`} style={style}
      onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); close(true) } }}>
      <div className={own.lines}>
        <div className={own.line}><span>Type</span><div className={own.kind}><ChoiceMenu ariaLabel="Type" value={now.rules.type || 'any'} options={TYPES} onChange={v => change({ type: v })} /></div></div>
        <div className={own.lineHead} aria-hidden="true"><span /><span>At least</span><span>At most</span></div>
        {FILTERS.map(f => (
          <div key={f.key} className={own.line} title={f.hint}>
            <span>{f.label}{f.unit ? <i> {f.unit}</i> : null}</span>
            {f.min ? <End name={`${f.label}, at least`} value={now.rules[f.min]} onSet={v => change({ [f.min]: v })} /> : <span />}
            {f.max ? <End name={`${f.label}, at most`} value={now.rules[f.max]} onSet={v => change({ [f.max]: v })} /> : <span />}
          </div>
        ))}
      </div>
      <div className={table.foot}>
        <button type="button" className={focus.linkBtn} onClick={() => onRules({})} disabled={!Object.keys(now.rules).length}>Clear all</button>
        {now.own && now.set && <button type="button" className={focus.linkBtn} onClick={() => onRules(null)}>Back to {now.set.label}</button>}
      </div>
    </div>
  )
}

// One end of a filter.
function End({ name, value, onSet }) {
  const typed = useTyped(value == null ? '' : String(value), t => (t !== '' && !Number.isFinite(Number(t)) ? false : onSet(t)))
  return <Input className={own.end} inputMode="decimal" aria-label={name} placeholder="Any" {...typed} />
}
