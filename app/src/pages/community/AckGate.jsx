// app/src/pages/community/AckGate.jsx
import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { apiCall } from './hooks/useCommunity'
import styles from './Community.module.css'

// Plain-language community disclaimer. Reviewed in the 2026-07 pre-launch legal
// hardening pass; still pending a final read by counsel before broad rollout.
const DISCLAIMER = `The Floor is a member community. Posts and comments are the
personal opinions of individual members and do not represent UCT Intelligence or
Uncharted Territory. Nothing shared here is investment advice, a recommendation, or a
solicitation to buy or sell any security, and no member is acting as your broker or
adviser. Performance claims are self-reported and unverified. Do your own research,
manage your own risk, and never send money or share account credentials with other
members.`

// Where "Not now" goes when this page was the first one opened (no in-app page to go back to).
export const NOT_NOW_HOME = '/today'

// ⭐ (UX audit 2026-12-27) NOT A TRAP. Community is a TAB, and this card used to cover the whole app with one button,
// "I agree": Escape did nothing and the tab bar under the backdrop took no taps, so a member who only wanted to look
// around could leave only by the OS back gesture. Now "Not now" (and Escape) goes back, and on touch the backdrop
// stops at the tab bar (`bottom: var(--m-tabbar-h)`), so every tab still works. Reading and posting still need the
// agreement (App Store Guideline 1.2): the page stays behind the card until the member agrees.
export default function AckGate({ status, onAcked }) {
  const [busy, setBusy] = useState(false)
  const navigate = useNavigate()
  const location = useLocation()
  const open = !!status && !status.acked
  const notNow = () => {
    // react-router's first entry has the key 'default': this page opened the app (a link, a push), so there is no
    // in-app page to go back to
    if (location.key && location.key !== 'default') navigate(-1)
    else navigate(NOT_NOW_HOME, { replace: true })
  }
  useEffect(() => {
    if (!open) return undefined
    const onKey = (e) => { if (e.key === 'Escape') notNow() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
  if (!open) return null
  const agree = async () => {
    setBusy(true)
    try {
      await apiCall('/api/community/ack')
      onAcked?.()
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className={styles.ackBackdrop} role="dialog" aria-labelledby="floor-ack-title">
      <div className={styles.ackCard}>
        <h3 id="floor-ack-title" className="t-section-title">Welcome to The Floor</h3>
        <p className={styles.ackText}>{DISCLAIMER}</p>
        <p className={styles.ackText}>
          Be constructive. No spam, promotion, paid signals, or soliciting other members,
          and no sharing of other members&apos; information. UCT Intelligence may moderate,
          edit, or remove any content and may suspend accounts that break these rules.
        </p>
        {/* iOS PR-5 (App Store Guideline 1.2). Changing this text means bumping
            community_store.ACK_VERSION, so every member agrees to the new words. */}
        <h4 className={styles.ackStandardsTitle}>Community standards: zero tolerance</h4>
        <p className={styles.ackText}>
          No harassment, hate, threats, sexual content, scams or pump schemes. Content that
          breaks these standards is removed, and members who post it are muted or removed.
          Use Report on any post: a moderator reviews every report within 24 hours. Full
          standards are in the <a href="/terms" target="_blank" rel="noopener noreferrer">Terms</a>.
        </p>
        <div className={styles.ackActions}>
          <button className={styles.composerSubmit} disabled={busy} onClick={agree}>
            I agree — and I understand this is not financial advice
          </button>
          <button type="button" className={styles.ackNotNow} onClick={notNow}>Not now</button>
        </div>
      </div>
    </div>
  )
}
