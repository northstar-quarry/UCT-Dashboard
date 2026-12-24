/**
 * View + edit the Compass Trader Profile (markdown blob).
 *
 * Props:
 *   profile: string (markdown)
 *   onSave(next: string): Promise<void>
 *   onClear(): Promise<void>
 *   importSources?: Array<{ id, name }>   // unified mode only — accounts to seed from
 *   onImport?(accountId: string): Promise<void>
 */

import { useContext, useState } from 'react'
import { BoardPartContext } from '../lib/tabHotkey'
import { renderMarkdown } from '../lib/coachMarkdown'
import { dateWord } from '../../../lib/journal-2-0'
import text from './CoachWriting.module.css'
import styles from './TraderProfileEditor.module.css'

/** The stored profile is a document: its own title ("# Trader Profile") and its "Last updated" line are not the words. */
function readProfile(md) {
  let updated = null
  const words = String(md || '').split('\n').filter((line) => {
    const at = /^[*_\s]*last updated:?\s*(\d{4}-\d{2}-\d{2})?/i.exec(line)
    if (at) updated = at[1] || updated
    return !at && !/^\s*#\s+(the )?trader profile\s*$/i.test(line)
  }).join('\n')
  return { words, updated }
}

export default function TraderProfileEditor({
  profile, onSave, onClear, importSources, onImport, alone = false,
}) {
  // `alone`: a board widget of its own, whose card is the frame and has the title. In a page of the board it is a section.
  const onBoard = useContext(BoardPartContext)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(profile || '')
  const [saving, setSaving] = useState(false)
  const [importId, setImportId] = useState('')
  const [importing, setImporting] = useState(false)
  const canImport = Array.isArray(importSources) && importSources.length > 0 && !!onImport

  const doImport = async () => {
    if (!importId) return
    setImporting(true)
    try {
      await onImport(importId)
      setImportId('')
    } finally {
      setImporting(false)
    }
  }

  const startEdit = () => {
    setDraft(profile || '')
    setEditing(true)
  }

  const save = async () => {
    setSaving(true)
    try {
      await onSave(draft)
      setEditing(false)
    } finally {
      setSaving(false)
    }
  }

  const clear = async () => {
    if (!window.confirm('Clear the Trader Profile? Compass will rebuild from scratch on next review.')) return
    await onClear()
  }

  const { words, updated } = readProfile(profile)
  const none = 'Compass has no notes on you yet. It starts them with your first weekly review.'
  // In a widget of its own the title is the card's, so with nothing written the sentence takes its place beside Edit.
  const beside = alone && !profile && !editing
  return (
    <section
      className={onBoard ? styles.quiet : undefined}
      style={alone ? undefined : {
        border: '1px solid var(--border)',
        borderRadius: 8,
        padding: '12px 16px',
        margin: '16px 0',
        background: 'var(--bg-elevated, rgba(255,255,255,0.02))',
      }}
    >
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h3 className={alone ? styles.unseen : undefined} style={{ margin: 0, fontSize: onBoard ? 13 : 14, color: onBoard ? 'var(--text-muted)' : 'var(--ut-gold, #c9a84c)' }}>
          Compass's notes on you
        </h3>
        {alone && updated && !editing && <p className={styles.updated}>Updated {dateWord(updated)}</p>}
        {beside && <p style={{ margin: '0 12px 0 0', color: 'var(--text-muted)', fontSize: 12 }}>{none}</p>}
        <div style={{ display: 'flex', gap: 6, marginLeft: 'auto' }}>
          {!editing && (
            <>
              <button type="button" onClick={startEdit} style={btn()}>Edit</button>
              {profile && <button type="button" onClick={clear} style={btn(onBoard ? undefined : 'var(--loss, #ef4444)')}>Clear</button>}
            </>
          )}
          {editing && (
            <>
              <button type="button" onClick={() => setEditing(false)} style={btn()} disabled={saving}>
                Cancel
              </button>
              <button type="button" onClick={save} style={btn(onBoard ? undefined : 'var(--ut-gold, #c9a84c)')} disabled={saving}>
                {saving ? 'Saving…' : 'Save'}
              </button>
            </>
          )}
        </div>
      </header>
      {editing ? (
        <textarea
          aria-label="Trader Profile"
          className={styles.editArea}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          style={{
            width: '100%', minHeight: 280, marginTop: 8, padding: 10,
            background: 'var(--bg)', color: 'var(--text-bright)',
            border: '1px solid var(--border)', borderRadius: 6,
            fontFamily: 'var(--font-mono, monospace)', fontSize: 12,
            lineHeight: 1.5,
          }}
        />
      ) : profile ? (
        <div className={`${text.body} ${styles.read}`}>
          {renderMarkdown(words)}
        </div>
      ) : beside ? null : <p style={{ color: 'var(--text-muted)', fontSize: 12, marginTop: 8 }}>{none}</p>}
      {!editing && canImport && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10 }}>
          <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>
            Seed from an account:
          </span>
          <select
            aria-label="Import profile from account"
            className={styles.importSelect}
            value={importId}
            onChange={(e) => setImportId(e.target.value)}
            style={{
              padding: '4px 8px', fontSize: 11,
              background: 'var(--bg)', color: 'var(--text-bright)',
              border: '1px solid var(--border)', borderRadius: 6,
            }}
          >
            <option value="">Choose account…</option>
            {importSources.map((a) => (
              <option key={a.id} value={a.id}>{a.name}</option>
            ))}
          </select>
          <button
            type="button"
            onClick={doImport}
            disabled={!importId || importing}
            style={btn(onBoard ? undefined : 'var(--ut-gold, #c9a84c)')}
          >
            {importing ? 'Importing…' : 'Import'}
          </button>
        </div>
      )}
    </section>
  )
}

function btn(color) {
  return {
    padding: '4px 12px',
    fontSize: 11,
    background: 'transparent',
    color: color || 'var(--text-bright)',
    border: `1px solid ${color || 'var(--border)'}`,
    borderRadius: 6,
    cursor: 'pointer',
    // Inline styles can't media-query, so the tap-min rides everywhere —
    // audited 31x16 on the Settings Compass card (wave 15).
    minHeight: 'var(--tap-min)',
    display: 'inline-flex',
    alignItems: 'center',
  }
}
