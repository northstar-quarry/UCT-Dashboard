// AGENT BENCH: generates the published action-name list and fixture description (tools/agent_bench.py docs renders
// them into C:/w/AGENT-BENCH-ACTIONS.md and C:/w/AGENT-BENCH-FIXTURES.md, sha256-pinned). Runs ONLY with BENCH_GEN_OUT
// set; otherwise skips. Read from the REAL registry (registerCatalog: production's kinds, then every kind) and the REAL
// capability-regression mounts, never from a hand list. No model, no network.
import { it, vi } from 'vitest'
import fs from 'node:fs'
import { cleanup } from '@testing-library/react'
import { registerCatalog, PROD_KINDS, ALL_KINDS } from '../capabilityRegression/testing/registry'
import { mountCase } from '../capabilityRegression/testing/harness'
import { getCapability } from '../../capabilities'
import { _resetScreenerCache } from '../../capabilities/screener'
import { workspaceOf } from './workspace'

vi.mock('../../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))

const OUT = globalThis.process?.env?.BENCH_GEN_OUT || ''
export const BENCH_BOARDS = ['EMPTY', 'ONE', 'ONE_SPY', 'HALF', 'TWO', 'FOUR', 'FOUR_DEFAULT', 'GRID', 'WATCH', 'WLW', 'SCAN', 'SCAN_LISTS',
  'LAYOUTS', 'LAYOUT_BAR', 'DRAW', 'IALERTS', 'TIMED', 'TIMED_TWO', 'AUTHOR', 'AUTHOR_TWO', 'AUTHOR_FOUR', 'PREFS', 'TEMPLATES', 'GRADIENT', 'NEWS_LIB']

it.skipIf(!OUT)('generates the bench action list and fixtures', async () => {
  const prod = await registerCatalog(PROD_KINDS)
  const first = (s) => String(s || '').split('\n')[0].slice(0, 160)
  const describe = (n) => { const c = getCapability(n); return { name: n, target: c?.target ?? null, risk: c?.risk ?? null, about: first(c?.description) } }
  const production = prod.all.map(describe)
  const all = await registerCatalog(ALL_KINDS)
  const dark = all.all.filter(n => !prod.all.includes(n))
  const boards = {}
  for (const b of BENCH_BOARDS) {
    _resetScreenerCache()
    const m = mountCase(b, {})
    boards[b] = workspaceOf(m)
    cleanup()
  }
  fs.writeFileSync(OUT, JSON.stringify({ production_kinds: PROD_KINDS, production, dark_not_offered: dark, boards }, null, 1))
}, 300000)
