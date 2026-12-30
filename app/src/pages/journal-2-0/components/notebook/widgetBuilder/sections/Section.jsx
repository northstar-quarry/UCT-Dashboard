import { useId } from 'react'
import UIcon from '../../../../../../components/ui/UIcon'
import p from '../../library/parts.module.css'
import styles from '../WidgetBuilderSheet.module.css'

/**
 * One builder section: a region named by its own heading (spec 5.11: every section has a heading, and a screen
 * reader can move section to section by region or by heading). `end` stands on the heading's line: the section's one
 * choice, or the button that adds to it. The heading takes focus when a picker closes back onto its section without a
 * control to return to (`data-builder-heading`).
 */
export default function Section({ id, title, hint, end, children }) {
  const hid = useId()
  return (
    <section className={styles.section} aria-labelledby={hid} data-builder-section={id}>
      <div className={styles.sectionHead}>
        <h3 className={styles.sectionHeading} id={hid} tabIndex={-1} data-builder-heading="">{title}</h3>
        {end}
      </div>
      {hint && <p className={p.note}>{hint}</p>}
      {children}
    </section>
  )
}

/** What a setting says now; a press opens its list as a page of the window. */
export function OpenBtn({ children, ...rest }) {
  return (
    <button type="button" className={`${p.btn} ${styles.open}`} {...rest}>
      <span className={styles.openText}>{children}</span>
      <UIcon name="chevronRight" size={16} gold={false} aria-hidden="true" />
    </button>
  )
}

/** "Add a filter", "Add a measure": on the line of the section it adds to. */
export function AddBtn({ children, ...rest }) {
  return (
    <button type="button" className={`${p.btn} ${p.ghost}`} {...rest}>
      <UIcon name="plus" size={16} gold={false} aria-hidden="true" />
      <span>{children}</span>
    </button>
  )
}

/** The cross at the end of a row (a pointer finds it by hovering), or beside a choice (`beside`: always there). */
export function RemoveBtn({ beside = false, ...rest }) {
  return (
    <button type="button" className={`${p.btn} ${p.icon} ${beside ? '' : p.rowSide}`} {...rest}>
      <UIcon name="x" size={16} gold={false} aria-hidden="true" />
    </button>
  )
}

/** The head of a pushed-in picker: Back (Escape does the same) and the picker's heading, which takes focus. `back`
 *  names where Back leads when that is not the widget. */
export function PickerHead({ title, back = 'Back to the widget', onBack }) {
  return (
    <div className={`${p.pageHead} ${styles.pickerHead}`}>
      <button type="button" className={`${p.btn} ${p.icon}`} onClick={onBack} aria-label={back}>
        <UIcon name="chevronLeft" size={16} gold={false} aria-hidden="true" />
      </button>
      <h3 className={p.pageTitle} tabIndex={-1} data-picker-heading="">{title}</h3>
    </div>
  )
}

/**
 * One row of a picker: its words, one quiet line under them (`hint`, the row's description), and a tick when it is the
 * chosen one (`on`; left out, the row only leads on). `why`: the id of the sentence that says why it cannot be picked.
 * ⛔ Such a row is `aria-disabled` (`off`), never `disabled`: a disabled button cannot take focus, and its reason would
 * be unreadable from the keyboard exactly when the member asks why.
 */
export function PickRow({ on, picture, label, hint, off = false, why, ...rest }) {
  const hintId = useId()
  return (
    <button type="button" className={`${p.rowMain} ${styles.option}`} aria-label={hint ? label : undefined}
      aria-pressed={on} aria-disabled={off || undefined}
      aria-describedby={[hint ? hintId : null, why].filter(Boolean).join(' ') || undefined} {...rest}>
      {picture && <span className={styles.optionPicture} aria-hidden="true">{picture}</span>}
      <span className={styles.optionText}>
        <span className={styles.optionLabel}>{label}</span>
        {hint && <span className={styles.optionMeta} id={hintId}>{hint}</span>}
      </span>
      {on && <UIcon name="check" size={16} gold={false} className={styles.optionTick} aria-hidden="true" />}
    </button>
  )
}

/** Past this many rows a picker has a search field. */
export const SEARCH_FROM = 12

/** The search field over a long list of a picker. */
export function PickerSearch({ label, value, onChange }) {
  return (
    <div className={`${p.searchBar} ${styles.pickerSearch}`}>
      <div className={p.search}>
        <UIcon name="search" size={16} gold={false} className={p.searchIcon} aria-hidden="true" />
        <input type="search" className={`${p.input} ${p.searchInput}`} aria-label={label} placeholder={label}
          autoComplete="off" value={value} onChange={(e) => onChange(e.target.value)} />
      </div>
    </div>
  )
}

/** Whether a row's words hold what was typed. */
export const matches = (query, ...words) => {
  const q = query.trim().toLowerCase()
  return !q || words.some((w) => String(w || '').toLowerCase().includes(q))
}
