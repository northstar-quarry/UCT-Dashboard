import { useEffect, useSyncExternalStore } from 'react'

// True once this session has seen a key only a hardware keyboard sends: lib/hardwareKeyboard.js sets
// <html data-hw-keyboard>, and this hook reads that attribute, so it never imports the detector statically (a shared
// chunk's name would land in the entry chunk's preload lists; first-open bytes are a budget). Mounting it starts the
// (idempotent) detector with a dynamic import.
const ATTR = 'data-hw-keyboard'
const read = () => typeof document !== 'undefined' && document.documentElement.hasAttribute(ATTR)
function subscribe(cb) {
  if (typeof MutationObserver === 'undefined') return () => {}
  const mo = new MutationObserver(cb)
  mo.observe(document.documentElement, { attributes: true, attributeFilter: [ATTR] })
  return () => mo.disconnect()
}

export default function useHardwareKeyboard() {
  useEffect(() => { import('../lib/hardwareKeyboard').then((m) => m.installHardwareKeyboardDetect()).catch(() => {}) }, [])
  return useSyncExternalStore(subscribe, read, () => false)
}
