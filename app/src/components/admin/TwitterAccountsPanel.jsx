// app/src/components/admin/TwitterAccountsPanel.jsx
//
// Admin-only management of the curated X account list.
// Mirrors the Admin.jsx healthSection visual pattern (uses the same
// classes from Admin.module.css via inline reference — keeps the panel
// visually consistent with the rest of /admin without a new stylesheet).
import { useState } from 'react'
import useSWR from 'swr'
import adminStyles from '../../pages/Admin.module.css'
import UIcon from '../ui/UIcon'

// ⛔ NOT `fetch(url).then(r => r.json())` — a 402 answers JSON too, and
// its `{detail}` body is truthy, so every `!data` loading guard below is
// skipped and the consumer throws on an error object. See utils/jsonFetcher.js.
import fetcher from '../../utils/jsonFetcher'
import Input from '../ui/Input'

function relativeMin(ts) {
  if (!ts) return '—'
  const secs = Math.max(0, Math.floor(Date.now() / 1000 - ts))
  if (secs < 60) return `${secs}s ago`
  if (secs < 3600) return `${Math.floor(secs / 60)}m ago`
  if (secs < 86400) return `${Math.floor(secs / 3600)}h ago`
  return `${Math.floor(secs / 86400)}d ago`
}

function StatusPill({ status }) {
  const colorMap = {
    ok: '#4ade80',
    auth_error: '#f87171',
    out_of_credits: '#f87171',
    rate_limited: '#fbbf24',
    error: '#f87171',
  }
  const color = colorMap[status] || 'var(--text-muted)'
  return (
    <span
      style={{
        padding: '2px 8px',
        borderRadius: 10,
        fontSize: 11,
        background: status ? `${color}26` : 'transparent',
        color,
      }}
    >
      {status ? status.replace(/_/g, ' ') : 'never'}
    </span>
  )
}

const CARD_COLUMNS = [
  ['posts', 'Posts', 'Posts in this period, reposts not counted'],
  ['with_ticker', 'Name a stock', 'Posts that name at least one stock'],
  ['first', 'First', 'Posted a story before any other followed account that also had it'],
  ['shared', 'Shared', 'Stories at least one other followed account also posted'],
  ['beat_tx', 'Beat TX', 'Posted at least 15 seconds before the headline reached us from Trade Exchange'],
  ['on_tx', 'Also on TX', 'Stories Trade Exchange also carried'],
  ['alone', 'Only here', 'No other followed account or Trade Exchange carried it: exclusive, or noise'],
  ['median_reactions', 'Typical reactions', 'Likes plus twice the reposts when we saved it, seconds after posting'],
]

