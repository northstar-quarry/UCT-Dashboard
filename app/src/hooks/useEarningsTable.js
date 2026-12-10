import { useMemo } from 'react'
import useEarningsIntel from './useEarningsIntel'
import { earningsTable } from '../lib/earningsTable'

/** The company's earnings record in the shape the Fundamentals tables draw (lib/earningsTable). */
export default function useEarningsTable(ticker) {
  const { data: intel, ...rest } = useEarningsIntel(ticker)
  const data = useMemo(() => earningsTable(intel), [intel])
  return { ...rest, data }
}
