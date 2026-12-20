// The Settings overview home (owner's pick B, 2026-12-06). One screen that says how everything is set, grouped the
// way the sidebar thinks (You / Tools / Connected), with the few things worth fixing on top. A tile opens its page.
// Colours come from the app theme tokens, so a light theme gets a light home.
import { useState } from 'react'
import { Link, useInRouterContext } from 'react-router-dom'
import UIcon from '../../components/ui/UIcon'
import { useAvatarUrl, initialsOf } from './useAvatar'
import styles from './SettingsHome.module.css'

const GROUPS = [
  { id: 'you', label: 'You' },
  { id: 'tools', label: 'Tools' },
  { id: 'connected', label: 'Connected' },
]

export default function SettingsHome({ sections, status, needs, user, planLine, onGo, onPermission, changed = [], onReset = null }) {
  const name = user?.display_name || user?.full_name || 'Your account'
  const [avatarUrl] = useAvatarUrl(user?.id)
  const [asking, setAsking] = useState(false)
  const inRouter = useInRouterContext()
  // "Allow" asks the browser right here (the one click it promises) instead of sending the member to another page.
  const act = async (n) => {
    if (n.ask === 'notifications' && typeof window !== 'undefined' && 'Notification' in window) {
      setAsking(true)
      try { onPermission?.(await window.Notification.requestPermission()) } catch { onGo(n.section, n.card) }
      finally { setAsking(false) }
      return
    }
    onGo(n.section, n.card)
  }
  return (
    <div className={styles.home}>
      <div className={styles.hero}>
        <div className={`${styles.card} ${styles.me}`}>
          {avatarUrl
            ? <img className={styles.ava} src={avatarUrl} alt="" />
            : <span className={styles.ava} aria-hidden="true">{initialsOf(name)}</span>}
          <div className={styles.meText}>
            <div className={styles.name}>{name}</div>
            {user?.email && user.email !== name && <div className={`${styles.dim} ${styles.email}`} title={user.email}>{user.email}</div>}
            <div className={styles.plan}>{planLine}</div>
          </div>
          <button type="button" className={styles.btn} onClick={() => onGo('account', 'profile')}>Edit profile</button>
        </div>
        <div className={`${styles.card} ${styles.needs}`} role="region" aria-label="Needs you">
          <div className={styles.needsHead}>
            <span className={`${styles.dot} ${needs.length ? styles.warn : styles.ok}`} aria-hidden="true" />
            <span>{needs.length ? 'Needs you' : 'All set'}</span>
            {needs.length > 0 && <span className={styles.count}>{needs.length}</span>}
          </div>
          {needs.length === 0 && <div className={styles.dim}>Nothing needs your attention. Sign-in, alerts and email are in order.</div>}
          {needs.map((n) => (
            <div key={n.id} className={styles.need}>
              <div className={styles.needText}>
                <div>{n.title}</div>
                <div className={styles.dim}>{n.detail}</div>
              </div>
              <button type="button" className={`${styles.btn} ${styles.pri}`} disabled={asking && !!n.ask} onClick={() => act(n)}>{n.action}</button>
            </div>
          ))}
        </div>
      </div>

      {GROUPS.map((g) => {
        const list = sections.filter((s) => s.group === g.id)
        if (!list.length) return null
        return (
          <section key={g.id} className={styles.group} aria-labelledby={`settings-group-${g.id}`}>
            <h2 id={`settings-group-${g.id}`} className={styles.cap}>{g.label}</h2>
            <div className={styles.grid}>
              {list.map((s) => (
                <button key={s.id} type="button" className={styles.tile} onClick={() => onGo(s.id)}>
                  <span className={styles.tileHead}>
                    <span className={styles.ic} aria-hidden="true"><UIcon name={s.icon} size={15} gold={false} /></span>
                    <span className={styles.go} aria-hidden="true"><UIcon name="chevronRight" size={14} gold={false} /></span>
                  </span>
                  <span className={styles.tileTitle}>{s.label}</span>
                  <span className={styles.lines}>
                    {(status[s.id] || []).map((line, i) => <span key={i} className={i ? styles.dim : undefined}>{line}</span>)}
                  </span>
                </button>
              ))}
            </div>
          </section>
        )
      })}

      {changed.length > 0 && (
        <section className={styles.group} aria-labelledby="settings-group-changed">
          <h2 id="settings-group-changed" className={styles.cap}>Changed from default</h2>
          <div className={`${styles.card} ${styles.changed}`}>
            {changed.map((c) => (
              <div key={c.key} className={styles.need}>
                <div className={styles.needText}>
                  <div>{c.label}</div>
                  <div className={styles.dim}>{c.now}</div>
                </div>
                <button type="button" className={styles.btn} onClick={() => onGo(c.section, c.card)}>Open</button>
                {onReset && c.reset != null && (
                  <button type="button" className={styles.btn} aria-label={`Reset ${c.label}`} onClick={() => onReset(c.key, c.reset)}>Reset</button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* QA pass 1 (2026-12-20): account deletion one tap from the Settings home (App Store 5.1.1(v): easy to find). In
          the phone apps that is More, Settings, Delete account: three taps; it was four, behind Account & security. */}
      <div className={styles.footer}>
        {inRouter
          ? <Link to="/account/delete" className={styles.footLink}>Delete account</Link>
          : <a href="/account/delete" className={styles.footLink}>Delete account</a>}
      </div>
    </div>
  )
}
