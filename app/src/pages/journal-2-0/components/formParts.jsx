// What a form of the Journal is made of: the window it opens in, named fields two to a line, the line that says what is wrong
// beside the button that was pressed. Every form uses these, so they look and behave alike (formParts.module.css).
import { useEffect, useId, useRef, useState } from 'react'
import Sheet from '../../../components/mobile/Sheet'
import { SheetSkin } from '../../../components/mobile/sheetSkin'
import ChoiceMenu from '../../../components/chart/ChoiceMenu'
import { moneySigned, rMultiple } from '../../../lib/journal-2-0'
import TagChipPicker from './TagChipPicker'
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

/** Fields side by side; `three`: a price, its day and its time (the price gets a line of its own on a phone). `long`: what they hold
 *  is too long for half a phone, so each has a line of its own there. */
export function FormRow({ three = false, long = false, children }) {
  return <div className={three ? f.row3 : f.row} data-long={long ? '' : undefined}>{children}</div>
}

/** A named field. `needed`: it cannot be left empty (a star). `hint`: a few quiet words under it. `group`: what it holds is not one
 *  field but a button or a set of them, which say their own name. */
export function FormField({ label, needed = false, hint = null, group = false, children }) {
  const Tag = group ? 'div' : 'label'
  return (
    <div className={f.field}>
      <Tag className={f.label}><span className={f.name}>{label}{needed && ' *'}</span>{children}</Tag>
      {hint && <p className={f.hint}>{hint}</p>}
    </div>
  )
}

/** One line of text, a day or a time. */
export function TextField({ label, needed, hint, wrong = false, onChange, ...rest }) {
  return (
    <FormField label={label} needed={needed} hint={hint}>
      <input type="text" className={f.input} aria-invalid={wrong || undefined} onChange={(e) => onChange(e.target.value)} {...rest} />
    </FormField>
  )
}

/** The box a number is typed in, for a field whose name stands elsewhere (at the head of its column): give it an `aria-label`.
 *  `money` puts the dollar sign in it. Turning the wheel over it scrolls the form and never changes the number. */
export function NumberBox({ wrong = false, money = false, onChange, ...rest }) {
  const input = (
    <input
      type="number" min="0" step="any" inputMode="decimal" className={money ? f.moneyInput : f.input} aria-invalid={wrong || undefined}
      onChange={(e) => onChange(e.target.value)} onWheel={(e) => e.currentTarget.blur()} {...rest}
    />
  )
  return money ? <span className={f.money}><span aria-hidden="true">$</span>{input}</span> : input
}
export function NumberField({ label, needed, hint, ...box }) {
  return <FormField label={label} needed={needed} hint={hint}><NumberBox {...box} /></FormField>
}

/** One of a list. */
export function ChoiceField({ label, hint, value, options, onChange }) {
  return (
    <FormField label={label} hint={hint} group>
      <ChoiceMenu value={value} options={options} onChange={onChange} ariaLabel={label} btnClassName={value === '' ? `${f.choice} ${f.choiceNone}` : f.choice} />
    </FormField>
  )
}

const SIDES = [{ value: 'Long', label: 'Long' }, { value: 'Short', label: 'Short' }]
export function SideField({ value, onChange }) {
  return <ChoiceField label="Side" value={value} options={SIDES} onChange={onChange} />
}

const OTHER = '\u0000'      // no setup is called this
/** The member's own setups. One the trade already has stays in the list after it was taken off theirs. `typed`: one that is not in the
 *  list can be written as well, and is all there is to do while the member has no list. */
export function SetupField({ value, setups, onChange, hint, typed = false }) {
  const [writing, setWriting] = useState(false)
  if (typed && (writing || !setups.length)) {
    return (
      <TextField label="Setup" value={value} onChange={onChange} placeholder="e.g. Earnings run-up" autoFocus={writing}
        hint={writing ? <button type="button" className={f.toList} onClick={() => setWriting(false)}>Choose from your setups</button> : hint} />
    )
  }
  const all = value && !setups.includes(value) ? [value, ...setups] : setups
  const options = [{ value: '', label: 'None' }, ...all.map((s) => ({ value: s, label: s })), ...(typed ? [{ value: OTHER, label: 'Something else…' }] : [])]
  const choose = (next) => { if (next === OTHER) { onChange(''); setWriting(true) } else onChange(next) }
  return <ChoiceField label="Setup" hint={hint} value={value} onChange={choose} options={options} />
}

/** Longer text. `tools`: buttons at the end of the line with its name. */
export function AreaField({ label, tools = null, onChange, id, ...rest }) {
  return (
    <div className={f.field}>
      <div className={f.nameLine}>
        <label className={f.name} htmlFor={id}>{label}</label>
        {tools && <div className={f.tools}>{tools}</div>}
      </div>
      <textarea id={id} rows={3} className={f.area} onChange={(e) => onChange(e.target.value)} {...rest} />
    </div>
  )
}

/** What was written on a position before it is closed, over the Notes field of the form that closes it: to read, the server puts it before
 *  what is typed there. */
export function NotesSoFar({ children }) {
  const nameId = useId()
  if (!children?.trim()) return null
  return (
    <div className={f.field}>
      <div className={f.name} id={nameId}>Your notes so far, kept with the trade</div>
      {/* Long ones scroll in their own place, so the keyboard can reach them. */}
      <div className={f.soFar} role="region" aria-labelledby={nameId} tabIndex={0}>{children}</div>
    </div>
  )
}

/** The member's own mistakes and feelings, to pick from. A list they have not made yet takes no room; the trade's own page says
 *  where it is made. ("Feelings" wherever a member reads it. What is stored, sent and asked for keeps its old name, emotionTags.) */
export function TagFields({ settings, mistakes, onMistakes, emotions, onEmotions }) {
  const lists = [['Mistakes', settings?.mistakeTags || [], mistakes, onMistakes], ['Feelings', settings?.emotionTags || [], emotions, onEmotions]]
  return lists.map(([label, tags, picked, onChange]) => (tags.length || picked.length
    ? <FormField key={label} label={label} group><TagChipPicker label={label} available={tags} selected={picked} onChange={onChange} /></FormField>
    : null))
}

/** What the trade comes to, at the left of the foot (lib/tradeResult.js). Nothing until the prices are in. */
export function Result({ of }) {
  if (!of) return null
  return (
    <p className={f.result}>
      <strong data-private data-tone={of.net > 0 ? 'up' : of.net < 0 ? 'down' : undefined}>{moneySigned(of.net)}</strong>
      {of.r != null && <span>{rMultiple(of.r)}</span>}
      {of.fees > 0 && <small>after fees</small>}
    </p>
  )
}

/** The buttons of a form's foot. */
export function MainButton(props) { return <button type="button" className={f.main} {...props} /> }
export function PlainButton(props) { return <button type="button" className={f.plain} {...props} /> }
export function DangerButton(props) { return <button type="button" className={f.danger} {...props} /> }
export function CancelButton(props) { return <button type="button" className={`${f.plain} ${f.cancel}`} {...props}>{props.children || 'Cancel'}</button> }
