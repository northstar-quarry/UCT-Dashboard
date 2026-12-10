// batch 8n (AUDIT-2 re-pin): what the PANEL receives from the bench's /api/agent/config stand-in (benchConfig), behaviourally.
// Each allowlisted flag's browser-side key reaches the panel exactly as the bench server serves it, in the arms it applies to,
// and is ABSENT while the flag is unset.
import { it, expect } from 'vitest'
import { configForwardWanted, forwardedConfig, benchConfig } from './workspace'

const HARNESS = { stream: false, planner: 'v1', routing_v2: true }
const SERVED_ROLES = { planner: 'v1', routing_v2: true, target_roles: true }

it.each(['v1', 'v2'])('TARGET_ROLES=1: the panel receives target_roles=true in the %s arm', (arm) => {
  const env = { BENCH_PLANNER: arm, UCT_AGENT_TARGET_ROLES_ENABLED: '1', BENCH_FLAGS_SET: '1' }
  expect(configForwardWanted(env)).toBe(true)
  const got = benchConfig(env, HARNESS, SERVED_ROLES)
  expect(got.target_roles).toBe(true)
  expect(got.planner).toBe(arm === 'v2' ? 'v2' : 'v1')
})

it.each(['v1', 'v2'])('TARGET_ROLES unset: target_roles is absent in the %s arm (even if a server served it)', (arm) => {
  const env = { BENCH_PLANNER: arm }
  expect('target_roles' in benchConfig(env, HARNESS, SERVED_ROLES)).toBe(false)
  expect('target_roles' in benchConfig(env, HARNESS, { planner: arm })).toBe(false)
})

it('a v1 arm with no flag and no data store gets the harness stand-in unchanged', () => {
  expect(configForwardWanted({ BENCH_PLANNER: 'v1' })).toBe(false)
  expect(forwardedConfig({ BENCH_PLANNER: 'v1' }, { v2_ask: true, routing_59: true, target_roles: true })).toEqual({})
})

// EVAL9 S' (12-10): #4562's yield is read at S'. v2_fastpath reaches the panel when served EXACTLY 'yield' with the run's flags
// set; any other value, or flags not set, leaves it absent (flag off: the config is unchanged)
it('v2_fastpath is forwarded only when served exactly "yield" with the flags set', () => {
  const on = { BENCH_PLANNER: 'v2', BENCH_FLAGS_SET: '1' }
  expect(benchConfig(on, HARNESS, { planner: 'v2', v2_ask: true, v2_fastpath: 'yield' })).toEqual({ ...HARNESS, planner: 'v2', v2_ask: true, v2_fastpath: 'yield' })
  for (const v of ['all', 'YIELD', true, '1']) expect('v2_fastpath' in benchConfig(on, HARNESS, { planner: 'v2', v2_fastpath: v })).toBe(false)
  expect('v2_fastpath' in benchConfig({ BENCH_PLANNER: 'v2', BENCH_FLAGS_SET: '0' }, HARNESS, { planner: 'v2', v2_fastpath: 'yield' })).toBe(false)
  expect('v2_fastpath' in benchConfig({ BENCH_PLANNER: 'v1' }, HARNESS, { planner: 'v1', v2_fastpath: 'yield' })).toBe(false)
})

// batch 8n (12-10, AUDIT-1 / AUDIT-2): v2_ask reaches the panel when served true; FLAG OFF the config is IDENTICAL to before
it('v2_ask is forwarded when served true; flag off, the config the panel gets is unchanged', () => {
  const on = { BENCH_PLANNER: 'v2', BENCH_FLAGS_SET: '1' }
  expect(benchConfig(on, HARNESS, { planner: 'v2', v2_ask: true }).v2_ask).toBe(true)
  const off = { BENCH_PLANNER: 'v2', BENCH_FLAGS_SET: '0' }
  expect(benchConfig(off, HARNESS, { planner: 'v2' })).toEqual({ ...HARNESS, planner: 'v2' })
  expect(benchConfig(on, HARNESS, { planner: 'v2' })).toEqual({ ...HARNESS, planner: 'v2' })
  expect(benchConfig(on, HARNESS, { planner: 'v2', v2_ask: false })).toEqual({ ...HARNESS, planner: 'v2' })
})

it.each(['v2_ask'])('%s is forwarded only when served true', (k) => {
  const env = { BENCH_PLANNER: 'v1', BENCH_FLAGS_SET: '1' }
  expect(forwardedConfig(env, { [k]: true })[k]).toBe(true)
  expect(k in forwardedConfig(env, {})).toBe(false)
  expect(k in forwardedConfig(env, { [k]: false })).toBe(false)
})

// batch 8n freeze trim: the keys of the four removed flags are never forwarded, even when served true
it.each(['routing_59', 'routing_57', 'shortcut_targets', 'proprietary_mention'])('%s (removed at the freeze) is never forwarded', (k) => {
  const env = { BENCH_PLANNER: 'v1', BENCH_FLAGS_SET: '1' }
  expect(k in forwardedConfig(env, { [k]: true })).toBe(false)
})

it('routing_v2 is forwarded only when the run set UCT_AGENT_ROUTING_V2', () => {
  const served = { routing_v2: false }
  expect('routing_v2' in forwardedConfig({ BENCH_FLAGS_SET: '1' }, served)).toBe(false)
  expect(forwardedConfig({ BENCH_FLAGS_SET: '1', UCT_AGENT_ROUTING_V2: '0' }, served).routing_v2).toBe(false)
  expect(forwardedConfig({ BENCH_FLAGS_SET: '1', UCT_AGENT_ROUTING_V2: '1' }, { routing_v2: true }).routing_v2).toBe(true)
})

it('v2_target_check reaches only a v2 arm; the data switches only with the data store', () => {
  expect(forwardedConfig({ BENCH_PLANNER: 'v2' }, { v2_target_check: 'card' }).v2_target_check).toBe('card')
  expect('v2_target_check' in forwardedConfig({ BENCH_PLANNER: 'v1', BENCH_FLAGS_SET: '1' }, { v2_target_check: 'card' })).toBe(false)
  expect(forwardedConfig({ BENCH_DATA: '1' }, { data: true, scan: true, data_kinds: ['k'] })).toEqual({ data: true, scan: true, data_kinds: ['k'] })
})
