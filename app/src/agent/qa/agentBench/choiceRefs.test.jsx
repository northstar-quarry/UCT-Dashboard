// Runner batch 8j (2): the panel half of S5 for the browser rails. choiceRefs() reads the refs a rail clarify's choice
// buttons stand for (refs only: never a label or text); the bench records them on the turn's clarify outcomes and the
// runner counts the distinct ones (tools/agent_bench.py rail_signals).
import { it, expect, vi, afterEach } from 'vitest'
import { cleanup, screen } from '@testing-library/react'
import { registerCatalog, kindsFor } from '../capabilityRegression/testing/registry'
import { pinClock } from '../capabilityRegression/testing/clock'
import { mountCase } from '../capabilityRegression/testing/harness'
import { getTargetKind } from '../../capabilities'
import { choiceRefs } from './workspace'

pinClock()
vi.mock('../../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
await registerCatalog()
afterEach(() => { vi.restoreAllMocks(); cleanup() })

const questions = () => screen.queryAllByTestId('agent-question')

it('a rail clarify on two charts: one ref per offered chart, refs only', async () => {
  const m = mountCase('TWO', { kinds: kindsFor({}) })
  await m.say('weekly')
  await m.p.idle()
  const qs = questions()
  expect(qs.length, 'the bare command on two charts asks which chart').toBeGreaterThan(0)
  const refs = choiceRefs(m, qs)
  const chartRefs = getTargetKind('chart').list(m.h).map(c => c.ref)
  expect(refs).not.toBeNull()
  expect(new Set(refs)).toEqual(new Set(chartRefs))
  expect(refs.every(r => chartRefs.includes(r))).toBe(true)
  for (const r of refs) expect(/AMD|NVDA|Chart|\s/.test(r)).toBe(false)          // a ref, never a label
}, 30000)

it('twin: one chart, no question, nothing recorded', async () => {
  const m = mountCase('ONE', { kinds: kindsFor({}) })
  await m.say('weekly')
  await m.p.idle()
  expect(questions().length).toBe(0)
  expect(choiceRefs(m, questions())).toBeNull()
}, 30000)

it('a choice that maps to no target ref makes the whole record null; cancel and door buttons are not choices', async () => {
  const m = mountCase('TWO', { kinds: kindsFor({}) })
  const chart = getTargetKind('chart').list(m.h)[0]
  const q = (labels, extra = '') => {
    const d = document.createElement('div')
    d.innerHTML = labels.map(l => `<button>${l}</button>`).join('') + extra
    return d
  }
  expect(choiceRefs(m, [q([chart.label], '<button data-cancel="true">Cancel</button><button data-door="x">Open</button>')])).toEqual([chart.ref])
  expect(choiceRefs(m, [q([chart.label, 'Something else'])])).toBeNull()
  expect(choiceRefs(m, [q([], '<button data-cancel="true">Cancel</button>')])).toBeNull()
}, 30000)
