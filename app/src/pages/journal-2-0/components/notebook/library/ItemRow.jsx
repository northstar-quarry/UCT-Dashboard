// One thing a member made, in a list: a picture, its name, one line of facts. `onPress` makes the row itself the button
// (`label` is its name; the facts describe it); without it the row only says what it is. `side` is what stands beside
// it: a "…", a Restore. Never inside the press: a button in a button is one control to a screen reader.
import { Fragment, useId } from 'react'
import UIcon from '../../../../../components/ui/UIcon'
import { TOOLBAR_ICON } from '../../../lib/notebookIcons'
import p from './parts.module.css'

export default function ItemRow({ icon = null, picture = null, name, nameProps = null, facts = [], onPress = null, label = name,
  disabled = false, on = false, side = null, liRef = undefined, children = null, ...rest }) {
  const id = useId()
  const said = facts.filter(Boolean)
  const inside = (
    <>
      {picture || (icon && <UIcon name={icon} {...TOOLBAR_ICON} className={p.rowIcon} />)}
      <span className={p.itemText}>
        <span className={p.itemName} title={name} {...nameProps}>{name}</span>
        {said.length > 0 && (
          <span className={p.itemFacts} id={`${id}facts`}>
            {said.map((f, i) => <Fragment key={i}>{i > 0 && ' · '}<span>{f}</span></Fragment>)}
          </span>
        )}
      </span>
    </>
  )
  return (
    <li ref={liRef} {...rest}>
      <div className={`${p.item} ${on ? p.itemOn : ''}`}>
        {onPress ? (
          <button type="button" className={p.itemMain} aria-label={label} aria-describedby={said.length ? `${id}facts` : undefined}
            aria-disabled={disabled || undefined} onClick={(e) => { if (!disabled) onPress(e) }}>
            {inside}
          </button>
        ) : <div className={p.itemMain}>{inside}</div>}
        {side}
      </div>
      {children}
    </li>
  )
}
