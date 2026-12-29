// Compass's review of one closed trade: what it said, or the question. On a share trade's own page and in the window of an option
// trade. ⛔ Give it a `key` of the trade: a review still being written when the member moves on belongs to the trade it was asked for.
import { useId } from 'react'
import UIcon from '../../../components/ui/UIcon'
import useTradeReview from '../hooks/useTradeReview'
import TradeReviewCard from './TradeReviewCard'
import p from './pageParts.module.css'

/** `heading`: 'h2' on a page, 'h3' in a window. `askingClass`: added while nothing was asked yet, when the section is one quiet line. */
export default function TradeReview({ trade, accountId, heading = 'h2', className, askingClass }) {
  const Heading = heading
  const titleId = useId()
  // The account the trade is in: with All accounts chosen there is no single one, and the button did nothing (2026-12-28).
  const { review, reading, fresh, isLoading, generate, regenerate, feedback, forget, error } = useTradeReview(trade.accountId || accountId, trade.id)
  const asking = !review && !isLoading
  return (
    <section className={`${className} ${asking ? askingClass : ''}`} aria-labelledby={titleId}>
      <Heading id={titleId} className={p.title}>Compass review</Heading>
      {asking ? (
        <>
          <p className={p.quiet}>What went right, what went wrong and what to try next.</p>
          <button type="button" className={p.btn} onClick={() => generate()} disabled={!trade.id || reading}>
            <UIcon name="compass" size={13} gold={false} />Review this trade
          </button>
        </>
      ) : (
        <TradeReviewCard
          review={review} fresh={fresh} isLoading={isLoading} onFeedback={(v) => review && feedback(review.id, v)}
          onRegenerate={() => review && regenerate(review.id)} onForget={() => review && forget(review.id)}
        />
      )}
      {error && <p className={p.wrong} role="alert">{error}</p>}
    </section>
  )
}
