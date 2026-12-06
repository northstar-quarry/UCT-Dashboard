// The Settings overview home (owner's pick B, 2026-12-06). One screen that says how everything is set, grouped the
// way the sidebar thinks (You / Tools / Connected), with the few things worth fixing on top. A tile opens its page.
// Colours come from the app theme tokens, so a light theme gets a light home.
import UIcon from '../../components/ui/UIcon'
import styles from './SettingsHome.module.css'

const GROUPS = [
  { id: 'you', label: 'You' },
  { id: 'tools', label: 'Tools' },
  { id: 'connected', label: 'Connected' },
]

function initials(name) {
  return String(name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() || '').join('') || '?'
}

export default function SettingsHome({ sections, status, needs, user, planLine, onGo, changed = [], onReset = null }) {
  const name = user?.display_name || user?.full_name || 'Your account'
  return (
    <div className={styles.home}>
      <div className={styles.hero}>
        <div className={`${styles.card} ${styles.me}`}>
          {user?.avatar_url
            ? <img className={styles.ava} src={user.avatar_url} alt="" />
            : <span className={styles.ava} aria-hidden="true">{initials(name)}</span>}
          <div className={styles.meText}>
            <div className={styles.name}>{name}</div>
            <div className={styles.dim}>{planLine}</div>
          </div>
          <button type="button" className={styles.btn} onClick={() => onGo('account', 'profile')}>Edit profile</button>
        </div>
        <div className={`${styles.card} ${styles.needs}`} role="region" aria-label="Needs you">
          <div className={styles.needsHead}>
            <span className={`${styles.dot} ${needs.length ? styles.warn : styles.ok}`} aria-hidden="true" />
            <span>{needs.length ? 'Needs you' : 'All set'}</span>
            {needs.length > 0 && <span className={styles.count}>{needs.length}</span>}
          </div>
          {needs.length === 0 && <div className={styles.dim}>Nothing needs your attention.</div>}
          {needs.map((n) => (
            <div key={n.id} className={styles.need}>
              <div className={styles.needText}>
                <div>{n.title}</div>
                <div className={styles.dim}>{n.detail}</div>
              </div>
              <button type="button" className={`${styles.btn} ${styles.pri}`} onClick={() => onGo(n.section, n.card)}>{n.action}</button>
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
                    <span className={styles.ic} aria-hidden="true"><UIcon name={s.icon} size={13} /></span>
                    <span className={styles.tileTitle}>{s.label}</span>
                  </span>
                  <span className={styles.lines}>
                    {(status[s.id] || []).map((line, i) => <span key={i} className={i ? styles.dim : undefined}>{line}</span>)}
                  </span>
                  <span className={styles.go} aria-hidden="true">{s.desc ? `${s.desc} →` : '→'}</span>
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
    </div>
  )
}
