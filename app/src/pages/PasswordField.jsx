import { useState } from 'react'
import styles from './AuthForm.module.css'

/** A password field for the sign-in screens: label row (with an optional link on the right, e.g. "Forgot password?"),
 *  a Show / Hide button, and optionally the "At least 8 characters" square that ticks itself. */
export default function PasswordField({
  id, label, value, onChange, autoComplete, autoFocus = false, minLength, aside = null, lengthHint = false,
}) {
  const [shown, setShown] = useState(false)
  const ok = value.length >= 8
  return (
    <div className={styles.field}>
      <div className={styles.rowline}>
        <label htmlFor={id} className={styles.label}>{label}</label>
        {aside}
      </div>
      <div className={styles.inwrap}>
        <input
          id={id}
          type={shown ? 'text' : 'password'}
          value={value}
          onChange={onChange}
          className={`${styles.input} ${styles.inputWithReveal}`}
          required
          minLength={minLength}
          autoComplete={autoComplete}
          autoFocus={autoFocus}
          autoCapitalize="off"
          spellCheck={false}
        />
        <button
          type="button"
          className={styles.reveal}
          aria-pressed={shown}
          aria-controls={id}
          onClick={() => setShown((v) => !v)}
        >
          {/* The name lives in the content, not aria-label: a label of "Show password" would make the button a
              second match for getByLabelText(/password/i) and for any screen-reader "jump to field" by label. */}
          <span aria-hidden="true">{shown ? 'Hide' : 'Show'}</span>
          {/* One fixed name; aria-pressed says whether it is showing (never "Hide password, pressed"). */}
          <span className={styles.srOnly}>{`Show ${label.toLowerCase()}`}</span>
        </button>
      </div>
      {lengthHint && (
        <span className={`${styles.hint} ${ok ? styles.hintOk : ''}`} data-ok={String(ok)}>
          <span className={styles.tick} aria-hidden="true">✓</span>
          At least 8 characters
        </span>
      )}
    </div>
  )
}
