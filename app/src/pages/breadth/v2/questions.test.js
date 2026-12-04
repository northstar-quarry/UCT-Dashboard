// Question views and the "now" headline (owner 2026-12-02).
import { describe, it, expect } from 'vitest'
import { QUESTIONS, questionFor, nowReading } from './questions'
import { LABEL_MAP } from '../chartMetrics'
import { SIGNAL_BY_KEY } from './signalMarkers'
import { STUDIES } from '../studies/studies'

describe('QUESTIONS', () => {
  it('every view names real series (at most 2: a long range must stay readable), real signals or a real study', () => {
    for (const q of QUESTIONS) {
      expect(q.question.endsWith('?'), q.id).toBe(true)
      if (q.study) {
        expect(STUDIES.some(s => s.id === q.study), q.id).toBe(true)
        continue
      }
      expect(q.metrics.length, q.id).toBeGreaterThan(0)
      expect(q.metrics.length, q.id).toBeLessThanOrEqual(2)
      for (const k of q.metrics) expect(k in LABEL_MAP, `${q.id}: ${k}`).toBe(true)
      for (const s of q.signals) expect(s in SIGNAL_BY_KEY, `${q.id}: ${s}`).toBe(true)
    }
  })

  it('a selection reads as its question in any order; a hand-picked mix reads as none', () => {
    expect(questionFor(['pct_above_50sma', 'breadth_score'])?.id).toBe('healthy')
    expect(questionFor(['breadth_score'])).toBeNull()
    expect(questionFor([], 'divergence')?.id).toBe('agree')
    // the same series without the view's extremes shading is the preset, not the question
    expect(questionFor(['pct_above_200sma', 'pct_above_50sma'], null, { extremes: true })?.id).toBe('participation')
    expect(questionFor(['pct_above_200sma', 'pct_above_50sma'])).toBeNull()
  })
})

describe('nowReading', () => {
  const series = Array.from({ length: 100 }, (_, i) => i)   // 0..99, newest = 99
  it('ranks the newest reading against every reading loaded', () => {
    expect(nowReading(series)).toMatchObject({ value: 99, pct: 99, n: 100, side: 'high' })
    expect(nowReading(series).text).toBe('higher than 99% of the 100 sessions loaded')
    expect(nowReading(series, { since: 'Jan 2008' }).text).toBe('higher than 99% of sessions since Jan 2008')
    const low = [...series].reverse()   // newest = 0
    expect(nowReading(low)).toMatchObject({ value: 0, pct: 0, side: 'low' })
    expect(nowReading(low).text).toBe('lower than 100% of the 100 sessions loaded')
    expect(nowReading([...series.slice(0, 99), 50]).side).toBe('mid')
  })
  it('skips trailing gaps to the last real reading; too few readings say nothing', () => {
    expect(nowReading([...series, null, null]).value).toBe(99)
    expect(nowReading([1, 2, 3])).toBeNull()
    expect(nowReading(null)).toBeNull()
  })
})
