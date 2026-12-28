// What the routine and tracker forms are made of: a setting on one line, and what is wrong with a field beside it.
import { useId } from 'react'
import ChoiceMenu from '../../../../../components/chart/ChoiceMenu'
import p from '../library/parts.module.css'

export function ErrorLine({ e }) {
  return e ? <p className={p.error} id={e.id}>{e.text}</p> : null
}

/** A setting: its name, then the choice (`options`: [value, label] pairs). `field` is the name a refused save finds it
 *  by (ToolEditor's `fieldEl`). `children` stand under it, before what is wrong. */
export function Setting({ name, field, value, options, onChange, error = null, children }) {
  const id = useId()
  return (
    <div data-field-box="">
      <div className={p.setting} role="group" aria-labelledby={id} aria-describedby={error?.id} data-field={field}>
        <span className={p.settingName} id={id}>{name}</span>
        <ChoiceMenu ariaLabel={name} value={value} onChange={onChange} options={options.map(([v, label]) => ({ value: v, label }))} />
      </div>
      {children}
      <ErrorLine e={error} />
    </div>
  )
}
