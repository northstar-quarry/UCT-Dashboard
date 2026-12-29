/**
 * What Compass wrote about one closed trade: the text, whether it helped, and in the "…" what else can be done with it
 * (compass/CoachPiece.jsx). The page it stands on names it and says what failed (hooks/useTradeReview.js).
 *
 * Props:
 *   review: null | { id, body, feedback, created_at }
 *   fresh: it was written just now; only then is it read aloud, for a member who asked for that
 *   isLoading: bool — a first review is being written, or this one again
 *   onFeedback?(value: 'helpful'|'unhelpful'), onRegenerate?(), onForget?(): may answer a promise
 */
import { useEffect, useRef, useContext } from 'react'
import { VoiceContext } from '../../../context/VoiceContext'
import Waiting from '../board/Waiting'
import { CardMenuContext } from '../lib/cardMenu'
import { plainWords } from '../lib/coachMarkdown'
import CoachPiece from './compass/CoachPiece'
import p from './analytics/parts.module.css'

const NO_DRAFTS = { items: [], drafting: false, failed: null }

export default function TradeReviewCard({ review, fresh = false, isLoading, onFeedback, onRegenerate, onForget }) {
  // P5-J: when a fresh review lands AND proactive_speak is ON, speak it
  // through Compass. Localstorage-gated per review_id so revisits to
  // an already-heard review don't replay.
  const voice = useContext(VoiceContext)
  const spokenForRef = useRef(null)
  useEffect(() => {
    if (!voice || !fresh) return
    if (!review?.id || !review?.body) return
    if (spokenForRef.current === review.id) return
    const lsKey = `compass.tradereview_spoken.${review.id}`
    try {
      if (typeof localStorage !== 'undefined' && localStorage.getItem(lsKey)) {
        spokenForRef.current = review.id
        return
      }
    } catch { /* ignore */ }
    spokenForRef.current = review.id
    let cancelled = false
    const run = async () => {
      // Snapshot the playback generation BEFORE the async TTS fetch: if the user
      // stops (or another read starts) while this is in flight, playWhenCurrent
      // below no-ops instead of starting audio they already cancelled.
      const _playGen = voice.getPlayGen()
      try {
        const settingsResp = await fetch('/api/voice/settings', {
          credentials: 'include',
        })
        if (!settingsResp.ok) return
        const settings = await settingsResp.json()
        if (!settings.proactive_speak || !settings.enabled) return
        if (voice.status === 'playing' || voice.status === 'loading') return
        if (voice.mode === 'c'
            && voice.status !== 'idle'
            && voice.status !== 'error') return

        const text = `Trade review. ${plainWords(review.body || '').slice(0, 2500)}`
        const ttsResp = await fetch('/api/voice/tts', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text }),
        })
        if (!ttsResp.ok || cancelled) return
        const blob = await ttsResp.blob()
        const url = URL.createObjectURL(blob)
        if (cancelled) { URL.revokeObjectURL(url); return }
        await voice.playWhenCurrent(_playGen, {
          url,
          trackId: `compass-tradereview-${review.id}`,
          trackLabel: 'Compass: trade review',
        })
        try { localStorage.setItem(lsKey, '1') } catch { /* ignore */ }
      } catch { /* swallow */ }
    }
    run()
    return () => { cancelled = true }
  }, [review?.id, review?.body, voice, fresh])

  if (!review) {
    if (!isLoading) return null
    return <div><p className={p.text}>Compass is writing the review…</p><Waiting kind="list" n={3} /></div>
  }
  return (
    // A trade's window can be opened from a board's card: the "…" of that card is not this review's.
    <CardMenuContext.Provider value={null}>
      <CoachPiece
        id={review.id} name="review" writtenAt={review.created_at} text={review.body} about="my review of this trade" drafts={NO_DRAFTS}
        feedback={review.feedback} onFeedback={(v) => onFeedback?.(v)} onRegenerate={() => onRegenerate?.()} onForget={() => onForget?.()}
      />
    </CardMenuContext.Provider>
  )
}
