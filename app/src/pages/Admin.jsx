import { useState, useEffect, useCallback, useRef, lazy, Suspense } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import styles from './Admin.module.css'
import UIcon from '../components/ui/UIcon'
import TwitterAccountsPanel from '../components/admin/TwitterAccountsPanel'
import CommunityReportsPanel from '../components/admin/CommunityReportsPanel'
import ChatModerationPanel from '../components/admin/ChatModerationPanel'
import AiSearchInsightsPanel from '../components/admin/AiSearchInsightsPanel'
import CatalystRulesPanel from '../components/admin/CatalystRulesPanel'
import CompassHealthPanel from '../components/admin/CompassHealthPanel'
import AlertOpsPanel from '../components/admin/AlertOpsPanel'
import DataPipelineHealthPanel from '../components/admin/DataPipelineHealthPanel'
import ThemeEngineHealthPanel from '../components/admin/ThemeEngineHealthPanel'
import NotebookReturnMetricsPanel from '../components/admin/NotebookReturnMetricsPanel'
import { formatETDate } from '../utils/timeAgo'
import ChoiceMenu from '../components/chart/ChoiceMenu'
import { isAppVisible } from '../lib/deskVisibility'
import { parseServerTime } from '../lib/serverTime'
import { useConfirm } from './admin/AdminConfirm'
import Input from '../components/ui/Input'
import Select from '../components/ui/Select'
import Checkbox from '../components/ui/Checkbox'
import Textarea from '../components/ui/Textarea'

// ── Constants ──
const FILTERS = [
  { key: null, label: 'All' },
  { key: 'pro', label: 'Pro' },
  { key: 'free', label: 'No plan' },
  { key: 'comped', label: 'Comped' },
]

