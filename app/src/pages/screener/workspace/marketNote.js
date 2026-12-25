// The market sentence over a list, on the boards: said in full until the member has read it, then one small button at the list's
// foot that says it again. Kept by the market's STATE (rsMarket.js), not by the day: the same warning is never read twice, a
// different one is said in full, and a market back to normal forgets it, so the next warning is new.
import { useEffect, useState } from 'react'

// On this device (declared in persistenceManifest.json): one word, nothing about the member.
export const MARKET_READ_KEY = 'uct.screener.marketNoteRead'
const readState = () => { try { return localStorage.getItem(MARKET_READ_KEY) || '' } catch { return '' } }
const writeState = state => { try { if (state) localStorage.setItem(MARKET_READ_KEY, state); else localStorage.removeItem(MARKET_READ_KEY) } catch { /* private mode: until this page is left */ } }

/** `line`: rsMarket.js marketLineOf, or null. `market`: what the server said, for the day it says "normal". */
export default function useMarketNote(line, market) {
  const [read, setRead] = useState(readState)
  const [again, setAgain] = useState(false)
  const normal = market?.state === 'normal'
  useEffect(() => { if (normal) writeState('') }, [normal])
  if (!line) return { full: false, small: false }
  const known = read === line.state
  return {
    full: !known || again, small: known && !again,
    done: () => { writeState(line.state); setRead(line.state); setAgain(false) },
    open: () => setAgain(true),
  }
}
