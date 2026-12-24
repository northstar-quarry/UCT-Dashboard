// The scan builder is the older page, for what only it has. It opens on the screen in use, through the address, and a
// different screen it comes back with opens in the board's first list.
import { Suspense, useRef } from 'react'
import lazy from '../../../utils/lazyWithRetry'
import { SkeletonTable } from '../../../components/Skeleton'
import UIcon from '../../../components/ui/UIcon'
import { backFromBuilder } from './arrival'
import css from './Workspace.module.css'

const ScannerShell = lazy(() => import('../shell/ScannerShell'))

/** `sent`: what handToBuilder put in the address. `onBack(visit | null)`. */
export default function ScanBuilder({ sent, onBack, className = '', barClass = '', buttonClass = '' }) {
  const api = useRef(null)
  const back = () => {
    api.current?.flush() // a change made in the last moment is not in the address yet
    onBack(backFromBuilder(sent))
  }
  return (
    <div className={`${css.page} ${className}`} data-testid="screener-builder">
      <header className={barClass}>
        <button type="button" className={buttonClass} onClick={back}><UIcon name="chevronLeft" size={13} gold={false} />Back to my boards</button>
      </header>
      <div className={css.builder}><Suspense fallback={<SkeletonTable rows={12} cols={6} />}><ScannerShell apiRef={api} /></Suspense></div>
    </div>
  )
}
