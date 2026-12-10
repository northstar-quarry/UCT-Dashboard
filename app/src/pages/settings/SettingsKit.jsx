// The Settings kit (UCT Signature, docs/uct-signature-style.md): the few parts every Settings page is built from, so
// a row, an on/off and a choice look and behave the same on all ten pages.
//
//   <SetRow label hint>{control}</SetRow>      a label (and a grey hint) on the left, its control on the right
//   <CheckRow checked onChange label hint />   the soft square LEFT of the label; the WHOLE row toggles
//   <SoftCheck checked onChange label />       a compact soft square + label, for a grid of related on/offs
//   <CheckGrid>{SoftCheck...}</CheckGrid>      2-4 columns of them
//   <SetGroup label>{rows}</SetGroup>          a small sentence-case label over a run of rows inside one card
//
// On/off is never a pill switch here (spec: "Our own look, not a pill switch"): it is the soft square, and it is a real
// role="checkbox" button so Space toggles it and a screen reader reads it as a checkbox.
import { useId } from 'react'
import styles from './SettingsKit.module.css'

function Square({ checked, mixed = false }) {
  return (
    <span className={`${styles.square}${checked ? ` ${styles.squareOn}` : ''}`} aria-hidden="true">
      {checked && !mixed && (
        <svg width="11" height="11" viewBox="0 0 12 12"><path d="M2.5 6.3l2.3 2.3 4.7-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
      )}
      {mixed && <span className={styles.mixed} />}
    </span>
  )
}

export function SetRow({ label, hint, children, align = 'center', id, className = '', testId }) {
  return (
    <div className={`${styles.row}${align === 'top' ? ` ${styles.rowTop}` : ''} ${className}`} id={id} data-testid={testId}>
      <div className={styles.text}>
        <div className={styles.label}>{label}</div>
        {hint && <div className={styles.hint}>{hint}</div>}
      </div>
      {children != null && <div className={styles.control}>{children}</div>}
    </div>
  )
}

export function CheckRow({ checked, onChange, label, hint, disabled = false, busy = false, children, testId }) {
  // The label is the checkbox's NAME and the hint its DESCRIPTION: a hint inside the button would otherwise be read
  // as part of the name ("Quiet hours Hold back push and email overnight…").
  const uid = useId()
  const toggle = () => { if (!disabled && !busy) onChange?.(!checked) }
  return (
    <div className={`${styles.row} ${styles.checkRow}${disabled ? ` ${styles.disabled}` : ''}`} data-testid={testId}>
      <button
        type="button"
        role="checkbox"
        aria-checked={!!checked}
        aria-labelledby={`${uid}-l`}
        aria-describedby={hint ? `${uid}-h` : undefined}
        aria-busy={busy || undefined}
        disabled={disabled}
        className={styles.checkHit}
        onClick={toggle}
      >
        <Square checked={!!checked} />
        <span className={styles.text}>
          <span className={styles.label} id={`${uid}-l`}>{label}</span>
          {hint && <span className={styles.hint} id={`${uid}-h`}>{hint}</span>}
        </span>
      </button>
      {children != null && <div className={styles.control}>{children}</div>}
    </div>
  )
}

export function SoftCheck({ checked, onChange, label, disabled = false, title }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={!!checked}
      disabled={disabled}
      className={`${styles.soft}${disabled ? ` ${styles.disabled}` : ''}`}
      onClick={() => { if (!disabled) onChange?.(!checked) }}
      title={title}
    >
      <Square checked={!!checked} />
      <span>{label}</span>
    </button>
  )
}

export function CheckGrid({ children, cols = 3 }) {
  return <div className={styles.grid} style={{ '--cols': cols }}>{children}</div>
}

export function SetGroup({ label, children, aside }) {
  return (
    <div className={styles.group}>
      {label && (
        <div className={styles.groupHead}>
          <span>{label}</span>
          {aside}
        </div>
      )}
      <div className={styles.groupBody}>{children}</div>
    </div>
  )
}

/** A short status line under a control: neutral, good (saved / on) or bad (an error the member can act on). */
export function Note({ tone = 'neutral', children, role = 'status' }) {
  if (!children) return null
  return <div className={`${styles.note} ${styles[`note_${tone}`] || ''}`} role={role}>{children}</div>
}
