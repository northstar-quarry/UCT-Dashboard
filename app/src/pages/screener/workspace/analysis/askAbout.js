// How the widgets that draw a list ask about it (POST /api/screener/analyze): the questions of the same moment go out
// as one request, two widgets with the same question share one answer, and the last answers are kept for the board.
import { createScanBatcher } from '../scanBatch'

// The server's own limit (analysis.MAX_ASKS); tests/test_screener_analysis.py holds the two together.
export const ASKS_MAX = 12

async function askThem(asks) {
  const r = await fetch('/api/screener/analyze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ asks }),
  })
  if (!r.ok) throw Object.assign(new Error(`analyze ${r.status}`), { status: r.status })
  const { answers } = await r.json()
  if (!Array.isArray(answers) || answers.length !== asks.length) throw Object.assign(new Error('answers do not match'), { status: 500 })
  return answers
}

export const createAsker = (over = {}) => createScanBatcher({ one: null, many: askThem, max: ASKS_MAX, ...over })