function Scorecard() {
  const [open, setOpen] = useState(false)
  const [days, setDays] = useState(7)
  const { data, error } = useSWR(open ? `/api/admin/twitter-scorecard?days=${days}` : null, fetcher, { revalidateOnFocus: false })
  return (
    <div style={{ marginTop: 10 }}>
      <button onClick={() => setOpen((v) => !v)} aria-expanded={open} style={{ fontSize: 12 }}>
        {open ? 'Hide account scorecard' : 'Account scorecard'}
      </button>
      {open && [7, 30].map((d) => (
        <button key={d} onClick={() => setDays(d)} aria-pressed={days === d}
          style={{ fontSize: 12, marginLeft: 6, fontWeight: days === d ? 700 : 400 }}>
          {d} days
        </button>
      ))}
      {open && error && <div style={{ color: '#f87171', fontSize: 12, marginTop: 6 }}>The scorecard did not load.</div>}
      {open && !error && !data && <div style={{ fontSize: 12, opacity: 0.7, marginTop: 6 }}>Comparing posts...</div>}
      {open && data && (
        <div style={{ overflowX: 'auto', marginTop: 6 }}>
          <table style={{ width: '100%', fontSize: 12, borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th style={{ textAlign: 'left', padding: '4px 8px' }}>Account</th>
                {CARD_COLUMNS.map(([key, label, title]) => (
                  <th key={key} title={title} style={{ textAlign: 'right', padding: '4px 8px' }}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.accounts.map((a) => (
                <tr key={a.handle}>
                  <td style={{ padding: '4px 8px' }}>@{a.handle}</td>
                  {CARD_COLUMNS.map(([key]) => (
                    <td key={key} style={{ textAlign: 'right', padding: '4px 8px' }}>{a[key]}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ fontSize: 11, opacity: 0.7, marginTop: 4 }}>
            {data.posts} posts compared with {data.headlines} Trade Exchange headlines.
          </div>
        </div>
      )}
    </div>
  )
}

function SuggestedAccounts({ onAdd, adding }) {
  const [open, setOpen] = useState(false)
  const { data, error, mutate } = useSWR(open ? '/api/admin/twitter-suggested' : null, fetcher, { revalidateOnFocus: false })
  return (
    <div style={{ marginTop: 10 }}>
      <button onClick={() => setOpen((v) => !v)} aria-expanded={open} style={{ fontSize: 12 }}>
        {open ? 'Hide accounts worth adding' : 'Accounts worth adding'}
      </button>
      {open && error && <div style={{ color: '#f87171', fontSize: 12, marginTop: 6 }}>The suggestions did not load.</div>}
      {open && data && !data.accounts.length && (
        <div style={{ fontSize: 12, opacity: 0.7, marginTop: 6 }}>
          None yet. An account appears here once its posts have explained moves in three different stocks.
        </div>
      )}
      {open && data && data.accounts.map((a) => (
        <div key={a.handle} style={{ display: 'flex', gap: 8, alignItems: 'baseline', fontSize: 12, marginTop: 6 }}>
          <b>@{a.handle}</b>
          <span style={{ flex: 1, opacity: 0.7 }}>
            {a.stocks} stocks, {a.posts} posts, {a.followers.toLocaleString()} followers ({a.tickers.join(', ')})
          </span>
          <button disabled={adding} onClick={async () => { await onAdd(a.handle); mutate() }} style={{ fontSize: 11 }}>
            Follow
          </button>
        </div>
      ))}
    </div>
  )
}

export default function TwitterAccountsPanel() {
  const { data: accounts, mutate } = useSWR(
    '/api/admin/twitter-accounts',
    fetcher,
    { refreshInterval: 60000 },
  )
  const { data: stats } = useSWR('/api/admin/twitter-stats', fetcher, {
    refreshInterval: 60000,
  })

  const [newHandle, setNewHandle] = useState('')
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState(null)

  async function addAccount(handle = newHandle) {
    if (!handle.trim()) return
    setAdding(true)
    setError(null)
    const r = await fetch('/api/admin/twitter-accounts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ handle: handle.trim().replace(/^@/, '') }),
    })
    setAdding(false)
    if (!r.ok) {
      const body = await r.json().catch(() => ({}))
      setError(body.detail || `HTTP ${r.status}`)
      return
    }
    setNewHandle('')
    mutate()
  }

  async function toggleEnabled(handle, enabled) {
    await fetch(`/api/admin/twitter-accounts/${handle}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    })
    mutate()
  }

  async function toggleOfficial(handle, isOfficial) {
    await fetch(`/api/admin/twitter-accounts/${handle}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_official: isOfficial }),
    })
    mutate()
  }

  async function toggleNews(handle, isNews) {
    await fetch(`/api/admin/twitter-accounts/${handle}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content_kind: isNews ? 'news' : 'commentary' }),
    })
    mutate()
  }

  async function removeAccount(handle) {
    if (!confirm(`Disable @${handle}?`)) return
    await fetch(`/api/admin/twitter-accounts/${handle}`, { method: 'DELETE' })
    mutate()
  }

  async function forcePoll(handle) {
    await fetch(`/api/admin/twitter-accounts/${handle}/force-poll`, {
      method: 'POST',
    })
    mutate()
  }

  return (
    <div className={adminStyles.healthSection}>
      <div className={adminStyles.sectionTitle}>Accounts we read on X</div>

      {!accounts ? (
        <div style={{ opacity: 0.6, fontSize: 13 }}>Loading…</div>
      ) : (
        <table
          style={{
            width: '100%',
            borderCollapse: 'collapse',
            fontSize: 13,
            marginBottom: 12,
          }}
        >
          <thead>
            <tr>
              <th style={{ textAlign: 'left', padding: '4px 8px', opacity: 0.7 }}>Handle</th>
              <th style={{ textAlign: 'left', padding: '4px 8px', opacity: 0.7 }} title="Show in The Desk → Posts">Official</th>
              <th style={{ textAlign: 'left', padding: '4px 8px', opacity: 0.7 }} title="Headlines filter in Notebook tweet import">News</th>
              <th style={{ textAlign: 'left', padding: '4px 8px', opacity: 0.7 }}>Status</th>
              <th style={{ textAlign: 'left', padding: '4px 8px', opacity: 0.7 }}>Last poll</th>
              <th style={{ textAlign: 'right', padding: '4px 8px', opacity: 0.7 }}>Tweets seen</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {accounts.map((a) => {
              const ps = a.poll_state || {}
              return (
                <tr
                  key={a.handle}
                  style={{
                    opacity: a.enabled ? 1 : 0.5,
                    borderTop: '1px solid rgba(255,255,255,0.05)',
                  }}
                >
                  <td style={{ padding: '6px 8px' }}>@{a.handle}</td>
                  <td style={{ padding: '6px 8px' }}>
                    <button
                      onClick={() => toggleOfficial(a.handle, !a.is_official)}
                      title="Official UCT account — surfaces in The Desk → Posts"
                      style={{
                        fontSize: 11,
                        color: a.is_official ? '#c9a84c' : 'var(--text-muted)',
                        fontWeight: a.is_official ? 700 : 400,
                      }}
                    >
                      {a.is_official ? 'Official' : 'Mark official'}
                    </button>
                  </td>
                  <td style={{ padding: '6px 8px' }}>
                    <button
                      onClick={() => toggleNews(a.handle, a.content_kind !== 'news')}
                      aria-pressed={a.content_kind === 'news'}
                      title="News account — counted as headlines in Notebook tweet import"
                      style={{
                        fontSize: 11,
                        color: a.content_kind === 'news' ? '#c9a84c' : 'var(--text-muted)',
                        fontWeight: a.content_kind === 'news' ? 700 : 400,
                      }}
                    >
                      {a.content_kind === 'news' ? 'News' : 'Commentary'}
                    </button>
                  </td>
                  <td style={{ padding: '6px 8px' }}>
                    <StatusPill status={ps.last_poll_status} />
                  </td>
                  <td style={{ padding: '6px 8px' }}>{relativeMin(ps.last_poll_at)}</td>
                  <td style={{ padding: '6px 8px', textAlign: 'right' }}>
                    {ps.total_tweets_seen ?? 0}
                  </td>
                  <td style={{ padding: '6px 8px', textAlign: 'right' }}>
                    <button
                      onClick={() => forcePoll(a.handle)}
                      style={{ marginRight: 4, fontSize: 11 }}
                      title="Trigger an immediate poll"
                    >
                      Poll now
                    </button>
                    <button
                      onClick={() => toggleEnabled(a.handle, !a.enabled)}
                      style={{ marginRight: 4, fontSize: 11 }}
                    >
                      {a.enabled ? 'Pause' : 'Resume'}
                    </button>
                    <button onClick={() => removeAccount(a.handle)} style={{ fontSize: 11 }} aria-label={`Remove @${a.handle}`} title="Remove">
                      <UIcon name="x" size={11} />
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}

      <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
        <Input aria-label="Twitter handle"
          type="text"
          placeholder="Handle, without the @"
          value={newHandle}
          onChange={(e) => setNewHandle(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && addAccount()}
          style={{ flex: 1, padding: '4px 8px', fontSize: 13 }}
        />
        <button disabled={adding} onClick={() => addAccount()}>
          {adding ? 'Adding\u2026' : 'Add account'}
        </button>
      </div>
      {error && <div style={{ color: '#f87171', fontSize: 12 }}>{error}</div>}

      {stats && (
        <div style={{ fontSize: 12, opacity: 0.7, marginTop: 8 }}>
          Total tweets stored: <b>{stats.total_tweets}</b>
          {' · '}MTD estimated cost: <b>${stats.mtd_estimated_cost_usd?.toFixed(2) ?? '0.00'}</b>
        </div>
      )}
      <Scorecard />
      <SuggestedAccounts onAdd={addAccount} adding={adding} />
    </div>
  )
}
