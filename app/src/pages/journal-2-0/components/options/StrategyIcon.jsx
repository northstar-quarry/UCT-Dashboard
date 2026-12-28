// What a strategy makes or loses against the price, as a small drawing; the thin line is break-even. One quiet ink: the shape
// tells them apart, and a colour here would read as a result. The name always stands beside it.
const LINES = {
  long_call: 'M0 24H20L40 4', long_put: 'M0 4L20 24H40', short_call: 'M0 8H20L40 28', short_put: 'M0 28L20 8H40',
  vertical_debit_call: 'M0 22H14L26 8H40', vertical_credit_call: 'M0 10H14L26 24H40',
  vertical_debit_put: 'M0 8H14L26 22H40', vertical_credit_put: 'M0 24H14L26 10H40',
  straddle: 'M0 4L20 24L40 4', strangle: 'M0 4L14 22H26L40 4',
  calendar: 'M2 20Q20 2 38 20', diagonal: 'M2 22Q16 6 32 10L40 6',
  iron_condor: 'M0 24H8L14 10H26L32 24H40', iron_butterfly: 'M0 24H16L20 6L24 24H40',
  call_butterfly: 'M0 22H12L20 6L28 22H40', put_butterfly: 'M0 22H12L20 6L28 22H40',
}

/** `size`: how high. A type it does not know is drawn as a custom one. */
export default function StrategyIcon({ type, size = 24 }) {
  const line = LINES[type]
  const box = { width: Math.round(size * 1.25), height: size, flex: 'none', display: 'block' }
  return (
    <svg viewBox="-1 1 42 30" style={box} fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" data-strategy={type}>
      <path d="M0 16H40" strokeWidth="1" strokeDasharray="2 3" strokeOpacity="0.55" />
      <path d={line || 'M2 20Q10 4 20 12Q30 20 38 8'} strokeWidth="2.4" strokeDasharray={line ? undefined : '3 3'} />
    </svg>
  )
}
