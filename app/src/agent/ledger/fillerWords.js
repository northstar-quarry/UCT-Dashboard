// ── M1 PR3: THE REMAINDER FILLER LIST (S3) ─────────────────────────────────────────────────────────────────────────────
//
// The ONE word list M1 adds (design §1.4, Q3). The remainder line "Not acted on: '…'" names the words of the member's
// message that no step span covers; a run made only of these words is not named (the joiners between two clauses, a
// "please"). It is REPORT-ONLY: nothing imports this file except ledger/accounting.js (accountingFiller.test.js checks
// that by AST), and accounting.js never gates, skips or reorders a check with it.
//
// FROZEN. A change to this list needs a new AUDIT signature line below (the test pins the list's hash).
// AUDIT-SIGNATURE: pending — S3 (M1 design signature 2026-11-28); to be signed at PR3's T2.

export const FILLER_WORDS = Object.freeze([
  // joiners between clauses (compound.js SEP: ",", "and", "then", ";", "and then", ", then")
  'and', 'then', 'also', 'plus', 'next', 'after', 'that', 'afterwards', 'finally', 'lastly', 'too', 'as', 'well',
  // politeness and address
  'please', 'pls', 'plz', 'thanks', 'thank', 'you', 'can', 'could', 'would', 'will', 'hey', 'ok', 'okay', 'now', 'just', 'so',
])
