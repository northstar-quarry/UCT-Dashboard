// app/src/components/chart/builder/CopyCode.jsx
//
// ⭐⭐ (2026-12-12) Copying a script to TradingView is why a member asks for Pine; the code could only be selected by hand.
import { useEffect, useState } from 'react'

export default function CopyCode({ text, className, testId = 'copy-code' }) {
  const [said, setSaid] = useState(null)
  useEffect(() => { setSaid(null) }, [text])
  if (typeof text !== 'string' || !text.trim()) return null
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setSaid('Copied') } catch { setSaid('Could not copy: select the code and copy it') }
  }
  return <button type="button" className={className} data-testid={testId} onClick={copy} aria-live="polite">{said || 'Copy code'}</button>
}
