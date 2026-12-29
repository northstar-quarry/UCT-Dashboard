// A starter's quick controls ("Show All", "Min RS Rating 80") inside a widget: one small dropdown
// each, on one line, where the page draws a row of buttons per control (focus/QuickControls.jsx). What
// is chosen is read from the working screen every time, never kept here.
import Down from '../focus/Down'
import Menu, { MenuDivider, MenuItem } from '../focus/Menu'
import { activeOption, isChanged } from '../focus/rsScreens'
import focus from '../focus/FocusScreener.module.css'
import css from './Widgets.module.css'

// "Min RS Rating" is "Min RS" where the row is narrow: the word that says no more goes, and only by CSS.
const labelled = label => { const cut = label.search(/ Rating$/); return cut < 1 ? label : <span>{label.slice(0, cut)}<span className={css.spare}>{label.slice(cut)}</span></span> }

/** `lastClass`: put on the last one, for what stands beside it. */
export default function ControlMenus({ controls, filters, sort, rank = null, onChoose, onReset, lastClass = '' }) {
  const spec = { filters, sort, rank }
  return controls.map((c, i) => {
    const now = activeOption(c, spec)
    const changed = isChanged(c, spec)
    return (
      <Menu key={c.id} label={`${c.label}: ${now?.label || 'Custom'}${changed ? ', changed' : ''}`} width={210} testId={`control-${c.id}`}
        triggerClassName={`${focus.linkBtn} ${focus.choice} ${css.pick}${lastClass && i === controls.length - 1 ? ` ${lastClass}` : ''}`} trigger={<>{labelled(c.label)} <b className={focus.listHeadValue} data-changed={changed ? '' : undefined}>{now?.label || 'Custom'}</b><Down /></>}>
        {c.options.map(o => <MenuItem key={o.id} hint={o.id === now?.id ? '✓' : undefined} onSelect={() => { if (o.id !== now?.id) onChoose(c, o) }}>{o.label}</MenuItem>)}
        {changed && <><MenuDivider /><MenuItem onSelect={onReset}>Reset</MenuItem></>}
      </Menu>
    )
  })
}
