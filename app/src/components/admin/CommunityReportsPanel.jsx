// app/src/components/admin/CommunityReportsPanel.jsx
import useSWR from 'swr'
import adminStyles from '../../pages/Admin.module.css'
import { apiCall, fetcher } from '../../pages/community/hooks/useCommunity'

// iOS PR-5: every report is answered within 24 hours (the promise members read in the report
// sheet, the Terms and the community standards). The age tells a moderator what is late.
export const REASON_LABEL = {
  spam: 'Spam / scam', harassment: 'Harassment', hate: 'Hate speech', sexual: 'Sexual content',
  violence: 'Violence / self-harm', impersonation: 'Impersonation', other: 'Other',
}
export function reportAge(createdAtSec, nowMs = Date.now()) {
  const h = Math.max(0, Math.floor((nowMs / 1000 - (createdAtSec || 0)) / 3600))
  if (h < 1) return { text: 'under 1 h', late: false }
  return { text: `${h} h`, late: h >= 20 }
}

export function ReportMeta({ r }) {
  const age = reportAge(r.created_at)
  return (
    <>
      <span data-testid="report-age" style={{ color: age.late ? 'var(--ut-red-bright)' : 'var(--text-muted)', marginRight: 8 }}>
        {age.text}{age.late ? ' — due soon' : ''}
      </span>
      <span style={{ marginRight: 8 }}>{REASON_LABEL[r.category] || 'Other'}</span>
      {r.held && <span style={{ color: 'var(--ut-gold)', marginRight: 8 }}>Hidden from members</span>}
    </>
  )
}

export default function CommunityReportsPanel() {
  const { data, mutate } = useSWR('/api/community/admin/reports', fetcher,
                                  { refreshInterval: 60_000 })
  const reports = data?.reports || []
  if (!data) return null            // flag off / not loaded — render nothing

  const act = async (id, action) => {
    await apiCall(`/api/community/admin/reports/${id}`, { action }, 'PATCH')
    mutate()
  }
  const mute = async (userId) => {
    if (!window.confirm(`Mute ${userId}? They can read but not post.`)) return
    await apiCall(`/api/community/admin/mute/${userId}`, { muted: true })
  }

  return (
    <section className={adminStyles.healthSection}>
      <div className={adminStyles.sectionTitle}>Reports from The Floor{reports.length ? ` (${reports.length} open)` : ''}</div>
      {reports.length === 0 && <p className={adminStyles.queueClear}>Nothing reported. The queue is clear.</p>}
      {reports.map((r) => (
        <div key={r.id} style={{ display: 'flex', gap: 12, alignItems: 'center',
                                 padding: '8px 0', borderBottom: '1px solid var(--border)' }}>
          <span style={{ flex: 1, minWidth: 0, overflow: 'hidden',
                         textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            <ReportMeta r={r} />
            <strong>{r.thread_id ? 'Thread' : 'Post'}</strong> — {r.preview}
            <em style={{ opacity: 0.6 }}>{r.reason ? ` · “${r.reason}”` : ''} by {r.reporter_id || 'a former member'}</em>
          </span>
          <button onClick={() => act(r.id, 'hide')}>Hide</button>
          <button onClick={() => act(r.id, 'dismiss')}>Dismiss</button>
          <button onClick={() => mute(r.target_author_id)}>Mute author</button>
        </div>
      ))}
      <ModerationSignals />
    </section>
  )
}

/** iOS PR-6: who members block most, and what the content filter caught this week (no text). */
export function ModerationSignals() {
  const { data: blocks } = useSWR('/api/community/admin/blocks', fetcher, { refreshInterval: 300_000 })
  const { data: hits } = useSWR('/api/community/admin/filter-hits', fetcher, { refreshInterval: 300_000 })
  const members = blocks?.members || []
  const rows = hits?.hits || []
  return (
    <>
      {members.length > 0 && (
        <>
          <div className={adminStyles.sectionTitle} style={{ marginTop: 16 }}>Most blocked members</div>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {members.slice(0, 10).map((m) => (
              <li key={m.member_id}>{m.name} ({m.member_id}): blocked by {m.blocks}</li>
            ))}
          </ul>
        </>
      )}
      {hits?.enabled && (
        <>
          <div className={adminStyles.sectionTitle} style={{ marginTop: 16 }}>
            Content filter, last 7 days ({hits.mode === 'enforce' ? 'enforcing' : 'logging only'})
          </div>
          {rows.length === 0
            ? <p className={adminStyles.queueClear}>Nothing caught.</p>
            : (
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {rows.map((h) => (
                  <li key={`${h.list}-${h.category}-${h.surface}-${h.mode}`}>
                    {h.n} × {h.list === 'block' ? 'blocked' : 'review'} · {REASON_LABEL[h.category] || h.category} · {h.surface}
                  </li>
                ))}
              </ul>
            )}
        </>
      )}
    </>
  )
}
