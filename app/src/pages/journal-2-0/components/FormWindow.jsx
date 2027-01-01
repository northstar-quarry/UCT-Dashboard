// The window a form of the Journal opens in, and the buttons at its foot. Whatever has fields takes them from formParts.jsx, with the
// fields; a file of its own because a plain question (ConfirmModal.jsx) is in the Notebook's first load, which has a limit.
import { useEffect, useRef, useState } from 'react'
import Sheet from '../../../components/mobile/Sheet'
import { SheetSkin } from '../../../components/mobile/sheetSkin'
import { JOURNAL_WINDOW } from './windowLook'
import f from './formParts.module.css'

/** The window. The app's Sheet keeps the focus in it, answers Escape and Back, and gives the focus back to what opened it; on a
 *  phone it comes up from below. Once something is typed a press beside it leaves it open.
 *  `note`: a few words after the title. `onEdit`: called as something is typed. `problem`: what stops it, or (with `mild`) what is worth knowing. `foot`: its buttons;
 *  `aside`: what stands at their left. It stands above a chart's pop-up and its right-click menu, where it can be opened from. */
export function FormWindow({ title, note = null, onClose, onEdit, problem = '', mild = false, foot, aside = null, width = 460, children, ...rest }) {
  const [typed, setTyped] = useState(false)
  const body = useRef(null)
  // The field that is wrong is where the member goes next.
  useEffect(() => { if (problem) body.current?.querySelector('[aria-invalid="true"]')?.focus() }, [problem])
  return (
    <SheetSkin.Provider value={JOURNAL_WINDOW}>
      <Sheet
        open onClose={onClose} zIndex={8800} maxWidth={width} dismissOnBackdrop={!typed} labelledByTitle
        title={<div className={f.head}><h2>{title}</h2>{note && <span className={f.headNote}>{note}</span>}</div>}
        footer={(
          <div className={f.foot}>
            {problem && <p role="alert" className={f.problem} data-mild={mild ? '' : undefined}>{problem}</p>}
            {aside && <div className={f.aside}>{aside}</div>}
            <div className={f.btns}>{foot}</div>
          </div>
        )}
        {...rest}
      >
        <div ref={body} className={f.body} onInput={() => { setTyped(true); onEdit?.() }}>{children}</div>
      </Sheet>
    </SheetSkin.Provider>
  )
}

/** The buttons of a form's foot. */
export function MainButton(props) { return <button type="button" className={f.main} {...props} /> }
export function PlainButton(props) { return <button type="button" className={f.plain} {...props} /> }
export function DangerButton(props) { return <button type="button" className={f.danger} {...props} /> }
export function CancelButton(props) { return <button type="button" className={`${f.plain} ${f.cancel}`} {...props}>{props.children || 'Cancel'}</button> }