// The actions api/routers/auth.py logs (log_activity), lowercase as stored. An unknown one still shows, in grey.
const ACTION_COLORS = {
  login: 'muted',
  signup: 'green',
  email_verified: 'blue',
  password_reset: 'amber',
  comp_granted: 'gold',
  comp_revoked: 'red',
  force_verified: 'blue',
  user_deleted: 'red',
  password_set_by_admin: 'amber',
  password_reset_sent: 'amber',
  announcement_sent: 'gold',
  maintenance_toggled: 'red',
  tag_added: 'muted',
  tag_removed: 'muted',
  ticket_replied: 'green',
  ticket_status_changed: 'muted',
  totp_enabled: 'blue',
  totp_disabled: 'amber',
}
export const ACTION_LABELS = {
  comp_granted: 'Comped',
  comp_revoked: 'Comp revoked',
  force_verified: 'Verified by admin',
  user_deleted: 'Account deleted',
  password_set_by_admin: 'Password set by admin',
  password_reset_sent: 'Reset email sent',
  announcement_sent: 'Announcement sent',
  maintenance_toggled: 'Maintenance mode',
  ticket_status_changed: 'Ticket status',
  totp_enabled: 'Two-step on',
  totp_disabled: 'Two-step off',
}
export function actionLabel(action) {
  if (!action) return ''
  const key = String(action).toLowerCase()
  if (ACTION_LABELS[key]) return ACTION_LABELS[key]
  const words = key.replace(/_/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

// ── Helpers ──
function timeAgo(dateString) {
  if (!dateString) return '\u2014'
  const now = Date.now()
  const then = new Date(dateString).getTime()
  if (isNaN(then)) return '\u2014'
  const diff = Math.max(0, now - then)
  const seconds = Math.floor(diff / 1000)
  if (seconds < 60) return 'just now'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days}d ago`
  const months = Math.floor(days / 30)
  return `${months}mo ago`
}

function formatDate(d) {
  if (!d) return '\u2014'
  return formatETDate(d) || '\u2014'
}

function shortDate(d) {
  if (!d) return ''
  return d.slice(5)
}

function getUserPlan(user) {
  if (user.sub_status === 'comped') return 'comped'
  if (user.sub_status === 'active' || user.sub_status === 'trialing') return 'pro'
  return 'free'
}

function exportUsersCSV(users) {
  const headers = ['Email', 'Display Name', 'Plan', 'Status', 'Email Verified', 'Last Login', 'Signup Date']
  const rows = users.map(u => [
    u.email,
    u.display_name || '',
    getUserPlan(u),
    u.sub_status || 'none',
    u.email_verified ? 'Yes' : 'No',
    u.last_login_at || '',
    u.created_at || '',
  ])
  const csv = [headers, ...rows].map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n')
  const blob = new Blob([csv], { type: 'text/csv' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `uct-users-${new Date().toISOString().slice(0, 10)}.csv`
  a.click()
  URL.revokeObjectURL(url)
}

function copyToClipboard(text) {
  navigator.clipboard.writeText(text).catch(() => {})
}

// ── Sub-components ──
function StatusText({ status }) {
  if (!status) return <span className={styles.statusCanceled}>No subscription</span>
  if (status === 'active') return <span className={styles.statusActive}>Active</span>
  if (status === 'trialing') return <span className={styles.statusTrialing}>Trial</span>
  if (status === 'comped') return <span className={styles.statusActive}>Comped</span>
  const words = String(status).replace(/_/g, ' ')
  return <span className={styles.statusCanceled}>{words.charAt(0).toUpperCase() + words.slice(1)}</span>
}

function PlanBadge({ plan }) {
  const cls = plan === 'pro' ? styles.badgePro
    : plan === 'comped' ? styles.badgeComped
    : styles.badgeFree
  // There is no free tier: a member without Pro or a comp has no plan, so say that rather than "free".
  const label = plan === 'pro' ? 'Pro' : plan === 'comped' ? 'Comped' : 'None'
  return <span className={`${styles.badge} ${cls}`}>{label}</span>
}

function ActionBadge({ action }) {
  const color = ACTION_COLORS[String(action || '').toLowerCase()] || 'muted'
  return <span className={`${styles.actBadge} ${styles[`act_${color}`]}`}>{actionLabel(action)}</span>
}

// ── Tag System ──
const PREDEFINED_TAGS = ['VIP', 'Beta Tester', 'At Risk', 'Whale', 'Influencer', 'Support Priority']
const TAG_COLORS = {
  'VIP': 'tagVip',
  'Beta Tester': 'tagBeta',
  'At Risk': 'tagRisk',
  'Whale': 'tagWhale',
  'Influencer': 'tagInfluencer',
  'Support Priority': 'tagPriority',
}

function TagPill({ tag, onRemove }) {
  const cls = TAG_COLORS[tag] || ''
  return (
    <span className={`${styles.tagPill} ${cls ? styles[cls] : ''}`}>
      {tag}
      {onRemove && (
        <button className={styles.tagRemove} onClick={e => { e.stopPropagation(); onRemove(tag) }}>&times;</button>
      )}
    </span>
  )
}

function StarRating({ value }) {
  return (
    <span style={{ color: '#c9a84c', letterSpacing: 1 }}>
      {[1, 2, 3, 4, 5].map(n => (
        <span key={n} style={{ opacity: n <= value ? 1 : 0.2 }}>&#9733;</span>
      ))}
    </span>
  )
}

// ── Signups Bar Chart ──
function SignupsChart({ data }) {
  if (!data || data.length === 0) return null
  const maxCount = Math.max(...data.map(d => d.count), 1)
  const barHeight = 180
  const [hover, setHover] = useState(null)

  return (
    <div className={styles.chart}>
      {data.map((d, i) => (
        <div
          key={d.date}
          className={styles.chartBarWrap}
          onMouseEnter={() => setHover(i)}
          onMouseLeave={() => setHover(null)}
        >
          {hover === i && (
            <div className={styles.chartTooltip}>
              <div className={styles.chartTooltipDate}>{formatDate(d.date)}</div>
              <div className={styles.chartTooltipCount}>{d.count} signup{d.count !== 1 ? 's' : ''}</div>
            </div>
          )}
          <div
            className={styles.chartBar}
            style={{ height: `${Math.max((d.count / maxCount) * barHeight, 2)}px` }}
          />
          <span className={styles.chartDateLabel}>{shortDate(d.date)}</span>
        </div>
      ))}
    </div>
  )
}

// ── Activity Feed ──
function ActivityFeed({ items, loading, onRefresh }) {
  return (
    <div className={styles.activitySection}>
      <div className={styles.sectionHeader}>
        <span className={styles.sectionTitle}>Recent sign-ins and sign-ups</span>
        <button className="btn btn-secondary btn-sm" onClick={onRefresh} disabled={loading}>
          {loading ? 'Loading...' : 'Refresh'}
        </button>
      </div>
      <div className={styles.activityList}>
        {loading && items.length === 0 ? (
          <div className={styles.loading}>Loading activity...</div>
        ) : items.length === 0 ? (
          <div className={styles.emptyActivity}>No recent activity</div>
        ) : (
          items.map((a, i) => (
            <div key={i} className={styles.activityRow}>
              <span className={styles.activityTime}>{timeAgo(a.created_at)}</span>
              <span className={styles.activityEmail}>{a.email || a.display_name || '\u2014'}</span>
              <ActionBadge action={a.action} />
            </div>
          ))
        )}
      </div>
    </div>
  )
}

// ── MRR Popover ──
function MRRPopover({ stats, visible, onClose }) {
  const ref = useRef(null)

  useEffect(() => {
    if (!visible) return
    function handleClick(e) {
      if (ref.current && !ref.current.contains(e.target)) onClose()
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [visible, onClose])

  if (!visible || !stats) return null

  return (
    <div className={styles.mrrPopover} ref={ref}>
      <div className={styles.mrrPopoverRow}>
        <span>{stats.paying_subscribers ?? (stats.pro_subscribers - (stats.comped_count ?? 0))}</span>
        <span className={styles.mrrPopoverLabel}>&times; $200/mo subscribers</span>
      </div>
      <div className={styles.mrrPopoverRow}>
        <span>{stats.comped_count ?? 0}</span>
        <span className={styles.mrrPopoverLabel}>comped (free)</span>
      </div>
      <div className={styles.mrrPopoverDivider} />
      <div className={styles.mrrPopoverRow}>
        <span className={styles.mrrPopoverTotal}>${(stats.mrr ?? 0).toLocaleString()}</span>
        <span className={styles.mrrPopoverLabel}>monthly recurring</span>
      </div>
    </div>
  )
}

// ── Announcement Section ──
function AnnouncementSection() {
  const [subject, setSubject] = useState('')
  const [message, setMessage] = useState('')
  const [audience, setAudience] = useState('all')
  const [sending, setSending] = useState(false)
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')
  const [confirm, confirmDialog] = useConfirm()
  const AUDIENCE = { all: 'every member', pro: 'paying and comped members', free: 'members without a paid plan' }

  async function handleSend() {
    if (!subject.trim() || !message.trim()) {
      setError('Subject and message are required')
      return
    }
    if (!(await confirm({
      title: 'Send this announcement?',
      body: <>&ldquo;<strong>{subject.trim()}</strong>&rdquo; goes by email to {AUDIENCE[audience]}. An email cannot be called back once sent.</>,
      confirmLabel: 'Send email', danger: true,
    }))) {
      return
    }
    setSending(true)
    setError('')
    setResult(null)
    try {
      const res = await fetch('/api/auth/admin/send-announcement', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subject: subject.trim(), message: message.trim(), audience }),
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        setError(err.detail || 'Failed to send')
        return
      }
      const data = await res.json()
      setResult(`Sent to ${data.sent} of ${data.total} recipients`)
      setSubject('')
      setMessage('')
    } catch {
      setError('Network error')
    } finally {
      setSending(false)
    }
  }

  return (
    <div className={styles.announcementSection}>
      <div className={styles.sectionTitle}>Email an announcement</div>
      <div className={styles.announcementForm}>
        <Input
          type="text"
          aria-label="Announcement subject"
          className={styles.announcementInput}
          placeholder="Subject line"
          value={subject}
          onChange={e => setSubject(e.target.value)}
        />
        <Textarea
          aria-label="Announcement message"
          className={styles.announcementTextarea}
          placeholder="Message"
          rows={5}
          value={message}
          onChange={e => setMessage(e.target.value)}
        />
        <div className={styles.announcementControls}>
          <div className={styles.audiencePills}>
            {[
              { key: 'all', label: 'Everyone' },
              { key: 'pro', label: 'Paid and comped' },
              { key: 'free', label: 'No paid plan' },
            ].map(a => (
              <button
                key={a.key}
                type="button"
                aria-pressed={audience === a.key}
                className={audience === a.key ? styles.pillActive : styles.pill}
                onClick={() => setAudience(a.key)}
              >
                {a.label}
              </button>
            ))}
          </div>
          <button
            className={styles.sendBtn}
            onClick={handleSend}
            disabled={sending || !subject.trim() || !message.trim()}
          >
            {sending ? 'Sending\u2026' : 'Send announcement'}
          </button>
        </div>
        {error && <div className={styles.error}>{error}</div>}
        {result && <div className={styles.successMsg}>{result}</div>}
      </div>
      {confirmDialog}
    </div>
  )
}

// ── Admin To-Do List (shared across all admins) ──
// ⭐ (2026-12-01, zero-network C1) the members' own interaction speed (pages/admin/PerfInteractions.jsx), loaded only
// when opened: no route of its own, so the surfaces manifest (in every page's first download) gains no row.
const PerfInteractions = lazy(() => import('./admin/PerfInteractions'))
// Compass voice testing (moved here from Settings, 2026-12-09): operator tools, not a member preference. Every one of
// these reads the SIGNED-IN admin's own voice sessions (each endpoint scopes to user.id), so they are labelled that way.
const VoiceSessionsPanel = lazy(() => import('../components/voice/VoiceSessionsPanel'))
const VoiceTelemetryPanel = lazy(() => import('../components/voice/VoiceTelemetryPanel'))
const VoiceHallucinationsPanel = lazy(() => import('../components/voice/VoiceHallucinationsPanel'))
const VoiceLearningPanel = lazy(() => import('../components/voice/VoiceLearningPanel'))

function VoiceTestingBlock() {
  // Closed by default: the four panels make a dozen requests between them, and most visits to this section are for
  // the news sources above. They mount (and fetch) only once opened.
  const [open, setOpen] = useState(false)
  return (
    <div className={styles.healthSection}>
      <div className={styles.sectionHeader}>
        <span className={styles.sectionTitle}>Compass voice testing</span>
        <button type="button" className={styles.refreshBtn} aria-expanded={open} onClick={() => setOpen(o => !o)}>
          {open ? 'Hide' : 'Show'}
        </button>
      </div>
      <p className={styles.queueClear}>Your own voice sessions with Compass, not members’: session traces, usage and cost, numbers it got wrong, and what it is learning.</p>
      {open && (
        <Suspense fallback={<div className={styles.loading}>Loading…</div>}>
          <div className={styles.voiceStack}>
            <VoiceSessionsPanel />
            <VoiceTelemetryPanel />
            <VoiceHallucinationsPanel />
            <VoiceLearningPanel />
          </div>
        </Suspense>
      )}
    </div>
  )
}
function InteractionSpeedSection() {
  const [open, setOpen] = useState(false)
  return (
    <div className={styles.healthSection} data-testid="admin-interaction-speed">
      <div className={styles.sectionTitle}>Interaction speed</div>
      <button type="button" className="btn btn-secondary btn-sm" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? 'Hide' : 'Open'} interaction speed
      </button>
      <span style={{ fontSize: 11, color: 'var(--text-muted)', marginLeft: 8 }}>
        Members' own p50 · p95 · p100 per interaction · board · device · build, and long-frame scripts
      </span>
      {open && <Suspense fallback={<div style={{ fontSize: 12 }}>Loading…</div>}><PerfInteractions /></Suspense>}
    </div>
  )
}

function AdminTodoList() {
  const [todos, setTodos] = useState([])
  const [loading, setLoading] = useState(true)
  const [newTask, setNewTask] = useState('')
  const [adding, setAdding] = useState(false)
  const [busyId, setBusyId] = useState(null)

  const fetchTodos = useCallback(() => {
    setLoading(true)
    fetch('/api/auth/admin/todos')
      .then(r => { if (!r.ok) throw new Error('Failed'); return r.json() })
      .then(d => setTodos(Array.isArray(d) ? d : []))
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [])

  useEffect(() => { fetchTodos() }, [fetchTodos])

  async function handleAdd() {
    const task = newTask.trim()
    if (!task) return
    setAdding(true)
    try {
      const res = await fetch('/api/auth/admin/todos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ task }),
      })
      if (res.ok) {
        setNewTask('')
        fetchTodos()
      }
    } catch { /* silent */ }
    finally { setAdding(false) }
  }

  async function handleToggle(todo) {
    setBusyId(todo.id)
    try {
      const res = await fetch(`/api/auth/admin/todos/${todo.id}/done`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ done: !todo.done }),
      })
      if (res.ok) fetchTodos()
    } catch { /* silent */ }
    finally { setBusyId(null) }
  }

  async function handleDelete(todo) {
    setBusyId(todo.id)
    try {
      const res = await fetch(`/api/auth/admin/todos/${todo.id}`, { method: 'DELETE' })
      if (res.ok) fetchTodos()
    } catch { /* silent */ }
    finally { setBusyId(null) }
  }

  const openCount = todos.filter(t => !t.done).length
  const doneCount = todos.length - openCount

  return (
    <div className={styles.todoSection}>
      <div className={styles.sectionHeader}>
        <span className={styles.sectionTitle}>
          Team to-do
          {todos.length > 0 && (
            <span className={styles.todoCounts}>
              {openCount} open{doneCount > 0 ? ` · ${doneCount} done` : ''}
            </span>
          )}
        </span>
        <button className="btn btn-secondary btn-sm" onClick={fetchTodos} disabled={loading}>
          {loading ? 'Loading...' : 'Refresh'}
        </button>
      </div>

      <div className={styles.todoAddRow}>
        <Input
          type="text"
          aria-label="New task for the team"
          className={styles.todoInput}
          placeholder="Add a task for the team..."
          value={newTask}
          onChange={e => setNewTask(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') handleAdd() }}
        />
        <button
          className={styles.todoAddBtn}
          onClick={handleAdd}
          disabled={adding || !newTask.trim()}
        >
          {adding ? 'Adding\u2026' : 'Add task'}
        </button>
      </div>

      <div className={styles.todoList}>
        {loading && todos.length === 0 ? (
          <div className={styles.loading}>Loading tasks...</div>
        ) : todos.length === 0 ? (
          <div className={styles.emptyActivity}>No tasks yet. Add the first one above.</div>
        ) : (
          todos.map(t => (
            <div key={t.id} className={`${styles.todoItem} ${t.done ? styles.todoItemDone : ''}`}>
              <button
                className={`${styles.todoCheck} ${t.done ? styles.todoCheckDone : ''}`}
                onClick={() => handleToggle(t)}
                disabled={busyId === t.id}
                title={t.done ? 'Mark as not done' : 'Cross off'}
                aria-label={t.done ? 'Mark as not done' : 'Cross off'}
              >
                {t.done ? <UIcon name="check" size={13} /> : ''}
              </button>
              <div className={styles.todoBody}>
                <span className={styles.todoTask}>{t.task}</span>
                <span className={styles.todoMeta}>
                  {t.done
                    ? `Done by ${t.completed_by || 'admin'}${t.completed_at ? ` · ${timeAgo(t.completed_at)}` : ''}`
                    : `Added by ${t.created_by || 'admin'} · ${timeAgo(t.created_at)}`}
                </span>
              </div>
              <button
                className={styles.todoDelete}
                onClick={() => handleDelete(t)}
                disabled={busyId === t.id}
                title="Delete task"
                aria-label="Delete task"
              >
                &times;
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  )
}

// ── Revenue Chart (MRR over time) ──
function RevenueChart({ data }) {
  if (!data || data.length === 0) return null

  const mrrs = data.map(d => d.mrr)
  const maxMrr = Math.max(...mrrs, 1)
  const minMrr = Math.min(...mrrs, 0)
  const range = maxMrr - minMrr || 1

  const w = 600
  const h = 160
  const padX = 0
  const padY = 10

  const points = data.map((d, i) => {
    const x = padX + (i / Math.max(data.length - 1, 1)) * (w - padX * 2)
    const y = padY + (1 - (d.mrr - minMrr) / range) * (h - padY * 2)
    return `${x},${y}`
  }).join(' ')

  // Fill polygon (area under line)
  const firstX = padX
  const lastX = padX + ((data.length - 1) / Math.max(data.length - 1, 1)) * (w - padX * 2)
  const fillPoints = `${firstX},${h} ${points} ${lastX},${h}`

  const currentMrr = data[data.length - 1]?.mrr ?? 0
  const thirtyAgo = data.length > 30 ? data[data.length - 31]?.mrr : data[0]?.mrr
  const mrrChange = thirtyAgo != null ? currentMrr - thirtyAgo : null
  const mrrChangePct = thirtyAgo ? ((currentMrr - thirtyAgo) / thirtyAgo * 100).toFixed(1) : null

  const currentSubs = data[data.length - 1]?.pro_subscribers ?? 0
  const firstSubs = data[0]?.pro_subscribers ?? 0
  const subsTrend = currentSubs - firstSubs

  return (
    <div className={styles.revenueChart}>
      <div className={styles.sectionHeader}>
        <span className={styles.sectionTitle}>Revenue over time</span>
      </div>
      <div className={styles.revenueStats}>
        <div className={styles.revenueStat}>
          <span className={styles.revenueStatVal}>${currentMrr.toLocaleString()}</span>
          <span className={styles.revenueStatLbl}>MRR now</span>
        </div>
        <div className={styles.revenueStat}>
          <span className={styles.revenueStatVal} style={{ color: mrrChange > 0 ? '#4ade80' : mrrChange < 0 ? '#f87171' : 'var(--text-muted)' }}>
            {mrrChange != null ? `${mrrChange >= 0 ? '+' : ''}$${mrrChange}` : '\u2014'}
            {mrrChangePct != null && <span style={{ fontSize: 11, marginLeft: 4 }}>({mrrChange >= 0 ? '+' : ''}{mrrChangePct}%)</span>}
          </span>
          <span className={styles.revenueStatLbl}>Change, 30 days</span>
        </div>
        <div className={styles.revenueStat}>
          <span className={styles.revenueStatVal} style={{ color: subsTrend > 0 ? '#4ade80' : subsTrend < 0 ? '#f87171' : 'var(--text-muted)' }}>
            {currentSubs} <span style={{ fontSize: 11 }}>({subsTrend >= 0 ? '+' : ''}{subsTrend})</span>
          </span>
          <span className={styles.revenueStatLbl}>Paying</span>
        </div>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} className={styles.revenueSvg} preserveAspectRatio="none">
        <defs>
          <linearGradient id="mrrFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--ut-gold)" stopOpacity="0.25" />
            <stop offset="100%" stopColor="var(--ut-gold)" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        <polygon points={fillPoints} fill="url(#mrrFill)" />
        <polyline
          points={points}
          fill="none"
          stroke="var(--ut-gold)"
          strokeWidth="2"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      </svg>
    </div>
  )
}

// ── Admin Audit Log ──
// Every action an ADMIN takes, as api/routers/auth.py logs it. A test reads that file and fails when an admin route
// logs a name missing here (AdminAudit.test.js), so this list cannot drift from the server again.
export const ADMIN_ACTIONS = new Set([
  'comp_granted', 'comp_revoked', 'force_verified', 'user_deleted', 'password_set_by_admin', 'password_reset_sent',
  'announcement_sent', 'maintenance_toggled', 'tag_added', 'tag_removed', 'ticket_replied', 'ticket_status_changed',
])

function AuditLogSection({ activity }) {
  const [showAuditOnly, setShowAuditOnly] = useState(true)

  const items = showAuditOnly
    ? activity.filter(a => ADMIN_ACTIONS.has(String(a.action || '').toLowerCase()))
    : activity

  return (
    <div className={styles.auditSection}>
      <div className={styles.sectionHeader}>
        <span className={styles.sectionTitle}>{showAuditOnly ? 'Admin actions' : 'All account activity'}</span>
        <button
          type="button"
          className={showAuditOnly ? styles.auditToggleActive : styles.auditToggle}
          onClick={() => setShowAuditOnly(v => !v)}
          aria-pressed={!showAuditOnly}
        >
          {showAuditOnly ? 'Show all activity' : 'Show admin actions only'}
        </button>
      </div>
      <div className={styles.activityList}>
        {items.length === 0 ? (
          <div className={styles.emptyActivity}>{showAuditOnly ? 'No admin actions in the last 200 events.' : 'No activity yet.'}</div>
        ) : items.map((a, i) => (
          <div key={i} className={styles.activityRow}>
            <span className={styles.activityTime}>{timeAgo(a.created_at)}</span>
            <span className={styles.activityEmail}>{a.email || '\u2014'}</span>
            <ActionBadge action={a.action} />
            {a.details && <span className={styles.auditDetails}>{a.details}</span>}
          </div>
        ))}
      </div>
    </div>
  )
}

// ── Page Analytics ──
function PageAnalytics() {
  const [data, setData] = useState([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    fetch('/api/auth/admin/analytics?days=7')
      .then(r => { if (!r.ok) throw new Error('Failed'); return r.json() })
      .then(d => setData(Array.isArray(d) ? d : []))
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [])

  if (loading) return <div className={styles.loading}>Loading analytics...</div>
  if (data.length === 0) return null

  const maxViews = Math.max(...data.map(d => d.views), 1)

  return (
    <div className={styles.analyticsSection}>
      <div className={styles.sectionTitle}>Most-visited pages, last 7 days</div>
      <div className={styles.analyticsBars}>
        {data.slice(0, 15).map(d => (
          <div key={d.page} className={styles.analyticsBarRow}>
            <span className={styles.analyticsBarLabel} title={d.page}>{d.page}</span>
            <div className={styles.analyticsBarTrack}>
              <div
                className={styles.analyticsBar}
                style={{ width: `${(d.views / maxViews) * 100}%` }}
              />
            </div>
            <span className={styles.analyticsBarVal}>{d.views} {d.views === 1 ? 'view' : 'views'}</span>
            <span className={styles.analyticsBarUsers}>{d.unique_users} {d.unique_users === 1 ? 'member' : 'members'}</span>
          </div>
        ))}
      </div>
      {data.length > 15 && <div className={styles.queueClear}>and {data.length - 15} more pages</div>}
    </div>
  )
}

// ── User Detail Drawer ──
function UserDetailDrawer({ userId, onClose, onAction, confirm }) {
  const [user, setUser] = useState(null)
  const [loading, setLoading] = useState(true)
  const [actionLoading, setActionLoading] = useState(null)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [noteText, setNoteText] = useState('')
  const [noteLoading, setNoteLoading] = useState(false)
  const [customTagInput, setCustomTagInput] = useState('')

  // TERM-033: the drawer's re-read after an action. A failed re-read is said out loud.
  // It used to be `.then(r => r.json()).catch(() => null)`: a network failure left the
  // drawer showing pre-action state as if current, and a non-OK answer's error body was
  // set AS the user.
  async function refreshUser() {
    try {
      const r = await fetch(`/api/auth/admin/users/${userId}`)
      if (!r.ok) throw new Error(`Request failed (${r.status})`)
      setUser(await r.json())
    } catch {
      setError('The change was sent, but this drawer could not reload the user, so what it shows may be out of date. Close and reopen it.')
    }
  }

  async function handleAddTag(tag) {
    try {
      await fetch(`/api/auth/admin/users/${userId}/tags`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tag }),
      })
      await refreshUser()
      if (onAction) onAction()
    } catch { /* silent */ }
  }

  async function handleRemoveTag(tag) {
    try {
      await fetch(`/api/auth/admin/users/${userId}/tags/${encodeURIComponent(tag)}`, { method: 'DELETE' })
      await refreshUser()
      if (onAction) onAction()
    } catch { /* silent */ }
  }

  useEffect(() => {
    if (!userId) return
    setLoading(true)
    setError('')
    fetch(`/api/auth/admin/users/${userId}`)
      .then(r => { if (!r.ok) throw new Error('Failed'); return r.json() })
      .then(d => setUser(d))
      .catch(() => setError('Failed to load user details'))
      .finally(() => setLoading(false))
  }, [userId])

  // Escape key closes drawer
  useEffect(() => {
    if (!userId) return
    function handleKey(e) {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [userId, onClose])

  const ASK = {
    comp: () => ({ title: 'Comp this member?', body: <><strong>{user.email}</strong> gets full paid access at no charge until you revoke it.</>, confirmLabel: 'Comp' }),
    revoke: () => ({ title: 'Revoke comped access?', body: <><strong>{user.email}</strong> loses paid access now, unless they also have a paid subscription.</>, confirmLabel: 'Revoke', danger: true }),
    force_verify: () => ({ title: 'Mark this email as verified?', body: <><strong>{user.email}</strong> skips the confirmation email. Use it only for an address you know is real.</>, confirmLabel: 'Verify' }),
    reset_password: () => ({ title: 'Send a password reset email?', body: <><strong>{user.email}</strong> gets a link to choose a new password. Their current password keeps working until they do.</>, confirmLabel: 'Send email' }),
    delete: () => ({ title: 'Delete this account?', body: <><strong>{user.email}</strong> and everything in it (journal, notes, broker links, tickets) is deleted for good. This cannot be undone.</>, confirmLabel: 'Delete account', danger: true, typeToConfirm: user.email }),
  }

  async function handleAction(action, payload = {}) {
    if (confirm && ASK[action] && !(await confirm(ASK[action]()))) return
    setActionLoading(action)
    setError('')
    try {
      let res
      if (action === 'comp' || action === 'revoke') {
        res = await fetch('/api/auth/admin/comp-access', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: user.email, action: action === 'comp' ? 'grant' : 'revoke' }),
        })
      } else if (action === 'force_verify') {
        res = await fetch(`/api/auth/admin/users/${userId}/verify`, { method: 'POST' })
      } else if (action === 'reset_password') {
        res = await fetch(`/api/auth/admin/users/${userId}/reset-password`, { method: 'POST' })
      } else if (action === 'delete') {
        res = await fetch(`/api/auth/admin/users/${userId}`, { method: 'DELETE' })
      }
      if (res && !res.ok) {
        const err = await res.json().catch(() => ({}))
        setError(err.detail || 'Action failed')
      } else if (action === 'delete') {
        if (onAction) onAction()
        onClose()
      } else {
        // Refresh drawer data + parent
        await refreshUser()
        if (onAction) onAction()
      }
    } catch {
      setError('Could not reach the server. Nothing changed.')
    } finally {
      setActionLoading(null)
    }
  }

  function handleCopyStripeId() {
    const stripeId = user?.subscription?.stripe_customer_id || user?.stripe_customer_id
    if (stripeId) {
      copyToClipboard(stripeId)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    }
  }

  async function handleAddNote() {
    if (!noteText.trim()) return
    setNoteLoading(true)
    try {
      const res = await fetch(`/api/auth/admin/users/${userId}/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: noteText.trim() }),
      })
      if (res.ok) {
        setNoteText('')
        // Refresh drawer
        await refreshUser()
      }
    } catch { /* silent */ }
    finally { setNoteLoading(false) }
  }

  if (!userId) return null

  const plan = user ? getUserPlan(user) : 'free'
  const isComped = user?.sub_status === 'comped'
  const daysSinceSignup = user?.created_at
    ? Math.floor((Date.now() - new Date(user.created_at).getTime()) / 86400000)
    : null
  const stripeId = user?.subscription?.stripe_customer_id || user?.stripe_customer_id

  return (
    <>
      <div className={styles.drawerBackdrop} onClick={onClose} />
      <div className={styles.drawer}>
        <div className={styles.drawerHeader}>
          <h2 className={styles.drawerTitle}>User Details</h2>
          <button className={styles.drawerClose} onClick={onClose}>&times;</button>
        </div>

        {loading ? (
          <div className={styles.loading}>Loading...</div>
        ) : error && !user ? (
          <div className={styles.error}>{error}</div>
        ) : user ? (
          <div className={styles.drawerBody}>
            {error && <div className={styles.error}>{error}</div>}

            {/* User Header */}
            <div className={styles.drawerUserHeader}>
              <div className={styles.drawerEmail}>{user.email}</div>
              <div className={styles.drawerMeta}>
                {user.display_name && <span>{user.display_name}</span>}
                <PlanBadge plan={plan} />
                <StatusText status={user.sub_status} />
                {user.role === 'admin' && <span className={styles.adminTag}>ADMIN</span>}
              </div>
            </div>

            {/* Stats Row */}
            <div className={styles.drawerStats}>
              <div className={styles.drawerStat}>
                <span className={styles.drawerStatVal}>{user.journal_count ?? '\u2014'}</span>
                <span className={styles.drawerStatLbl}>Journal Entries</span>
              </div>
              <div className={styles.drawerStat}>
                <span className={styles.drawerStatVal}>{user.watchlist_count ?? '\u2014'}</span>
                <span className={styles.drawerStatLbl}>Watchlists</span>
              </div>
              <div className={styles.drawerStat}>
                <span className={styles.drawerStatVal}>{daysSinceSignup != null ? `${daysSinceSignup}d` : '\u2014'}</span>
                <span className={styles.drawerStatLbl}>Days Since Signup</span>
              </div>
            </div>

            {/* Subscription Lifecycle Timeline */}
            <div className={styles.drawerSection}>
              <div className={styles.drawerSectionTitle}>Lifecycle</div>
              <div className={styles.timeline}>
                <div className={styles.timelineNode}>
                  <span className={styles.timelineDot} style={{ background: '#4ade80' }} />
                  <span className={styles.timelineLabel}>Signed Up</span>
                  <span className={styles.timelineDate}>{formatDate(user.created_at)}</span>
                </div>
                <div className={styles.timelineNode}>
                  <span className={styles.timelineDot} style={{ background: user.email_verified ? '#60a5fa' : '#666' }} />
                  <span className={styles.timelineLabel}>{user.email_verified ? 'Email Verified' : 'Email Not Verified'}</span>
                  <span className={styles.timelineDate}>
                    {user.email_verified
                      ? (user.recent_activity?.find(a => a.action === 'email_verified')
                          ? formatDate(user.recent_activity.find(a => a.action === 'email_verified').created_at)
                          : '\u2713')
                      : '\u23F3 pending'}
                  </span>
                </div>
                <div className={styles.timelineNode}>
                  <span className={styles.timelineDot} style={{ background: user.subscription ? '#c9a84c' : '#666' }} />
                  <span className={styles.timelineLabel}>{user.subscription ? 'Subscribed' : 'No Subscription'}</span>
                  <span className={styles.timelineDate}>
                    {user.subscription ? formatDate(user.subscription.created_at) : '\u23F3 free'}
                  </span>
                </div>
                <div className={styles.timelineNode}>
                  <span className={styles.timelineDot} style={{ background: user.last_login_at ? '#4ade80' : '#666' }} />
                  <span className={styles.timelineLabel}>Last Active</span>
                  <span className={styles.timelineDate}>
                    {user.last_login_at ? timeAgo(user.last_login_at) : '\u2014'}
                  </span>
                </div>
              </div>
            </div>

            {/* Subscription Details */}
            <div className={styles.drawerSection}>
              <div className={styles.drawerSectionTitle}>Subscription</div>
              <div className={styles.drawerFieldGrid}>
                <span className={styles.drawerFieldLabel}>Stripe ID</span>
                <span className={styles.drawerFieldValue}>
                  {stripeId ? (
                    <>
                      {stripeId.slice(0, 14)}...
                      <button
                        className={styles.copyBtn}
                        onClick={handleCopyStripeId}
                        title="Copy full Stripe ID"
                      >
                        {copied ? 'Copied' : 'Copy'}
                      </button>
                    </>
                  ) : '\u2014'}
                </span>
                <span className={styles.drawerFieldLabel}>Period End</span>
                <span className={styles.drawerFieldValue}>
                  {formatDate(user.subscription?.current_period_end || user.current_period_end)}
                </span>
                <span className={styles.drawerFieldLabel}>Plan</span>
                <span className={styles.drawerFieldValue}>{plan}</span>
                <span className={styles.drawerFieldLabel}>Email Verified</span>
                <span className={styles.drawerFieldValue}>{user.email_verified ? 'Yes' : 'No'}</span>
                <span className={styles.drawerFieldLabel}>Last Login</span>
                <span className={styles.drawerFieldValue}>{user.last_login_at ? timeAgo(user.last_login_at) : '\u2014'}</span>
                <span className={styles.drawerFieldLabel}>Signed Up</span>
                <span className={styles.drawerFieldValue}>{formatDate(user.created_at)}</span>
              </div>
            </div>

            {/* Recent Activity */}
            {user.recent_activity && user.recent_activity.length > 0 && (
              <div className={styles.drawerSection}>
                <div className={styles.drawerSectionTitle}>Recent Activity</div>
                <div className={styles.drawerActivityList}>
                  {user.recent_activity.slice(0, 10).map((a, i) => (
                    <div key={i} className={styles.drawerActivityRow}>
                      <span className={styles.activityTime}>{timeAgo(a.created_at)}</span>
                      <ActionBadge action={a.action} />
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Login History */}
            {user.login_history && user.login_history.length > 0 && (
              <div className={styles.drawerSection}>
                <div className={styles.drawerSectionTitle}>Login History</div>
                <div className={styles.loginHistoryList}>
                  {user.login_history.map((l, i) => (
                    <div key={i} className={styles.loginEntry}>
                      <span className={styles.activityTime}>{timeAgo(l.created_at)}</span>
                      <span className={styles.loginIp}>{l.ip_address || 'unknown'}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Engagement */}
            {user.engagement && (
              <div className={styles.drawerSection}>
                <div className={styles.drawerSectionTitle}>Engagement</div>
                <div className={styles.drawerFieldGrid}>
                  <span className={styles.drawerFieldLabel}>Page Views</span>
                  <span className={styles.drawerFieldValue}>{user.engagement.total_page_views ?? 0}</span>
                  <span className={styles.drawerFieldLabel}>Unique Pages</span>
                  <span className={styles.drawerFieldValue}>{user.engagement.unique_pages ?? 0}</span>
                  <span className={styles.drawerFieldLabel}>Last Page</span>
                  <span className={styles.drawerFieldValue}>{user.engagement.last_active_page || '\u2014'}</span>
                </div>
              </div>
            )}

            {/* Tags */}
            <div className={styles.drawerSection}>
              <div className={styles.drawerSectionTitle}>Tags</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                {(user.tags || []).map(t => (
                  <TagPill key={t} tag={t} onRemove={handleRemoveTag} />
                ))}
                {(user.tags || []).length === 0 && (
                  <span style={{ fontSize: 12, color: 'var(--text-muted)', fontStyle: 'italic' }}>No tags</span>
                )}
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 8 }}>
                {PREDEFINED_TAGS.filter(t => !(user.tags || []).includes(t)).map(t => (
                  <button
                    key={t}
                    className={styles.actionBtn}
                    style={{ fontSize: 10, padding: '2px 8px' }}
                    onClick={() => handleAddTag(t)}
                  >
                    + {t}
                  </button>
                ))}
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <Input
                  type="text"
                  aria-label="Custom tag"
                  className={styles.noteInput}
                  placeholder="Custom tag..."
                  value={customTagInput}
                  onChange={e => setCustomTagInput(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && customTagInput.trim()) {
                      handleAddTag(customTagInput.trim())
                      setCustomTagInput('')
                    }
                  }}
                  style={{ flex: 1 }}
                />
                <button
                  className={styles.noteBtn}
                  onClick={() => {
                    if (customTagInput.trim()) {
                      handleAddTag(customTagInput.trim())
                      setCustomTagInput('')
                    }
                  }}
                  disabled={!customTagInput.trim()}
                >
                  Add
                </button>
              </div>
            </div>

            {/* Admin Notes */}
            <div className={styles.drawerSection}>
              <div className={styles.drawerSectionTitle}>Admin Notes</div>
              <div className={styles.notesList}>
                {(user.notes || []).length === 0 ? (
                  <div className={styles.emptyActivity} style={{ padding: 8 }}>No notes yet</div>
                ) : (user.notes || []).map(n => (
                  <div key={n.id} className={styles.noteItem}>
                    <div className={styles.noteHeader}>
                      <span className={styles.noteAdmin}>{n.admin_email}</span>
                      <span className={styles.noteTime}>{timeAgo(n.created_at)}</span>
                    </div>
                    <div className={styles.noteBody}>{n.note}</div>
                  </div>
                ))}
              </div>
              <div className={styles.noteInputRow}>
                <Input
                  type="text"
                  aria-label="Note about this user"
                  className={styles.noteInput}
                  placeholder="Add a note..."
                  value={noteText}
                  onChange={e => setNoteText(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') handleAddNote() }}
                />
                <button
                  className={styles.noteBtn}
                  onClick={handleAddNote}
                  disabled={noteLoading || !noteText.trim()}
                >
                  {noteLoading ? '...' : 'Add'}
                </button>
              </div>
            </div>

            {/* Actions */}
            <div className={styles.drawerSection}>
              <div className={styles.drawerSectionTitle}>Actions</div>
              <div className={styles.drawerActions}>
                {isComped ? (
                  <button
                    className={styles.revokeBtn}
                    onClick={() => handleAction('revoke')}
                    disabled={actionLoading === 'revoke'}
                  >
                    {actionLoading === 'revoke' ? '...' : 'Revoke Comp'}
                  </button>
                ) : (
                  <button
                    className={styles.compBtn}
                    onClick={() => handleAction('comp')}
                    disabled={actionLoading === 'comp'}
                  >
                    {actionLoading === 'comp' ? '...' : 'Comp Access'}
                  </button>
                )}
                {!user.email_verified && (
                  <button
                    className={styles.actionBtn}
                    onClick={() => handleAction('force_verify')}
                    disabled={actionLoading === 'force_verify'}
                  >
                    {actionLoading === 'force_verify' ? '...' : 'Force Verify'}
                  </button>
                )}
                <button
                  className={styles.actionBtn}
                  onClick={() => handleAction('reset_password')}
                  disabled={actionLoading === 'reset_password'}
                >
                  {actionLoading === 'reset_password' ? '...' : 'Reset Password'}
                </button>
                <button
                  className="btn btn-danger"
                  onClick={() => handleAction('delete')}
                  disabled={actionLoading === 'delete'}
                >
                  {actionLoading === 'delete' ? '...' : 'Delete User'}
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </>
  )
}

// ── Ticket Drawer ──
const TICKET_STATUSES = ['open', 'in_progress', 'resolved']
const TICKET_PRIORITIES = ['low', 'normal', 'high', 'urgent']
const PRIORITY_COLORS = { low: '#706b5e', normal: 'var(--text-bright)', high: '#fbbf24', urgent: '#f87171' }

function TicketDrawer({ ticketId, onClose, onRefresh }) {
  const [thread, setThread] = useState(null)
  const [loading, setLoading] = useState(true)
  const [replyText, setReplyText] = useState('')
  const [replying, setReplying] = useState(false)
  const [statusVal, setStatusVal] = useState('')
  const [priorityVal, setPriorityVal] = useState('')
  const messagesEndRef = useRef(null)

  const fetchThread = useCallback(() => {
    if (!ticketId) return
    setLoading(true)
    fetch(`/api/auth/admin/tickets/${ticketId}`)
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        setThread(d)
        if (d?.ticket) {
          setStatusVal(d.ticket.status)
          setPriorityVal(d.ticket.priority || 'normal')
        }
      })
      .catch(() => setThread(null))
      .finally(() => setLoading(false))
  }, [ticketId])

  useEffect(() => { fetchThread() }, [fetchThread])

  useEffect(() => {
    if (thread && messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({ behavior: 'smooth' })
    }
  }, [thread?.messages?.length])

  // Live polling: refresh thread every 3s for real-time chat
  useEffect(() => {
    if (!ticketId) return
    const interval = setInterval(() => {
      fetch(`/api/auth/admin/tickets/${ticketId}`)
        .then(r => r.ok ? r.json() : null)
        .then(d => { if (d) setThread(prev => {
          if (!prev || d.messages?.length !== prev.messages?.length) return d
          return prev
        })})
        .catch(() => {})
    }, 3000)
    return () => clearInterval(interval)
  }, [ticketId])

  useEffect(() => {
    if (!ticketId) return
    function handleKey(e) { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [ticketId, onClose])

  async function handleReply() {
    if (!replyText.trim()) return
    setReplying(true)
    try {
      const res = await fetch(`/api/auth/admin/tickets/${ticketId}/reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: replyText.trim() }),
      })
      if (res.ok) {
        setReplyText('')
        fetchThread()
        if (onRefresh) onRefresh()
      }
    } catch { /* silent */ }
    finally { setReplying(false) }
  }

  async function handleStatusChange(newStatus) {
    setStatusVal(newStatus)
    try {
      await fetch(`/api/auth/admin/tickets/${ticketId}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: newStatus }),
      })
      if (onRefresh) onRefresh()
    } catch { /* silent */ }
  }

  async function handlePriorityChange(newPriority) {
    setPriorityVal(newPriority)
    try {
      await fetch(`/api/auth/admin/tickets/${ticketId}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: statusVal, priority: newPriority }),
      })
      if (onRefresh) onRefresh()
    } catch { /* silent */ }
  }

  if (!ticketId) return null

  return (
    <>
      <div className={styles.drawerBackdrop} onClick={onClose} />
      <div className={styles.drawer}>
        <div className={styles.drawerHeader}>
          <h2 className={styles.drawerTitle}>Ticket Details</h2>
          <button className={styles.drawerClose} onClick={onClose}>&times;</button>
        </div>

        {loading ? (
          <div className={styles.loading}>Loading...</div>
        ) : !thread ? (
          <div className={styles.loading}>Ticket not found</div>
        ) : (
          <div className={styles.drawerBody}>
            {/* Ticket header */}
            <div className={styles.ticketDrawerSubject}>{thread.ticket.subject}</div>
            <div className={styles.ticketDrawerMeta}>
              <span style={{ fontSize: 12, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                {thread.ticket.email || thread.ticket.user_id}
              </span>
              <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                {timeAgo(thread.ticket.created_at)}
              </span>
            </div>

            {/* Status & Priority selectors */}
            <div className={styles.ticketDrawerControls}>
              <div className={styles.ticketDrawerControl}>
                <label className={styles.ticketDrawerLabel}>Status</label>
                <Select
                  aria-label="Ticket status"
                  className={styles.ticketDrawerSelect}
                  value={statusVal}
                  onChange={e => handleStatusChange(e.target.value)}
                >
                  {TICKET_STATUSES.map(s => (
                    <option key={s} value={s}>
                      {s === 'in_progress' ? 'In Progress' : s.charAt(0).toUpperCase() + s.slice(1)}
                    </option>
                  ))}
                </Select>
              </div>
              <div className={styles.ticketDrawerControl}>
                <label className={styles.ticketDrawerLabel}>Priority</label>
                <Select
                  aria-label="Ticket priority"
                  className={styles.ticketDrawerSelect}
                  value={priorityVal}
                  onChange={e => handlePriorityChange(e.target.value)}
                  style={{ color: PRIORITY_COLORS[priorityVal] || 'inherit' }}
                >
                  {TICKET_PRIORITIES.map(p => (
                    <option key={p} value={p}>{p.charAt(0).toUpperCase() + p.slice(1)}</option>
                  ))}
                </Select>
              </div>
            </div>

            {/* Message thread */}
            <div className={styles.ticketDrawerMessages}>
              {thread.messages.map(m => (
                <div
                  key={m.id}
                  className={`${styles.ticketDrawerMsg} ${m.sender_role === 'admin' ? styles.ticketMsgAdmin : styles.ticketMsgUser}`}
                >
                  <div className={styles.ticketMsgMeta}>
                    <span className={styles.ticketMsgSender}>
                      {m.sender_role === 'admin' ? (m.display_name || 'Admin') : (m.display_name || m.email || 'User')}
                    </span>
                    <span className={styles.ticketMsgTime}>{timeAgo(m.created_at)}</span>
                  </div>
                  <div className={styles.ticketMsgText}>{m.message}</div>
                </div>
              ))}
              <div ref={messagesEndRef} />
            </div>

            {/* Admin reply */}
            <div className={styles.ticketDrawerReply}>
              <Textarea
                aria-label="Admin reply"
                className={styles.ticketDrawerReplyInput}
                value={replyText}
                onChange={e => setReplyText(e.target.value)}
                placeholder="Type admin reply..."
                onKeyDown={e => {
                  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault()
                    handleReply()
                  }
                }}
              />
              <button
                className={styles.ticketDrawerReplyBtn}
                onClick={handleReply}
                disabled={replying || !replyText.trim()}
              >
                {replying ? 'Sending...' : 'Send Reply'}
              </button>
            </div>
          </div>
        )}
      </div>
    </>
  )
}

// ── Main Admin Page ──

// ── The console's sections. `?section=` picks one; only the open section mounts, so only its data loads. ──
export const ADMIN_SECTIONS = [
  { id: 'overview', label: 'Overview', icon: 'dashboard', lede: 'Members, revenue and signups at a glance, and the team\u2019s to-do list.' },
  { id: 'members', label: 'Members', icon: 'user', lede: 'Find a member, open their account, comp or revoke access. Every change is logged.' },
  { id: 'support', label: 'Support inbox', icon: 'chat', lede: 'Member tickets and feedback. A reply emails the member a link to the conversation.' },
  { id: 'community', label: 'Community', icon: 'community', lede: 'Announcements to members, reports from The Floor and chat moderation.' },
  { id: 'growth', label: 'Growth', icon: 'graph', lede: 'Where members go, referrals, what they ask AI Search and how often they come back.' },
  { id: 'health', label: 'Health', icon: 'wave', lede: 'Maintenance mode, billing sync, and every data pipeline\u2019s last run.' },
  { id: 'content', label: 'Content and AI', icon: 'sparkle', lede: 'News sources, the catalyst curator\u2019s learned rules, and Compass voice testing.' },
  { id: 'tools', label: 'Review tools', icon: 'wrench', lede: 'The dedicated admin pages: review queues, diagnostics and spend.' },
  { id: 'audit', label: 'Audit log', icon: 'shield', lede: 'What admins changed, newest first, and recent account activity.' },
]
const SECTION_IDS = ADMIN_SECTIONS.map(s => s.id)

// The dedicated admin pages (each has its own route under /admin). Two of them were linked from nowhere before.
export const ADMIN_TOOLS = [
  { to: '/admin/chart-health', label: 'Chart health', icon: 'chart', line: 'Bars audit, liveness and source health.' },
  { to: '/admin/ai-spend', label: 'AI spend', icon: 'dollar', line: 'Every Claude call by feature, model and day, with cache hits.' },
  { to: '/admin/indicator-demand', label: 'Indicator demand', icon: 'ruler', line: 'What members asked Create Indicator for and did not get, ranked.' },
  { to: '/admin/wisdom', label: 'Wisdom loop', icon: 'book', line: 'Review queue, metrics with sample sizes, capture, jobs and reports.' },
  { to: '/admin/pattern-review', label: 'Pattern review', icon: 'eye', line: 'The vision judge\u2019s verdicts. Thumbs and drawn corrections teach it.' },
  { to: '/admin/patterns', label: 'Pattern verification', icon: 'patterns', line: 'Gate 5 shadow-mode operator review.' },
  { to: '/admin/rare-preview', label: 'Rare-pattern preview', icon: 'star', line: 'Live rare-pattern instances to approve or reject before release.' },
  { to: '/admin/landing-analytics', label: 'Landing analytics', icon: 'globe', line: 'Visits and sign-up clicks on the public landing page.' },
]

export default function Admin() {
  const [params, setParams] = useSearchParams()
  const section = SECTION_IDS.includes(params.get('section')) ? params.get('section') : 'overview'
  const sectionMeta = ADMIN_SECTIONS.find(s => s.id === section)
  const goSection = useCallback((id) => {
    setParams(prev => { const next = new URLSearchParams(prev); if (id === 'overview') next.delete('section'); else next.set('section', id); return next })
  }, [setParams])
  const [confirm, confirmDialog] = useConfirm()
  const [notice, setNotice] = useState('')

  // Stats
  const [stats, setStats] = useState(null)
  const [statsLoading, setStatsLoading] = useState(true)
  const [mrrOpen, setMrrOpen] = useState(false)

  // Users
  const [users, setUsers] = useState([])
  const [usersLoading, setUsersLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [planFilter, setPlanFilter] = useState(null)
  const debounceRef = useRef(null)

  // Activity
  const [activity, setActivity] = useState([])
  const [activityLoading, setActivityLoading] = useState(true)

  // MRR History
  const [mrrHistory, setMrrHistory] = useState([])

  // Drawer
  const [drawerUserId, setDrawerUserId] = useState(null)

  // Comp action
  const [compLoading, setCompLoading] = useState(null)

  // Stripe sync
  const [syncing, setSyncing] = useState(false)
  const [syncMsg, setSyncMsg] = useState('')

  // Health
  const [health, setHealth] = useState(null)

  // Active now
  const [activeNow, setActiveNow] = useState(null)
  const [activePopover, setActivePopover] = useState(false)
  const activeRef = useRef(null)

  // Referrals
  const [referralStats, setReferralStats] = useState(null)

  // Error
  const [error, setError] = useState('')

  // Maintenance mode
  const [maintenanceMode, setMaintenanceMode] = useState(false)
  const [maintenanceLoading, setMaintenanceLoading] = useState(false)

  // Feedback
  const [feedback, setFeedback] = useState([])
  const [feedbackLoading, setFeedbackLoading] = useState(true)

  // Support Tickets
  const [ticketStats, setTicketStats] = useState(null)
  const [adminTickets, setAdminTickets] = useState([])
  const [ticketsLoading, setTicketsLoading] = useState(true)
  const [ticketFilter, setTicketFilter] = useState(null)
  const [ticketDrawerId, setTicketDrawerId] = useState(null)

  // Bulk selection
  const [selectedUsers, setSelectedUsers] = useState(new Set())
  const [bulkTagOpen, setBulkTagOpen] = useState(false)

  // ── Fetch Stats ──
  const fetchStats = useCallback(() => {
    setStatsLoading(true)
    fetch('/api/auth/admin/stats')
      .then(r => { if (!r.ok) throw new Error('Failed'); return r.json() })
      .then(d => setStats(d))
      .catch(() => setError('Failed to load stats'))
      .finally(() => setStatsLoading(false))
  }, [])

  useEffect(() => { if (section === 'overview') fetchStats() }, [fetchStats, section])

  // ── Fetch MRR History ──
  useEffect(() => {
    if (section !== 'overview') return
    fetch('/api/auth/admin/mrr-history?days=90')
      .then(r => { if (!r.ok) throw new Error('Failed'); return r.json() })
      .then(d => setMrrHistory(Array.isArray(d) ? d : []))
      .catch(() => {})
  }, [section])

  // ── Fetch Users (debounced search) ──
  const fetchUsers = useCallback(() => {
    setUsersLoading(true)
    const params = new URLSearchParams()
    if (search) params.set('search', search)
    if (planFilter) params.set('plan', planFilter)
    params.set('sort', 'created_at')

    fetch(`/api/auth/admin/users?${params}`)
      .then(r => { if (!r.ok) throw new Error('Failed'); return r.json() })
      .then(d => setUsers(d))
      .catch(() => setError('Failed to load users'))
      .finally(() => setUsersLoading(false))
  }, [search, planFilter])

  useEffect(() => {
    if (section !== 'members') return undefined
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(fetchUsers, 300)
    return () => clearTimeout(debounceRef.current)
  }, [fetchUsers, section])

  // ── Fetch Activity ──
  const fetchActivity = useCallback(() => {
    setActivityLoading(true)
    fetch('/api/auth/admin/activity?limit=200')
      .then(r => { if (!r.ok) throw new Error('Failed'); return r.json() })
      .then(d => setActivity(Array.isArray(d) ? d : d.items || []))
      .catch(() => {})
      .finally(() => setActivityLoading(false))
  }, [])

  useEffect(() => { if (section === 'audit') fetchActivity() }, [fetchActivity, section])

  // ── Fetch Health ──
  useEffect(() => {
    if (section !== 'health') return
    fetch('/api/health')
      .then(r => r.json())
      .then(d => setHealth(d))
      .catch(() => {})
  }, [section])

  // ── Fetch Active Now (every 30s) ──
  const fetchActiveNow = useCallback(() => {
    fetch('/api/auth/admin/active-now')
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d) setActiveNow(d) })
      .catch(() => {})
  }, [])

  // Rule 6: the 30 s poll skips while the app is hidden, and catches up the moment it is shown again.
  useEffect(() => {
    fetchActiveNow()
    const interval = setInterval(() => { if (isAppVisible()) fetchActiveNow() }, 30000)
    const onShow = () => { if (isAppVisible()) fetchActiveNow() }
    document.addEventListener('visibilitychange', onShow)
    return () => { clearInterval(interval); document.removeEventListener('visibilitychange', onShow) }
  }, [fetchActiveNow])

  // Close active popover on outside click
  useEffect(() => {
    if (!activePopover) return
    function handleClick(e) {
      if (activeRef.current && !activeRef.current.contains(e.target)) setActivePopover(false)
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [activePopover])

  // ── Fetch Referral Stats ──
  useEffect(() => {
    if (section !== 'growth') return
    fetch('/api/auth/admin/referrals')
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d) setReferralStats(d) })
      .catch(() => {})
  }, [section])

  // ── Fetch Maintenance State ──
  useEffect(() => {
    fetch('/api/maintenance')
      .then(r => r.json())
      .then(d => setMaintenanceMode(!!d.maintenance))
      .catch(() => {})
  }, [])

  // ── Toggle Maintenance ── (asks first: turning it on signs every member out of the product)
  async function handleToggleMaintenance() {
    const turningOn = !maintenanceMode
    const ok = await confirm(turningOn ? {
      title: 'Turn on maintenance mode?',
      body: <>Every member who is not an admin is locked out until you turn it off. Admins keep full access.</>,
      confirmLabel: 'Turn on', danger: true,
    } : {
      title: 'Turn off maintenance mode?',
      body: <>Members can sign in and use the product again straight away.</>,
      confirmLabel: 'Turn off',
    })
    if (!ok) return
    setMaintenanceLoading(true)
    setError('')
    try {
      const res = await fetch('/api/auth/admin/maintenance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: turningOn }),
      })
      if (res.ok) {
        const d = await res.json()
        setMaintenanceMode(d.maintenance)
        setNotice(d.maintenance ? 'Maintenance mode is on. Members are locked out.' : 'Maintenance mode is off.')
      } else {
        const err = await res.json().catch(() => ({}))
        setError(err.detail || `Maintenance mode was not changed (${res.status}).`)
      }
    } catch { setError('Could not reach the server. Maintenance mode was not changed.') }
    finally { setMaintenanceLoading(false) }
  }

  // ── Fetch Feedback ──
  const fetchFeedback = useCallback(() => {
    setFeedbackLoading(true)
    fetch('/api/auth/admin/feedback?limit=50')
      .then(r => { if (!r.ok) throw new Error('Failed'); return r.json() })
      .then(d => setFeedback(Array.isArray(d) ? d : []))
      .catch(() => {})
      .finally(() => setFeedbackLoading(false))
  }, [])

  useEffect(() => { if (section === 'support') fetchFeedback() }, [fetchFeedback, section])

  // ── Fetch Support Tickets ──
  const fetchTicketStats = useCallback(() => {
    fetch('/api/auth/admin/tickets/stats')
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d) setTicketStats(d) })
      .catch(() => {})
  }, [])

  const fetchAdminTickets = useCallback(() => {
    setTicketsLoading(true)
    const params = new URLSearchParams()
    if (ticketFilter) params.set('status', ticketFilter)
    fetch(`/api/auth/admin/tickets?${params}`)
      .then(r => r.ok ? r.json() : [])
      .then(d => setAdminTickets(Array.isArray(d) ? d : []))
      .catch(() => setAdminTickets([]))
      .finally(() => setTicketsLoading(false))
  }, [ticketFilter])

  useEffect(() => { fetchTicketStats() }, [fetchTicketStats])
  useEffect(() => { if (section === 'support') fetchAdminTickets() }, [fetchAdminTickets, section])

  // ── Bulk Actions ──
  function toggleSelectUser(userId) {
    setSelectedUsers(prev => {
      const next = new Set(prev)
      if (next.has(userId)) next.delete(userId)
      else next.add(userId)
      return next
    })
  }

  function toggleSelectAll() {
    if (selectedUsers.size === users.length) {
      setSelectedUsers(new Set())
    } else {
      setSelectedUsers(new Set(users.map(u => u.id)))
    }
  }

  // Runs one admin request per selected member; returns how many failed (a failure is never swallowed silently).
  async function eachSelected(run) {
    let failed = 0
    for (const uid of selectedUsers) {
      const u = users.find(x => x.id === uid)
      if (!u) continue
      try { const r = await run(u); if (!r.ok) failed += 1 } catch { failed += 1 }
    }
    return failed
  }
  function reportBulk(verb, failed) {
    const n = selectedUsers.size
    if (failed) setError(`${verb} ${n - failed} of ${n}. ${failed} failed; check them in the list and try again.`)
    else setNotice(`${verb} ${n} member${n === 1 ? '' : 's'}.`)
  }

  async function handleBulkComp() {
    const n = selectedUsers.size
    if (!(await confirm({
      title: `Comp ${n} member${n === 1 ? '' : 's'}?`,
      body: <>Each gets full paid access at no charge until you revoke it. This is logged in the audit log.</>,
      confirmLabel: `Comp ${n}`,
    }))) return
    setError('')
    const failed = await eachSelected(u => fetch('/api/auth/admin/comp-access', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: u.email, action: 'grant' }),
    }))
    reportBulk('Comped', failed)
    setSelectedUsers(new Set())
    fetchUsers()
  }

  async function handleBulkVerify() {
    const n = selectedUsers.size
    if (!(await confirm({
      title: `Mark ${n} email${n === 1 ? '' : 's'} as verified?`,
      body: <>Use this only for addresses you know are real: it skips the confirmation email.</>,
      confirmLabel: 'Verify',
    }))) return
    setError('')
    const failed = await eachSelected(u => fetch(`/api/auth/admin/users/${u.id}/verify`, { method: 'POST' }))
    reportBulk('Verified', failed)
    setSelectedUsers(new Set())
    fetchUsers()
  }

  async function handleBulkTag(tag) {
    setBulkTagOpen(false)
    setError('')
    const failed = await eachSelected(u => fetch(`/api/auth/admin/users/${u.id}/tags`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tag }),
    }))
    reportBulk(`Tagged \u201c${tag}\u201d on`, failed)
    setSelectedUsers(new Set())
    fetchUsers()
  }

  // ── Comp/Revoke ──
  async function handleComp(email, action) {
    const grant = action === 'grant'
    if (!(await confirm(grant ? {
      title: 'Comp this member?',
      body: <><strong>{email}</strong> gets full paid access at no charge until you revoke it.</>,
      confirmLabel: 'Comp',
    } : {
      title: 'Revoke comped access?',
      body: <><strong>{email}</strong> loses paid access now, unless they also have a paid subscription.</>,
      confirmLabel: 'Revoke', danger: true,
    }))) return
    setCompLoading(email)
    setError('')
    try {
      const res = await fetch('/api/auth/admin/comp-access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, action }),
      })
      if (!res.ok) {
        const err = await res.json()
        setError(err.detail || 'Failed')
        return
      }
      setNotice(grant ? `Comped ${email}.` : `Revoked comped access for ${email}.`)
      fetchUsers()
    } catch {
      setError('Could not reach the server. Nothing changed.')
    } finally {
      setCompLoading(null)
    }
  }

  // ── Force Verify ──
  async function handleForceVerify(userId) {
    const u = users.find(x => x.id === userId)
    if (!(await confirm({
      title: 'Mark this email as verified?',
      body: <><strong>{u?.email || 'This member'}</strong> skips the confirmation email. Use it only for an address you know is real.</>,
      confirmLabel: 'Verify',
    }))) return
    try {
      const res = await fetch(`/api/auth/admin/users/${userId}/verify`, { method: 'POST' })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        setError(err.detail || 'Verify failed')
        return
      }
      // Small delay to let DB commit propagate before re-fetching
      await new Promise(r => setTimeout(r, 300))
      fetchUsers()
      fetchStats()
      fetchActivity()
    } catch {
      setError('Network error')
    }
  }

  // ── Delete User ──
  async function handleDelete(userId, email) {
    if (!(await confirm({
      title: 'Delete this account?',
      body: <><strong>{email}</strong> and everything in it (journal, notes, broker links, tickets) is deleted for good. This cannot be undone.</>,
      confirmLabel: 'Delete account', danger: true, typeToConfirm: email,
    }))) return
    try {
      const res = await fetch(`/api/auth/admin/users/${userId}`, { method: 'DELETE' })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        setError(err.detail || 'Delete failed')
        return
      }
      setNotice(`Deleted ${email}.`)
      fetchUsers()
    } catch {
      setError('Could not reach the server. Nothing was deleted.')
    }
  }

  // ── Stripe Sync ──
  async function handleSync() {
    setSyncing(true)
    setSyncMsg('')
    try {
      const res = await fetch('/api/auth/admin/sync-subscriptions', { method: 'POST' })
      const data = await res.json()
      setSyncMsg(`Synced ${data.synced?.length || 0} subscription(s)`)
      fetchUsers()
      fetchStats()
    } catch {
      setSyncMsg('Sync failed')
    } finally {
      setSyncing(false)
    }
  }

  // ── Drawer callbacks ──
  function handleDrawerAction() {
    fetchUsers()
    fetchStats()
    fetchActivity()
  }

  // ── Derived stats ──
  const conversionRate = stats && stats.total_users > 0
    ? ((stats.pro_subscribers / stats.total_users) * 100).toFixed(1)
    : '0.0'

  const openTickets = ticketStats ? (ticketStats.open ?? 0) : 0
  // Waiting = the member wrote and we have not answered since (server-derived; an older server without the field
  // falls back to the open count). The oldest wait is what members feel, so the overview leads with it.
  const waitingTickets = ticketStats ? (ticketStats.waiting ?? openTickets) : 0
  const oldestWaitAt = ticketStats?.oldest_waiting_at ? parseServerTime(ticketStats.oldest_waiting_at) : null
  const oldestWaitH = oldestWaitAt && !Number.isNaN(oldestWaitAt.getTime()) ? (Date.now() - oldestWaitAt.getTime()) / 3.6e6 : null
  const oldestWaitText = oldestWaitH == null ? null
    : oldestWaitH < 1 ? 'under an hour' : oldestWaitH < 48 ? `${Math.floor(oldestWaitH)}h` : `${Math.floor(oldestWaitH / 24)} days`

  return (
    <div className={`uct-sig ${styles.page}`}>
      <header className={styles.header}>
        <div className={styles.headText}>
          <h1 className={styles.heading}>Admin</h1>
          <p className={styles.headLede}>Run the product: members, support, health and the review queues.</p>
        </div>
        <div className={styles.headerRight}>
          {activeNow && (
            <span className={styles.onlineWrap} ref={activeRef}>
              <button
                type="button"
                className={styles.onlineBadge}
                onClick={() => setActivePopover(v => !v)}
                aria-expanded={activePopover}
                aria-controls="admin-online-now"
              >
                <span className={styles.onlineDot} />
                {activeNow.count} online now
              </button>
              {activePopover && activeNow.users && (
                <div className={styles.onlinePopover} id="admin-online-now" role="region" aria-label="Members online now">
                  {activeNow.users.length === 0 ? (
                    <div className={styles.emptyActivity}>No one online</div>
                  ) : activeNow.users.map((u, i) => (
                    <div key={i} className={styles.onlinePopoverRow}>
                      <span className={styles.onlinePopoverEmail}>{u.email}</span>
                      <span className={styles.onlinePopoverPage}>{u.page}</span>
                    </div>
                  ))}
                </div>
              )}
            </span>
          )}
        </div>
      </header>

      {maintenanceMode && (
        <div className={styles.maintenanceBanner} role="status">
          <UIcon name="warning" size={15} gold={false} />
          <span>Maintenance mode is on: members who are not admins are locked out.</span>
          <button type="button" className={styles.bannerBtn} onClick={() => goSection('health')}>Open Health</button>
        </div>
      )}

      <div className={styles.console}>
        <nav className={styles.rail} aria-label="Admin sections">
          <ul className={styles.railList}>
            {ADMIN_SECTIONS.map(s => (
              <li key={s.id}>
                <Link
                  to={s.id === 'overview' ? '/admin' : `/admin?section=${s.id}`}
                  className={section === s.id ? styles.railItemOn : styles.railItem}
                  aria-current={section === s.id ? 'page' : undefined}
                >
                  <UIcon name={s.icon} size={15} gold={false} />
                  <span className={styles.railLabel}>{s.label}</span>
                  {s.id === 'support' && openTickets > 0 && (
                    <span className={styles.railCount} aria-label={`${openTickets} open`}>{openTickets}</span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        </nav>

        <div className={styles.railMenu}>
          <ChoiceMenu
            value={section}
            onChange={goSection}
            ariaLabel="Admin section"
            options={ADMIN_SECTIONS.map(s => ({ value: s.id, label: s.id === 'support' && openTickets ? `${s.label} (${openTickets} open)` : s.label }))}
          />
        </div>

        <main className={styles.content} aria-labelledby="admin-section-title">
          <div className={styles.sectionHead}>
            <h2 id="admin-section-title" className={styles.sectionHeading}>{sectionMeta.label}</h2>
            <p className={styles.sectionLede}>{sectionMeta.lede}</p>
          </div>

          {error && (
            <div className={styles.error} role="alert">
              <span>{error}</span>
              <button type="button" className={styles.noteClose} onClick={() => setError('')} aria-label="Dismiss">
                <UIcon name="x" size={13} gold={false} />
              </button>
            </div>
          )}
          {notice && !error && (
            <div className={styles.notice} role="status">
              <span>{notice}</span>
              <button type="button" className={styles.noteClose} onClick={() => setNotice('')} aria-label="Dismiss">
                <UIcon name="x" size={13} gold={false} />
              </button>
            </div>
          )}

          {section === 'overview' && (
            <>
              {/* ── Section 1: Stats Cards (Row 1) ── */}
              <div className={styles.statsGrid}>
                <div className={styles.statCard}>
                  <span className={styles.statNumber}>{statsLoading ? '\u2014' : stats?.total_users ?? 0}</span>
                  <span className={styles.statLabel}>Members</span>
                </div>
                <div className={styles.statCard}>
                  <span className={styles.statNumber}>{statsLoading ? '\u2014' : stats?.pro_subscribers ?? 0}</span>
                  <span className={styles.statLabel}>Paying or comped</span>
                </div>
                <button
                  type="button"
                  className={`${styles.statCard} ${styles.statCardClickable}`}
                  onClick={() => setMrrOpen(v => !v)}
                  aria-expanded={mrrOpen}
                  style={{ position: 'relative' }}
                >
                  <span className={styles.statNumber}>
                    {statsLoading ? '\u2014' : `$${(stats?.mrr ?? 0).toLocaleString()}`}
                  </span>
                  <span className={styles.statLabel}>MRR</span>
                  <MRRPopover stats={stats} visible={mrrOpen} onClose={() => setMrrOpen(false)} />
                </button>
                <div className={styles.statCard}>
                  <span className={styles.statNumber}>{statsLoading ? '\u2014' : stats?.new_signups_7d ?? 0}</span>
                  <span className={styles.statLabel}>New this week</span>
                </div>
              </div>

              {/* ── Stats Cards (Row 2) ── */}
              <div className={styles.statsGrid}>
                <div className={styles.statCard}>
                  <span className={styles.statNumber}>{statsLoading ? '\u2014' : `${conversionRate}%`}</span>
                  <span className={styles.statLabel}>Paid share</span>
                </div>
                <div className={styles.statCard}>
                  <span className={styles.statNumber}>{statsLoading ? '\u2014' : stats?.unverified_count ?? 0}</span>
                  <span className={styles.statLabel}>Unverified emails</span>
                </div>
                <div className={styles.statCard}>
                  <span className={styles.statNumber}>{statsLoading ? '\u2014' : stats?.active_sessions ?? 0}</span>
                  <span className={styles.statLabel}>Signed-in sessions</span>
                </div>
                <div className={styles.statCard}>
                  <span className={styles.statNumber}>{statsLoading ? '\u2014' : stats?.churn_30d ?? 0}</span>
                  <span className={styles.statLabel}>Cancelled, 30 days</span>
                </div>
              </div>
              {(waitingTickets > 0 || maintenanceMode) && (
                <div className={styles.attention}>
                  {waitingTickets > 0 && (
                    <button type="button" className={`${styles.attentionRow} ${oldestWaitH >= 24 ? styles.attentionLate : ''}`} onClick={() => goSection('support')}>
                      <UIcon name="chat" size={14} gold={false} />
                      <span>
                        {waitingTickets} ticket{waitingTickets === 1 ? '' : 's'} waiting for a reply
                        {oldestWaitText && <span className={styles.attentionMeta}> · oldest has waited {oldestWaitText}</span>}
                      </span>
                      <UIcon name="chevronRight" size={13} gold={false} />
                    </button>
                  )}
                </div>
              )}
              <AdminTodoList />
              {/* ── Section 2: Signups Chart ── */}
              <div className={styles.chartSection}>
                <div className={styles.chartTitle}>
                  Signups, last 30 days ({stats?.new_signups_30d ?? 0})
                </div>
                {stats?.signups_by_day ? (
                  <SignupsChart data={stats.signups_by_day} />
                ) : (
                  <div className={styles.loading}>Loading chart...</div>
                )}
              </div>
              <RevenueChart data={mrrHistory} />
            </>
          )}

          {section === 'members' && (
            <>
              {/* ── Section 4: User Management Table ── */}
              <div className={styles.usersSection}>
                <div className={styles.sectionHeader}>
                  <span className={styles.sectionTitle}>{usersLoading ? 'Members' : `Members (${users.length})`}</span>
                  <button
                    className={styles.csvBtn}
                    onClick={() => exportUsersCSV(users)}
                    disabled={users.length === 0}
                  >
                    Export CSV
                  </button>
                </div>

                <div className={styles.controls}>
                  <Input
                    type="text"
                    aria-label="Search users by email"
                    className={styles.searchInput}
                    placeholder="Search by email"
                    value={search}
                    onChange={e => setSearch(e.target.value)}
                  />
                  <div className={styles.filterPills}>
                    {FILTERS.map(f => (
                      <button
                        key={f.key ?? 'all'}
                        className={planFilter === f.key ? styles.pillActive : styles.pill}
                        onClick={() => setPlanFilter(f.key)}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>

                {usersLoading ? (
                  <div className={styles.loading}>Loading members…</div>
                ) : (
                  <div className={styles.tableWrap}>
                    <table className={`${styles.table} ${styles.membersTable}`}>
                      <thead>
                        <tr>
                          <th style={{ width: 32 }}>
                            <Checkbox
                              aria-label="Select all users"
                              indeterminate={selectedUsers.size > 0 && selectedUsers.size < users.length}
                              className={styles.checkbox}
                              checked={users.length > 0 && selectedUsers.size === users.length}
                              onChange={toggleSelectAll}
                            />
                          </th>
                          <th>Email</th>
                          <th>Name</th>
                          <th>Tags</th>
                          <th>Plan</th>
                          <th>Status</th>
                          <th className={styles.hideOnMobile}>Verified</th>
                          <th className={styles.hideOnMobile}>Last sign-in</th>
                          <th>Signup</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {users.length === 0 ? (
                          <tr><td colSpan={10} className={styles.emptyRow}>{search || planFilter ? 'No members match.' : 'No members yet.'}</td></tr>
                        ) : users.map(u => {
                          const plan = getUserPlan(u)
                          const isComped = u.sub_status === 'comped'
                          return (
                            <tr key={u.id}>
                              <td className={styles.mcCheck}>
                                <Checkbox
                                  aria-label={`Select ${u.email}`}
                                  className={styles.checkbox}
                                  checked={selectedUsers.has(u.id)}
                                  onChange={() => toggleSelectUser(u.id)}
                                />
                              </td>
                              <td className={`${styles.emailCell} ${styles.mcEmail}`}>
                                <button type="button" className={styles.emailBtn} onClick={() => setDrawerUserId(u.id)} title="Open this member's account">
                                  {u.email}
                                </button>
                              </td>
                              <td className={`${styles.nameCell} ${styles.mcName}`}>{u.display_name || '\u2014'}</td>
                              <td className={styles.mcTags}>
                                <div className={styles.memberTags}>
                                  {(u.tags || []).map(t => <TagPill key={t} tag={t} />)}
                                </div>
                              </td>
                              <td className={styles.mcPlan}><PlanBadge plan={plan} /></td>
                              <td className={styles.mcStatus}><StatusText status={u.sub_status} /></td>
                              <td className={styles.hideOnMobile}>
                                {u.email_verified
                                  ? <span className={styles.verifiedYes}>&#10003;</span>
                                  : <span className={styles.verifiedNo}>&#10007;</span>
                                }
                              </td>
                              <td className={`${styles.dateCell} ${styles.hideOnMobile}`}>
                                {u.last_login_at ? timeAgo(u.last_login_at) : '\u2014'}
                              </td>
                              <td className={`${styles.dateCell} ${styles.mcSignup}`}>{formatDate(u.created_at)}</td>
                              <td className={`${styles.actionsCell} ${styles.mcActions}`}>
                                {u.stripe_customer_id && (
                                  <a
                                    href={`https://dashboard.stripe.com/customers/${u.stripe_customer_id}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className={styles.stripeLink}
                                    title="Open in Stripe"
                                    onClick={e => e.stopPropagation()}
                                  >
                                    $
                                  </a>
                                )}
                                {isComped ? (
                                  <button
                                    className={styles.revokeBtn}
                                    onClick={() => handleComp(u.email, 'revoke')}
                                    disabled={compLoading === u.email}
                                  >
                                    {compLoading === u.email ? '...' : 'Revoke'}
                                  </button>
                                ) : (
                                  <button
                                    className={styles.compBtn}
                                    onClick={() => handleComp(u.email, 'grant')}
                                    disabled={compLoading === u.email}
                                  >
                                    {compLoading === u.email ? '...' : 'Comp'}
                                  </button>
                                )}
                                {!u.email_verified && (
                                  <button
                                    className={styles.verifyBtn}
                                    onClick={() => handleForceVerify(u.id)}
                                    title="Force verify email"
                                  >
                                    Verify
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className={styles.deleteBtn}
                                  onClick={() => handleDelete(u.id, u.email)}
                                  aria-label={`Delete ${u.email}`}
                                  title="Delete this account"
                                >
                                  <UIcon name="trash" size={13} gold={false} />
                                </button>
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
              {/* ── Bulk Action Bar ── */}
              {selectedUsers.size > 0 && (
                <div className={styles.bulkBar}>
                  <span style={{ fontSize: 13, color: 'var(--text-bright)', fontWeight: 600 }}>
                    {selectedUsers.size} user{selectedUsers.size !== 1 ? 's' : ''} selected
                  </span>
                  <button type="button" className={styles.compBtn} onClick={handleBulkComp}>Comp</button>
                  <button type="button" className={styles.verifyBtn} onClick={handleBulkVerify}>Verify</button>
                  <div style={{ position: 'relative' }}>
                    <button type="button" className={styles.actionBtn} onClick={() => setBulkTagOpen(v => !v)} aria-expanded={bulkTagOpen}>Tag</button>
                    {bulkTagOpen && (
                      <div style={{
                        position: 'absolute', bottom: '100%', left: 0, marginBottom: 8,
                        background: '#1a1c17', border: '1px solid rgba(255,255,255,0.1)',
                        borderRadius: 8, padding: 8, display: 'flex', flexDirection: 'column', gap: 4,
                        zIndex: 210, minWidth: 140,
                      }}>
                        {PREDEFINED_TAGS.map(t => (
                          <button
                            key={t}
                            className={styles.actionBtn}
                            style={{ fontSize: 11, textAlign: 'left' }}
                            onClick={() => handleBulkTag(t)}
                          >
                            {t}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <button
                    className={styles.actionBtn}
                    onClick={() => setSelectedUsers(new Set())}
                  >
                    Clear
                  </button>
                </div>
              )}
            </>
          )}

          {section === 'support' && (
            <>
              {/* ── Section 9: Support Tickets ── */}
              <div className={styles.healthSection}>
                <div className={styles.sectionHeader}>
                  <span className={styles.sectionTitle}>Tickets</span>
                  <button className="btn btn-secondary btn-sm" onClick={() => { fetchTicketStats(); fetchAdminTickets() }} disabled={ticketsLoading}>
                    {ticketsLoading ? 'Loading\u2026' : 'Refresh'}
                  </button>
                </div>

                {/* Stats row */}
                {ticketStats && (
                  <div className={styles.ticketStatsRow}>
                    {[
                      { label: 'Open', value: ticketStats.open, cls: styles.ticketStatOpen },
                      { label: 'In progress', value: ticketStats.in_progress, cls: styles.ticketStatProgress },
                      { label: 'Resolved', value: ticketStats.resolved, cls: styles.ticketStatResolved },
                    ].map(s => (
                      <div key={s.label} className={`${styles.ticketStatMini} ${s.cls}`}>
                        <span className={styles.ticketStatMiniVal}>{s.value}</span>
                        <span className={styles.ticketStatMiniLabel}>{s.label}</span>
                      </div>
                    ))}
                  </div>
                )}

                {/* Filter pills */}
                <div className={styles.ticketFilters}>
                  {[
                    { key: null, label: 'All' },
                    { key: 'open', label: 'Open' },
                    { key: 'in_progress', label: 'In progress' },
                    { key: 'resolved', label: 'Resolved' },
                  ].map(f => (
                    <button
                      key={f.label}
                      className={`${styles.ticketFilterPill} ${ticketFilter === f.key ? styles.ticketFilterActive : ''}`}
                      onClick={() => setTicketFilter(f.key)}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                {/* Ticket table */}
                <div className={styles.tableWrap}>
                  <table className={styles.table}>
                    <thead>
                      <tr>
                        <th>Email</th>
                        <th>Subject</th>
                        <th>Category</th>
                        <th>Status</th>
                        <th>Msgs</th>
                        <th>Priority</th>
                        <th>Updated</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ticketsLoading && adminTickets.length === 0 ? (
                        <tr><td colSpan={7} className={styles.loading}>Loading tickets...</td></tr>
                      ) : adminTickets.length === 0 ? (
                        <tr><td colSpan={7} className={styles.emptyActivity}>No tickets</td></tr>
                      ) : (
                        adminTickets.map(t => (
                          <tr
                            key={t.id}
                            className={styles.ticketRow}
                            onClick={() => setTicketDrawerId(t.id)}
                            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setTicketDrawerId(t.id) } }}
                            tabIndex={0}
                            aria-label={`Open ticket: ${t.subject}`}
                          >
                            <td style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>{t.email}</td>
                            <td>
                              {t.subject}
                              {t.last_sender === 'admin' && <span className={styles.ticketAdminDot} />}
                            </td>
                            <td><span className={`${styles.ticketCatPill} ${styles[`tCat_${t.category}`] || ''}`}>{({ bug: 'Broken', question: 'Question', account: 'Account', feature: 'Idea', other: 'Other' })[t.category] || t.category}</span></td>
                            <td>
                              <span className={`${styles.ticketStatusPill} ${styles[`tStatus_${t.status}`] || ''}`}>
                                {t.status === 'in_progress' ? 'In progress' : t.status === 'open' ? 'Open' : 'Resolved'}
                              </span>
                            </td>
                            <td style={{ textAlign: 'center' }}>{t.message_count}</td>
                            <td>
                              <span style={{ color: t.priority === 'urgent' ? '#f87171' : t.priority === 'high' ? '#fbbf24' : 'var(--text-muted)', fontSize: 11, textTransform: 'capitalize' }}>
                                {({ low: 'Low', normal: 'Normal', high: 'High', urgent: 'Urgent' })[t.priority || 'normal'] || t.priority}
                              </span>
                            </td>
                            <td style={{ fontSize: 11, color: 'var(--text-muted)' }}>{timeAgo(t.updated_at)}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
              {/* ── Section 8: Feedback ── */}
              <div className={styles.healthSection}>
                <div className={styles.sectionHeader}>
                  <span className={styles.sectionTitle}>Feedback</span>
                  <button className="btn btn-secondary btn-sm" onClick={fetchFeedback} disabled={feedbackLoading}>
                    {feedbackLoading ? 'Loading\u2026' : 'Refresh'}
                  </button>
                </div>
                <div className={styles.feedbackList}>
                  {feedbackLoading && feedback.length === 0 ? (
                    <div className={styles.loading}>Loading feedback...</div>
                  ) : feedback.length === 0 ? (
                    <div className={styles.emptyActivity}>No feedback yet</div>
                  ) : (
                    feedback.map(fb => (
                      <div key={fb.id} className={styles.feedbackItem}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                          <span style={{ fontSize: 12, color: 'var(--text-bright)', fontFamily: 'var(--font-mono)' }}>{fb.email}</span>
                          <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>{timeAgo(fb.created_at)}</span>
                        </div>
                        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 4 }}>
                          {fb.page && <span style={{ fontSize: 10, color: 'var(--text-muted)', background: 'rgba(255,255,255,0.04)', padding: '1px 6px', borderRadius: 4 }}>{fb.page}</span>}
                          {fb.rating && <StarRating value={fb.rating} />}
                        </div>
                        <div style={{ fontSize: 13, color: 'var(--text)', lineHeight: 1.5 }}>{fb.message}</div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </>
          )}

          {section === 'community' && (
            <>
              <AnnouncementSection />
              <CommunityReportsPanel />
              <ChatModerationPanel />
            </>
          )}

          {section === 'growth' && (
            <>
              <PageAnalytics />
              {/* ── Section 6: Referrals ── */}
              {referralStats && (
                <div className={styles.referralSection}>
                  <div className={styles.sectionTitle}>Referrals</div>
                  <div className={styles.statsGrid} style={{ marginTop: 12, marginBottom: 12 }}>
                    <div className={styles.statCard}>
                      <span className={styles.statNumber}>{referralStats.total_referrals}</span>
                      <span className={styles.statLabel}>Referred</span>
                    </div>
                    <div className={styles.statCard}>
                      <span className={styles.statNumber}>{referralStats.completed_referrals}</span>
                      <span className={styles.statLabel}>Completed</span>
                    </div>
                    <div className={styles.statCard}>
                      <span className={styles.statNumber}>{referralStats.conversion_rate}%</span>
                      <span className={styles.statLabel}>Converted</span>
                    </div>
                  </div>
                  {referralStats.top_referrers && referralStats.top_referrers.length > 0 && (
                    <div className={styles.tableWrap}>
                      <table className={styles.table}>
                        <thead>
                          <tr>
                            <th>Email</th>
                            <th>Code</th>
                            <th>Referrals</th>
                          </tr>
                        </thead>
                        <tbody>
                          {referralStats.top_referrers.map((r, i) => (
                            <tr key={i}>
                              <td className={styles.emailCell}>{r.email}</td>
                              <td className={styles.dateCell}>{r.code}</td>
                              <td>{r.successful}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
              <AiSearchInsightsPanel />
              <NotebookReturnMetricsPanel />
            </>
          )}

          {section === 'health' && (
            <>
              {/* ── Section 7: System Health ── */}
              <div className={styles.healthSection}>
                <div className={styles.sectionTitle}>Site controls</div>
                <div className={styles.healthGrid}>
                  <div className={styles.healthItem}>
                    <span className={styles.healthLabel}>Latest Morning Wire</span>
                    <span className={styles.healthValue}>
                      {health?.wire_date || health?.wire_data_date || '\u2014'}
                    </span>
                  </div>
                  <div className={styles.healthItem}>
                    <span className={styles.healthLabel}>Billing sync</span>
                    <div className={styles.healthSyncRow}>
                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={handleSync}
                        disabled={syncing}
                      >
                        {syncing ? 'Syncing\u2026' : 'Sync subscriptions from Stripe'}
                      </button>
                      {syncMsg && <span className={styles.syncMsg}>{syncMsg}</span>}
                    </div>
                  </div>
                  <div className={styles.healthItem}>
                    <span className={styles.healthLabel}>Maintenance</span>
                    <div className={styles.healthSyncRow}>
                      <label className={styles.maintenanceToggle}>
                        <input
                          type="checkbox"
                          aria-label="Maintenance mode"
                          checked={maintenanceMode}
                          onChange={handleToggleMaintenance}
                          disabled={maintenanceLoading}
                        />
                        <span className={styles.maintenanceSwitch} />
                      </label>
                      <span style={{ fontSize: 12, color: maintenanceMode ? '#f87171' : 'var(--text-muted)' }}>
                        {maintenanceMode ? 'On' : 'Off'}
                      </span>
                      {maintenanceMode && (
                        <span className={styles.maintenanceWarning}>All non-admin users are locked out</span>
                      )}
                    </div>
                  </div>
                </div>
              </div>
              <DataPipelineHealthPanel />
              <ThemeEngineHealthPanel />
              <CompassHealthPanel />
              <AlertOpsPanel />
              <InteractionSpeedSection />
            </>
          )}

          {section === 'content' && (
            <>
              <TwitterAccountsPanel />
              <CatalystRulesPanel />
              <VoiceTestingBlock />
            </>
          )}

          {section === 'tools' && (
            <ul className={styles.toolGrid}>
              {ADMIN_TOOLS.map(tool => (
                <li key={tool.to}>
                  <Link to={tool.to} className={styles.toolCard}>
                    <span className={styles.toolIcon}><UIcon name={tool.icon} size={16} gold={false} /></span>
                    <span className={styles.toolText}>
                      <span className={styles.toolName}>{tool.label}</span>
                      <span className={styles.toolLine}>{tool.line}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}

          {section === 'audit' && (
            <>
              <AuditLogSection activity={activity} />
              <ActivityFeed
                items={activity.filter(a => ['login', 'signup', 'email_verified'].includes(String(a.action || '').toLowerCase()))}
                loading={activityLoading}
                onRefresh={fetchActivity}
              />
            </>
          )}
        </main>
      </div>

      {/* ── Ticket Drawer ── */}
      {ticketDrawerId && (
        <TicketDrawer
          ticketId={ticketDrawerId}
          onClose={() => setTicketDrawerId(null)}
          onRefresh={() => { fetchTicketStats(); fetchAdminTickets() }}
        />
      )}
      {/* ── User Detail Drawer ── */}
      {drawerUserId && (
        <UserDetailDrawer
          userId={drawerUserId}
          onClose={() => setDrawerUserId(null)}
          onAction={handleDrawerAction}
          confirm={confirm}
        />
      )}
      {confirmDialog}
    </div>
  )
}
