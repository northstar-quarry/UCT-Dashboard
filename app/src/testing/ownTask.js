// Test helper (2026-12-31): WHAT THE FRAME OF ONE PRESS SHOWS. `act` runs everything React has left to do, so a picture that comes one task (and
// one screen frame) after its key looks like one that came with it. Here the event is sent as the browser sends it, outside `act`: its own task and
// that task's microtasks have run when `read` is called, no timer, no posted message and no later task of React's.
/**
 * @param {() => void} fire  sends the event (element.dispatchEvent, never fireEvent, which is wrapped in `act`)
 * @param {() => T} read     reads the page as the browser would paint it
 * @returns {Promise<T>}
 * @template T
 */
export async function frameOf(fire, read) {
  const env = globalThis.IS_REACT_ACT_ENVIRONMENT
  globalThis.IS_REACT_ACT_ENVIRONMENT = false
  try {
    fire()
    for (let n = 0; n < 20; n++) await Promise.resolve()
    return read()
  } finally { globalThis.IS_REACT_ACT_ENVIRONMENT = env }
}
