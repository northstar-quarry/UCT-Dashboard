// App defect D10 (2026-12-19): when the market narrative could not be written (the model's turn came back without a
// usable summary, or the narrative budget was spent), `/api/schwab/market-narrative` answers 200 with the sentence
// "Market summary unavailable." as the narrative (api/schwab_router.py; tests/test_market_narrative_swr.py pins it).
// Rendered as content, that is a failure notice at the top of Options Flow. The page shows a narrative or nothing.
export const NARRATIVE_UNAVAILABLE = 'Market summary unavailable.'

export function narrativeText(body) {
  const t = body && typeof body.narrative === 'string' ? body.narrative.trim() : ''
  return t && t !== NARRATIVE_UNAVAILABLE ? t : null
}
