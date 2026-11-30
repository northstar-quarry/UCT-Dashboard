// The React profile capture's fiber walk (lib/reactProfHook.js), on REAL fibers: React's development build carries
// the same profiler timings (actualStartTime, selfBaseDuration) as the profiling build the rig serves. The rail: a
// commit names exactly the components that ran, a memo() that bailed out is absent, and each row says why it ran.
import { describe, it, expect } from 'vitest'
import { memo, useState, act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderedComponents, fiberName } from './reactProfHook'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

function Leaf({ n }) { return <i>{n}</i> }
const MemoLeaf = memo(function LeafM({ n }) { return <b>{n}</b> })
function Inner() { return <span>still</span> }
// its child Inner is never cloned by a later commit: a stale fiber that still carries its mount's PerformedWork flag
function Untouched() { return <Inner /> }
const MemoUntouched = memo(Untouched)
let bump
function Parent() {
  const [k, setK] = useState(0)
  bump = () => setK((x) => x + 1)
  return <div><Leaf n={1} /><MemoLeaf n={1} /><Leaf n={k} /></div>
}
function App() { return <section><Parent /><MemoUntouched /></section> }

function hostRoot(container) {
  const key = Object.keys(container).find((k) => k.startsWith('__reactContainer$'))
  return container[key].stateNode.current
}

describe('reactProfHook renderedComponents', () => {
  it('names the components a state update re-rendered, why, and skips the memo bail-outs and untouched subtrees', () => {
    const el = document.createElement('div')
    const root = createRoot(el)
    act(() => root.render(<App />))
    const first = renderedComponents(hostRoot(el)).map(([n, , why]) => `${n} ${why}`)
    expect(first).toEqual(expect.arrayContaining(['App mount', 'Parent mount', 'LeafM mount', 'Untouched mount', 'Inner mount']))
    act(() => bump())
    const rows = renderedComponents(hostRoot(el)).map(([n, ms, why]) => { expect(ms).toBeGreaterThanOrEqual(0); return `${n} ${why}` }).sort()
    // Parent's own state hook moved; the first Leaf got equal props (a memo candidate), the third a new `n`
    expect(rows).toEqual(['Leaf props:n', 'Leaf props=', 'Parent hook:0=1'])
    act(() => root.unmount())
  })
  it('names memo, forwardRef and plain components', () => {
    expect(fiberName({ type: function Foo() {} })).toBe('Foo')
    expect(fiberName({ type: { type: function Bar() {} } })).toBe('Bar')
    expect(fiberName({ type: { render: function Baz() {} } })).toBe('Baz')
    expect(fiberName({ type: { displayName: 'Ctx' } })).toBe('Ctx')
  })
})
