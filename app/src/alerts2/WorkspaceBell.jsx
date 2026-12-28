// app/src/alerts2/WorkspaceBell.jsx — Alerts v2: the bell on the workspace's top row (beside the camera and Merge).
//
// Inbox = what went off and site notices (GET /api/alerts, the same SWR key the center alert and AlertBell read).
// Active = every armed price alert (ALL_ALERTS_KEY, the key the Alerts widget and the chart's alert card read).
// Footer: Test alert (fires a sample center alert), Alert settings, Mark all read.
import { useContext, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import useSWR from 'swr'
import { AuthContext } from '../context/AuthContext'
import { ALL_ALERTS_KEY, alertState, isMoveAlert, moveText, optionTags } from '../lib/alertKinds'
import { alertPriceText } from '../lib/alertPrice'
import { setAlertSpotlight } from '../lib/alertSpotlight'
import { relativeTime } from '../lib/presentation/relativeTime'
import { stripMarkdown } from '../lib/inlineMarkdown'
import { popSampleAlert, openAlertSettings, openCreateAlert } from './popBus'
import styles from './WorkspaceBell.module.css'

const fetcher = (url) => fetch(url, { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : []))
const BellIcon = ({ size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
  </svg>
)

export default function WorkspaceBell({ className = '' }) {
  const auth = useContext(AuthContext)
  const userId = auth?.user?.id ?? null
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState('inbox')
  const [pos, setPos] = useState({ top: 48, right: 8 })
  const btnRef = useRef(null)
  const menuRef = useRef(null)
  const { data: feed, mutate } = useSWR(userId ? ['/api/alerts?limit=20', userId] : null, ([url]) => fetcher(url), { refreshInterval: 60000 })
  const { data: all } = useSWR(open && userId ? ALL_ALERTS_KEY : null, fetcher)
  const items = Array.isArray(feed) ? feed : []
  const unread = items.filter((a) => !a.read).length
  const armed = (Array.isArray(all) ? all : []).filter((a) => alertState(a) === 'armed')

  useEffect(() => {
    if (!open) return undefined
    const onDown = (e) => {
      if (menuRef.current?.contains(e.target) || btnRef.current?.contains(e.target)) return
      setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  const markRead = async (id) => { await fetch(`/api/alerts/${id}/read`, { method: 'POST', credentials: 'same-origin' }).catch(() => {}); mutate() }
  const markAll = async () => { await fetch('/api/alerts/read-all', { method: 'POST', credentials: 'same-origin' }).catch(() => {}); mutate() }
  const openRow = (a) => {
    if (!a.read) markRead(a.id)
    const url = a.data?.research_url
    if (url) { setOpen(false); navigate(url) }
  }
  const openArmed = (a) => {
    const sym = String(a.sym || '').toUpperCase()
    setOpen(false)
    navigate(`/charts?sym=${encodeURIComponent(sym)}`)
    setAlertSpotlight({ id: a.id, sym })
  }


  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={`${className} ${styles.btn}`}
        aria-label={unread ? `Alerts, ${unread} unread` : 'Alerts'}
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Alerts and notifications"
        data-testid="workspace-bell"
        onClick={() => {
          const r = btnRef.current?.getBoundingClientRect()
          if (r) setPos({ top: r.bottom + 6, right: Math.max(8, window.innerWidth - r.right - 4) })
          setOpen((o) => !o)
        }}
      >
        <BellIcon />
        {unread > 0 && <span className={styles.count}>{unread > 9 ? '9+' : unread}</span>}
      </button>
      {open && createPortal(
        <div
          ref={menuRef}
          className={styles.menu}
          style={{ top: pos.top, right: pos.right }}
          role="dialog"
          aria-label="Alerts and notifications"
          data-testid="workspace-bell-menu"
          onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); btnRef.current?.focus() } }}
        >
          <div className={styles.head}>
            <span className={styles.title}>Alerts</span>
            <div className={styles.tabs} role="tablist">
              <button type="button" role="tab" aria-selected={tab === 'inbox'} className={tab === 'inbox' ? styles.tabOn : styles.tab} onClick={() => setTab('inbox')}>
                Inbox{unread > 0 && <span className={styles.tabN}>{unread}</span>}
              </button>
              <button type="button" role="tab" aria-selected={tab === 'active'} className={tab === 'active' ? styles.tabOn : styles.tab} onClick={() => setTab('active')}>
                Active{armed.length > 0 && <span className={styles.tabN}>{armed.length}</span>}
              </button>
            </div>
            <button type="button" className={styles.icon} aria-label="Alert settings" title="Alert settings" onClick={() => { setOpen(false); openAlertSettings('templates') }}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h4M12 17h8" /><circle cx="16" cy="7" r="2" /><circle cx="10" cy="17" r="2" /></svg>
            </button>
          </div>
          <div className={styles.list} role="tabpanel">
            {tab === 'inbox' && (items.length === 0
              ? <div className={styles.empty}>Nothing has gone off yet. Press Test alert below to see what one looks like.</div>
              : items.map((a) => (
                <button key={a.id} type="button" className={styles.row} onClick={() => openRow(a)}>
                  <span className={styles.rowIcon}><BellIcon size={13} /></span>
                  <span className={styles.rowBody}>
                    <span className={a.read ? styles.rowTitle : styles.rowTitleUnread}>{stripMarkdown(a.title)}</span>
                    <span className={styles.rowSub}>{stripMarkdown(a.message)}</span>
                  </span>
                  <span className={styles.rowSide}>
                    <span className={styles.time}>{relativeTime(a.timestamp)}</span>
                    {!a.read && <span className={styles.dot} aria-label="Unread" />}
                  </span>
                </button>
              )))}
            {tab === 'active' && (armed.length === 0
              ? <div className={styles.empty}>No armed alerts. Right-click a chart and pick Add alert.</div>
              : armed.map((a) => (
                <button key={a.id} type="button" className={styles.row} onClick={() => openArmed(a)}>
                  <span className={styles.rowSym}>{String(a.sym || '').toUpperCase()}</span>
                  <span className={styles.rowBody}>
                    <span className={styles.rowTitle}>{isMoveAlert(a) ? moveText(a) : `Crosses ${a.direction === 'below' ? 'below' : 'above'} ${alertPriceText(a.sym, a.target_price, { dollar: false })}`}</span>
                    {optionTags(a) && <span className={styles.rowSub}>{optionTags(a).replace(/^ · /, '')}</span>}
                  </span>
                </button>
              )))}
          </div>
          <div className={styles.foot}>
            <button type="button" className={styles.footBtn} onClick={() => { setOpen(false); openCreateAlert() }} data-testid="bell-create-alert">Create alert</button>
            <button type="button" className={styles.footBtn} onClick={popSampleAlert} data-testid="test-alert">Test alert</button>
            <button type="button" className={styles.footGhost} onClick={() => { setOpen(false); openAlertSettings('sounds') }}>Sounds</button>
            <span className={styles.grow} />
            {tab === 'inbox' && unread > 0 && <button type="button" className={styles.footGhost} onClick={markAll}>Mark all read</button>}
          </div>
        </div>,
        document.body,
      )}
    </>
  )
}
