// The one formula builder, opened from the Create box with the member's words already in it. What it saves is a scan
// of theirs, and it opens as a new list.
import { useState } from 'react'
import useSWR from 'swr'
import BuilderSheet from '../../../components/chart/builder/BuilderSheet'
import useScreenerMeta from '../hooks/useScreenerMeta'
import { barsFetcher } from '../barsFetcher'
import { SPY_WINDOW } from '../ScreensManager'

const scansOf = meta => ((meta?.filters || []).find(f => f.key === 'scan')?.scans || []).filter(s => s?.def_hash)

export default function FormulaDoor({ words, onClose, onScan }) {
  const { data: bars } = useSWR(SPY_WINDOW, barsFetcher, { revalidateOnFocus: false })
  const { meta, reread } = useScreenerMeta()
  const [had] = useState(() => new Set(scansOf(meta).map(s => s.def_hash)))
  const saved = async () => {
    onClose()
    // Saving wrote it; the filters are read again to learn its scan. None (a formula that is not a yes or no): nothing to open.
    let read = null
    try { read = await reread() } catch { /* nothing is known about it yet, and that is what is said */ }
    const made = scansOf(read).find(s => !had.has(s.def_hash))
    onScan(made ? { hash: made.def_hash, name: made.name || 'My formula' } : null, !read)
  }
  return <BuilderSheet open onClose={onClose} initialDescription={words} bars={bars || null} onSaved={saved} />
}
