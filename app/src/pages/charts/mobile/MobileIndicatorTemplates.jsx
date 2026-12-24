/* The ƒx sheet's "Templates" row (top-tier audit ROUND-3 #7, lane CH): save this chart's indicators as a named
 * template, add a saved template's indicators in one tap, delete one. PARITY with the desktop's Chart Settings →
 * Indicators → "Indicator templates": the same store (the `indicator_templates` preference), the same rules and the
 * same sentences, because both surfaces call ONE hook (components/chart/useIndicatorTemplateActions.js). A template
 * saved on a phone is the one the desktop applies.
 *
 * Behind the same build flag as the desktop (`indicatorTemplatesEnabled`, VITE_INDICATOR_TEMPLATES_ENABLED): off, this
 * renders nothing and reads nothing. Collapsed by default, so the sheet's first open is unchanged until a tap.
 */
import { useState } from 'react'
import UIcon from '../../../components/ui/UIcon'
import haptics from '../../../components/mobile/haptics'
import { indicatorTemplatesEnabled, TEMPLATE_NAME_MAX } from '../../../components/chart/builder/indicatorTemplates'
import useIndicatorTemplateActions from '../../../components/chart/useIndicatorTemplateActions'
import styles from './MobileCharts.module.css'

export default function MobileIndicatorTemplates(props) {
  if (!indicatorTemplatesEnabled()) return null
  return <TemplatesRow {...props} />
}

function TemplatesRow({ cs, onWrite, registry }) {
  const [open, setOpen] = useState(false)
  if (!open) {
    return (
      <button type="button" className={styles.row} data-testid="mobile-indicator-templates"
        aria-expanded="false" onClick={() => { haptics.tap(); setOpen(true) }}>
        <span className={styles.rowIcon}><UIcon name="copy" size={16} gold={false} /></span>
        <span className={styles.rowLabel}>Indicator templates</span>
        <span className={styles.rowRight}><UIcon name="chevronRight" size={14} gold={false} /></span>
      </button>
    )
  }
  return <TemplatesPanel cs={cs} onWrite={onWrite} registry={registry} onCollapse={() => setOpen(false)} />
}

// Mounted only once the row is opened: the preference read starts here, never on the sheet's first open.
function TemplatesPanel({ cs, onWrite, registry, onCollapse }) {
  const { templates, status, setStatus, save, apply, remove } = useIndicatorTemplateActions({
    settings: cs, onChange: (next) => onWrite({ ...next, preset: 'custom' }), registry,
  })
  const [naming, setNaming] = useState(false)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmId, setConfirmId] = useState(null)

  const submit = async () => {
    if (busy) return
    setBusy(true)
    try {
      if (await save(name)) { haptics.success(); setNaming(false); setName('') }
    } finally { setBusy(false) }
  }

  return (
    <div data-testid="mobile-indicator-templates" role="group" aria-label="Indicator templates">
      <button type="button" className={styles.row} aria-expanded="true"
        onClick={() => { setStatus(null); setConfirmId(null); onCollapse() }}>
        <span className={styles.rowIcon}><UIcon name="copy" size={16} gold={false} /></span>
        <span className={styles.rowLabel}>Indicator templates{templates.length ? ` (${templates.length})` : ''}</span>
        <span className={styles.rowRight}>
          <UIcon name="chevronRight" size={14} gold={false} style={{ transform: 'rotate(90deg)' }} />
        </span>
      </button>
      {templates.length === 0 && (
        <div className={styles.layoutNote}>
          No indicator templates yet. Set up this chart’s indicators, then save them as a template.
        </div>
      )}
      {templates.map((t) => (
        <div key={t.id} className={styles.layoutRow}>
          <button type="button" className={styles.row} aria-label={`Add the indicators in ${t.name} to this chart`}
            onClick={() => { haptics.tap(); setConfirmId(null); apply(t) }}>
            <span className={styles.rowLabel}>{t.name}</span>
            <span className={styles.rowSub}>{t.instances.length} indicator{t.instances.length === 1 ? '' : 's'}</span>
          </button>
          {confirmId === t.id ? (
            <span className={styles.layoutConfirm}>
              <button type="button" className={styles.layoutConfirmYes} aria-label={`Delete “${t.name}”`}
                onClick={() => { setConfirmId(null); remove(t) }}>Delete</button>
              <button type="button" className={styles.layoutConfirmNo} onClick={() => setConfirmId(null)}>Keep</button>
            </span>
          ) : (
            <button type="button" className={styles.layoutDel} aria-label={`Delete indicator template ${t.name}`}
              onClick={() => { haptics.tap(); setStatus(null); setConfirmId(t.id) }}>
              <UIcon name="trash" size={15} gold={false} />
            </button>
          )}
        </div>
      ))}
      {naming ? (
        <div className={styles.layoutForm}>
          <input
            className={styles.layoutInput}
            value={name}
            maxLength={TEMPLATE_NAME_MAX}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') submit() }}
            placeholder="Template name"
            aria-label="Indicator template name"
            enterKeyHint="done"
            autoCapitalize="words"
            autoCorrect="off"
            spellCheck={false}
            // eslint-disable-next-line jsx-a11y/no-autofocus
            autoFocus
          />
          <button type="button" className={styles.layoutPrimary} disabled={busy || !name.trim()} onClick={submit}>
            {busy ? 'Saving…' : 'Save template'}
          </button>
          <button type="button" className={styles.layoutConfirmNo} onClick={() => { setNaming(false); setName('') }}>Cancel</button>
        </div>
      ) : (
        <button type="button" className={styles.row} onClick={() => { haptics.tap(); setNaming(true); setStatus(null) }}>
          <span className={styles.rowIcon}><UIcon name="plus" size={16} gold={false} /></span>
          <span className={styles.rowLabel}>Save this chart’s indicators…</span>
        </button>
      )}
      <div className={status ? styles.layoutNote : undefined} role="status" aria-live="polite">{status || ''}</div>
    </div>
  )
}
