// One row of the New note window (TemplatePicker.jsx, styles/KindSection.jsx, MemberTemplates.jsx): a picture, a name,
// one quiet line, and the press that starts the note. `side` is a control of its own beside the press (Preview, the
// other templates of a type), never inside it: a button in a button is one control to a screen reader. The row is
// named by its name alone and described by its line. `data-template-card` puts it on the window's keyboard: the arrow
// keys go from row to row, and the search field's Enter presses the one it points at.
import { useId } from 'react'
import UIcon from '../../../../components/ui/UIcon'
import { TOOLBAR_ICON } from '../../lib/notebookIcons'
import p from './library/parts.module.css'

export default function PickerRow({ icon = null, name, hint = null, label = name, end = null, side = null, sub = false, wrapProps = null, ...rest }) {
  const id = useId()
  return (
    <div className={`${p.row} ${sub ? p.rowSub : ''}`} {...wrapProps}>
      <button type="button" className={p.rowMain} aria-label={label} aria-describedby={hint ? `${id}hint` : undefined}
        data-template-card="" {...rest}>
        {icon && <UIcon name={icon} {...TOOLBAR_ICON} className={p.rowIcon} />}
        <span className={p.rowName}>{name}</span>
        {hint && <span className={p.rowHint} id={`${id}hint`}>{hint}</span>}
        {end && <UIcon name={end} {...TOOLBAR_ICON} className={p.rowEnd} />}
      </button>
      {side}
    </div>
  )
}

/** The quiet button beside a row: shown on hover and on keyboard focus, always there on touch. */
export function RowSide({ children, className = '', ...rest }) {
  return <button type="button" className={`${p.btn} ${p.ghost} ${p.rowSide} ${className}`} {...rest}>{children}</button>
}
