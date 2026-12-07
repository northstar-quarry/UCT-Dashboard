// KIND LABELS (UCT_AGENT_KIND_LABELS, OFF by default; C:/w/pl-docs/DESIGN-KIND-LABELS-1207.md). With the server's config saying
// `kind_labels: true`, every context object carrying a minted ref gets `targets`: the registered target kinds whose adapters ACCEPT
// it (refTargetsOf, the #4152 lesson — gridCell takes a chart's ref). Off: the context is exactly as before. Fixture board only.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, FOUR } from './testing/panelHarness'
import { buildContext, refTargetsOf, allTargetKindNames, registerTargetKind, allCapabilityNames, getCapability } from './capabilities'
import { loadAgentConfig, serverKindLabels, _resetAgentConfig } from './agentClient'
vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()
afterEach(() => { vi.restoreAllMocks(); cleanup(); document.body.innerHTML = '' })

const CTX = { surface: 'charts', createIndicator: true }
const hasKey = (v, key) => Array.isArray(v) ? v.some(x => hasKey(x, key)) : !!v && typeof v === 'object' && (key in v || Object.values(v).some(x => hasKey(x, key)))
const items = (v, out = []) => { if (Array.isArray(v)) v.forEach(x => items(x, out)); else if (v && typeof v === 'object') { if (typeof v.ref === 'string') out.push(v); Object.values(v).forEach(x => items(x, out)) } return out }
const hostOf = () => setupPanel().mount(...FOUR()).h

describe('buildContext', () => {
  it('OFF (absent or false): no `targets` anywhere, and the same context either way', () => {
    const h = hostOf()
    const a = buildContext(h, CTX), b = buildContext(h, { ...CTX, kindLabels: false })
    expect(hasKey(a.context, 'targets')).toBe(false)
    expect(JSON.stringify(b.context)).toBe(JSON.stringify(a.context))
    expect(buildContext(h, { ...CTX, kindLabels: 'yes' }).context).toEqual(a.context)          // only `true` turns it on
  })
  it('ON: every object with a minted ref carries exactly the accepting adapters; nothing else changes', () => {
    const h = hostOf()
    const off = buildContext(h, CTX)
    const on = buildContext(h, { ...CTX, kindLabels: true })
    const want = refTargetsOf(on.refMap, allTargetKindNames(), h)
    const labelled = items(on.context).filter(x => x.ref in on.refMap)
    expect(labelled.length).toBeGreaterThan(8)
    for (const x of labelled) expect(x.targets, x.ref).toEqual(want[x.ref])
    for (const c of on.context.charts) expect(c.targets).toContain('chart')
    for (const e of on.context.indicatorEdits) expect(e.targets).toEqual(['indicatorEdits'])
    // remove the labels and it is the OFF context, byte for byte
    const strip = (v) => Array.isArray(v) ? v.map(strip) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'targets').map(([k, x]) => [k, strip(x)])) : v
    expect(JSON.stringify(strip(on.context))).toBe(JSON.stringify(off.context))
  })
  it('ON, an adapter whose list cannot be read: no labels at all (today\'s context)', () => {
    const off = registerTargetKind({ name: 'zzUnreadable', list: () => { throw new Error('x') }, read: () => null, stateOf: () => ({}), patch: () => null,
      commit: async () => {}, landed: () => true, undoPatch: () => null, fingerprint: () => '' })
    try {
      const h = hostOf()
      expect(hasKey(buildContext(h, { ...CTX, kindLabels: true }).context, 'targets')).toBe(false)
    } finally { off() }
  })
})

describe('agentClient: kind_labels from /api/agent/config', () => {
  it.each([[{ kind_labels: true }, true], [{}, false], [{ kind_labels: 'true' }, false]])('%j → %s', async (cfg, want) => {
    _resetAgentConfig()
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(cfg), { status: 200, headers: { 'content-type': 'application/json' } }))
    await loadAgentConfig()
    expect(serverKindLabels()).toBe(want)
    _resetAgentConfig()
  })
})

describe('the turn request carries the labels only when the config says so', () => {
  it.each([[true], [false]])('kind_labels %s', async (on) => {
    const p = setupPanel()
    const base = globalThis.fetch
    globalThis.fetch = (u, o) => (String(u).endsWith('/api/agent/config')
      ? Promise.resolve(new Response(JSON.stringify(on ? { kind_labels: true } : {}), { status: 200, headers: { 'content-type': 'application/json' } }))
      : base(u, o))
    _resetAgentConfig()
    await loadAgentConfig()
    const m = p.mount(...FOUR())
    await m.say('add rsi to the spy chart and make the qqq chart look like the nvda one, then tell me what changed')
    expect(hasKey(p.lastTurnBody().context, 'targets')).toBe(on)
    _resetAgentConfig()
  }, 60000)
})

// HINT TARGET WORDS — a RATCHET (generated from the registry; no list): a hint whose "target = …" clause names a context word
// (a provider's section or a minted kind) other than its action's own target kind. Today's count may only go DOWN; the catalog
// line's own label (server, under the flag) names the exact kind either way.
export const HINT_TARGET_WORD_MISMATCHES = 55            // 12-07, at this PR's base (builtins)
it('hints: no NEW target clause names a context word other than its action\'s target kind', () => {
  const kinds = new Set(allTargetKindNames())
  const words = new Set([...kinds, ...Object.keys(buildContext(hostOf(), CTX).context)])
  const bad = []
  for (const n of allCapabilityNames()) {
    const c = getCapability(n)
    if (!c?.target) continue
    for (const m of String(c.hints || '').matchAll(/target = [^.;]*/g)) {
      const named = [...words].filter(w => new RegExp(`\\b${w}\\b`).test(m[0]))
      if (named.length && !named.includes(c.target)) bad.push(`${n} [${c.target}] ${named.join('/')}`)
    }
  }
  if (bad.length !== HINT_TARGET_WORD_MISMATCHES) console.log('HINT-WORDS>>', bad.length, JSON.stringify(bad))
  expect(bad.length).toBeLessThanOrEqual(HINT_TARGET_WORD_MISMATCHES)
})
