import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import AuthShell from '../components/auth/AuthShell'
import styles from './AuthForm.module.css'

export default function Subscribe() {
  const { user, subscription, startCheckout, logout } = useAuth()
  const navigate = useNavigate()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  // Never completed a checkout → backend grants the 7-day card-required trial.
  const trialEligible = !subscription

  async function handleSubscribe() {
    setLoading(true)
    setError('')
    try {
      await startCheckout()
    } catch (err) {
      setError('Failed to start checkout: ' + err.message)
    } finally {
      setLoading(false)
    }
  }

  async function handleLogout() {
    await logout()
    navigate('/', { replace: true })
  }

  return (
    <AuthShell>
        <h1 className={styles.title}>Unlock the Intelligence Layer</h1>
        <p className={styles.subtitle}>
          Hey{user?.display_name ? ` ${user.display_name}` : ''} — every page of UCT Intelligence is part of Pro:
        </p>

        <ul style={{
          listStyle: 'none', margin: '16px 0 0', padding: 0, textAlign: 'left',
          display: 'flex', flexDirection: 'column', gap: 8,
        }}>
          {[
            'Morning Wire — daily pre-market brief & top picks',
            'Screener & Patterns — the setup scanner + pattern engine',
            'UCT 20 leadership, Theme Tracker & UCT Terminal',
            'Research dossiers — fundamentals, analyst & ownership depth',
            'Compass — AI coaching, voice & pre-trade verdicts',
          ].map((b) => (
            <li key={b} style={{ position: 'relative', paddingLeft: 22, fontSize: 13, color: 'var(--sig-text)', lineHeight: 1.4 }}>
              <span style={{ position: 'absolute', left: 0, color: 'var(--sig-bright)', fontWeight: 700 }}>✓</span>
              {b}
            </li>
          ))}
        </ul>

        {error && <div className={styles.error} role="alert">{error}</div>}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 20 }}>
          <button
            className={styles.submitPro}
            onClick={handleSubscribe}
            disabled={loading}
            aria-busy={loading}
            style={{ fontSize: 14 }}
          >
            {loading
              ? 'Redirecting to Stripe...'
              : trialEligible
                ? 'Start your 7-day free trial'
                : 'Subscribe — $200/mo'}
          </button>

          {trialEligible && (
            <p style={{ margin: 0, fontSize: 12, color: 'var(--sig-faint)', lineHeight: 1.5 }}>
              Card required — $0 today. $200/mo after the trial; cancel in one
              click before day 7 and you pay nothing.
            </p>
          )}

          <button
            onClick={() => navigate('/settings?section=billing')}
            style={{
              background: 'rgba(248,247,243,0.06)', color: 'var(--sig-text)', border: 'none',
              padding: '10px 20px', borderRadius: 7, fontSize: 13, fontWeight: 600, cursor: 'pointer',
            }}
          >
            Go to Settings
          </button>

          <button
            onClick={handleLogout}
            style={{
              background: 'none', color: 'var(--sig-faint)', border: 'none',
              padding: '8px', fontSize: 12, cursor: 'pointer',
            }}
          >
            Log out
          </button>
        </div>
    </AuthShell>
  )
}
