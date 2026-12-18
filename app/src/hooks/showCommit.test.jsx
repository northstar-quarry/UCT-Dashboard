// THE HANDOFF'S SHOW, RENDERED IN THE TASK THAT DECIDED IT (hooks/showCommit, 2026-12-18). Real React scheduling: no act().
//   SC1 a show from a timer (a device reply's continuation) is rendered before the task ends: a microtask queued after it
//       already sees the new DOM. CONTROL: a plain setState there is not rendered yet (React's own task, later)
//   SC2 never inside React: a show asked from a layout effect runs after the commit, never in it (no flushSync warning)
//   SC3 every show of one task is ONE render (a group's charts commit together)
//   SC4 inside a discrete input event (a click; SC4b a key) the update is set at once, as before (React renders it at the
//       event's end)
//   SC5 inside the handoff's own run (inRun) the update is set at once, as before; after it, the microtask again
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest'
import { useLayoutEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { commitShown, inRun } from './showCommit'

let prevAct
beforeAll(() => { prevAct = globalThis.IS_REACT_ACT_ENVIRONMENT; globalThis.IS_REACT_ACT_ENVIRONMENT = false })
afterAll(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = prevAct })

const roots = []
afterEach(() => { for (const r of roots.splice(0)) flushSync(() => r.unmount()) })
function mount(el) {
  const box = document.createElement('div')
  document.body.appendChild(box)
  const root = createRoot(box)
  roots.push(root)
  flushSync(() => root.render(el))
  return box
}
const tick = () => new Promise((r) => setTimeout(r, 0))
const microtasks = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }

describe('commitShown', () => {
  it('SC1 a show from a timer is rendered before its task ends', async () => {
    const run = async (viaShow) => {
      let set
      function C() { const [s, setS] = useState('A'); set = setS; return <span>{s}</span> }
      const box = mount(<C />)
      let seen = null
      await new Promise((resolve) => setTimeout(() => {
        if (viaShow) commitShown(() => set('B')); else set('B')
        queueMicrotask(() => { seen = box.textContent; resolve() })
      }, 0))
      await tick(); await tick()
      return { seen, after: box.textContent }
    }
    const shown = await run(true)
    expect(shown.seen, 'rendered in the task that decided it').toBe('B')
    const plain = await run(false)
    expect(plain.seen, 'CONTROL: a plain setState there waits for React\'s own task').toBe('A')
    expect(plain.after, 'CONTROL: ...and is rendered then').toBe('B')
  })

  it('SC2 never inside React: a show asked from a layout effect runs after the commit', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      let inLayout = false
      const calls = []
      function C() {
        const [s, setS] = useState('A')
        useLayoutEffect(() => {
          if (s !== 'A') return
          inLayout = true
          commitShown(() => { calls.push(inLayout); setS('B') })
          inLayout = false
        }, [s])
        return <span>{s}</span>
      }
      const box = mount(<C />)
      expect(calls, 'not run in the layout effect').toEqual([])
      await microtasks()
      expect(calls).toEqual([false])
      expect(box.textContent).toBe('B')
      expect(err.mock.calls.filter((c) => /flushSync/i.test(String(c[0])))).toEqual([])
    } finally { err.mockRestore() }
  })

  it('SC3 every show of one task is one render', async () => {
    let renders = 0
    let setA, setB
    function C() { const [a, sa] = useState(0); const [b, sb] = useState(0); setA = sa; setB = sb; renders++; return <span>{a}{b}</span> }
    const box = mount(<C />)
    const before = renders
    await new Promise((resolve) => setTimeout(() => { commitShown(() => setA(1)); commitShown(() => setB(1)); resolve() }, 0))
    await microtasks()
    expect(box.textContent).toBe('11')
    expect(renders - before).toBe(1)
  })

  it('SC4 inside a discrete input event (a click) the update is set at once', () => {
    const calls = []
    const on = () => commitShown(() => calls.push('set'))
    window.addEventListener('click', on)
    try {
      window.dispatchEvent(new MouseEvent('click'))
      expect(calls, 'NON-VACUITY: jsdom names the event being dispatched').toEqual(['set'])
    } finally { window.removeEventListener('click', on) }
  })

  it('SC4b inside a keyboard event (told by its class) the update is set at once', () => {
    const calls = []
    const on = () => commitShown(() => calls.push('set'))
    window.addEventListener('keydown', on)
    try {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }))
      expect(calls).toEqual(['set'])
    } finally { window.removeEventListener('keydown', on) }
  })

  it("SC5 inside the handoff's run the update is set at once; after it, in the microtask again", async () => {
    const calls = []
    inRun(() => { commitShown(() => calls.push('in')) })
    expect(calls).toEqual(['in'])
    commitShown(() => calls.push('after'))
    expect(calls, 'outside the run: not at once').toEqual(['in'])
    await microtasks()
    expect(calls).toEqual(['in', 'after'])
  })
})
