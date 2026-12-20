// The site-wide notice while a self-serve deletion is scheduled (iOS app program PR-7b): the date,
// and Cancel deletion. Renders nothing unless the member has a scheduled deletion.
import { useEffect, useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { fetchDeletionStatus, cancelDeletion, deletionDate } from '../lib/accountDeletion'

export default function DeletionBanner() {
  // The shell also renders outside an AuthProvider (tests, the signed-out pages' shells): no
  // provider means no member, so no banner. useAuth is still called on every render.
  let user = null
  try { user = useAuth().user } catch { user = null }
  const [req, setReq] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!user) { setReq(null); return undefined }
    let live = true
    fetchDeletionStatus().then((s) => {
      if (!live) return
      const r = s?.enabled && s.request
      setReq(r && ['scheduled', 'failed'].includes(r.status) ? r : null)
    })
    return () => { live = false }
  }, [user])

  if (!req) return null

  async function cancel() {
    setBusy(true); setError('')
    try { await cancelDeletion(); setReq(null) } catch (e) { setError(e.message) } finally { setBusy(false) }
  }

  return (
    <div
      role="status"
      data-testid="deletion-banner"
      style={{
        position: 'fixed', left: 0, right: 0, top: 'env(safe-area-inset-top, 0px)', zIndex: 1100,
        display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: 12,
        padding: '8px 16px', background: '#3a1416', color: '#ededed', fontSize: 13.5,
        borderBottom: '1px solid rgba(239,68,68,0.5)',
      }}
    >
      <span>Your account will be deleted on {deletionDate(req.scheduled_for)}.</span>
      <button
        type="button" onClick={cancel} disabled={busy}
        style={{ minHeight: 'var(--tap-min, 44px)', padding: '0 14px', borderRadius: 8, cursor: 'pointer',
          background: 'none', border: '1px solid var(--ut-gold, #c9a84c)', color: 'var(--ut-gold, #c9a84c)' }}
      >
        {busy ? 'Cancelling…' : 'Cancel deletion'}
      </button>
      {error && <span role="alert">{error}</span>}
    </div>
  )
}
