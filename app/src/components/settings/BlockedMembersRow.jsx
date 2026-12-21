import { useEffect, useState } from 'react'
import { SetRow, Note } from '../../pages/settings/SettingsKit'
import { refreshBlocks } from '../../lib/chatStreamManager'

// ── iOS app program PR-6 (App Store Guideline 1.2): the members you blocked ───
// Dark until UGC_BLOCK_ENABLED: GET /api/community/blocks answers 404 and this row renders
// nothing. A block hides that member's posts, comments, messages and notifications from you
// only; Unblock brings them back. You block from the Report sheet on a post or comment.

export default function BlockedMembersRow() {
  const [blocks, setBlocks] = useState(undefined) // undefined = loading, null = unavailable
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState('')

  useEffect(() => {
    let live = true
    fetch('/api/community/blocks', { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (live) setBlocks(d ? d.blocks || [] : null) })
      .catch(() => { if (live) setBlocks(null) })
    return () => { live = false }
  }, [])

  if (!blocks) return null

  const unblock = async (b) => {
    setBusy(b.member_id); setMsg('')
    try {
      const r = await fetch(`/api/community/blocks/${encodeURIComponent(b.member_id)}`,
        { method: 'DELETE', credentials: 'include' })
      if (!r.ok) throw new Error(String(r.status))
      setBlocks((prev) => prev.filter((x) => x.member_id !== b.member_id))
      setMsg(`${b.name} is unblocked. You'll see their posts again.`)
      refreshBlocks()
    } catch (_) {
      setMsg('Could not unblock. Try again.')
    } finally {
      setBusy('')
    }
  }

  return (
    <>
      <SetRow
        label="Blocked members"
        hint={blocks.length
          ? 'You don\u2019t see their posts, comments, messages or notifications. They are not told.'
          : 'Nobody. To block someone, use Report on their post and tick \u201cAlso block this member\u201d.'}
        align="top"
        testId="blocked-members"
      >
        {blocks.length > 0 && (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 6 }}>
            {blocks.map((b) => (
              <li key={b.member_id} style={{ display: 'flex', alignItems: 'center', gap: 10, justifyContent: 'flex-end' }}>
                <span style={{ color: 'var(--set-bright, #ededed)', fontSize: 13.5 }}>{b.name}</span>
                <button
                  type="button"
                  onClick={() => unblock(b)}
                  disabled={busy === b.member_id}
                  aria-label={`Unblock ${b.name}`}
                  style={{ minHeight: 'var(--tap-min, 44px)', padding: '0 12px', background: 'none',
                    border: '1px solid var(--border, #2a2b30)', borderRadius: 8, color: 'inherit', cursor: 'pointer' }}
                >
                  Unblock
                </button>
              </li>
            ))}
          </ul>
        )}
      </SetRow>
      <Note>{msg}</Note>
    </>
  )
}
