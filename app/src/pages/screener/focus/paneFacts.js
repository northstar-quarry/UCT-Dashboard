// What a stock's numbers say, in one line: the chart pane's, and the card's that has no chart (board/DetailsCard.jsx).
// A file of its own, because the pane brings the Charts chart with it.
import { plainFact, volumeFact, rsLineFact, rsRatingFact } from './plainWords'

// Volume prefers the live "by now" reading (rvol_live) over the completed-session ratio.
// Then the row's relative strength, said once each (2a-08b): the ONE RS-line fact (the most
// specific flag that fired, else the line's phase) and the RS rating with its week's move folded
// in. Each is null when the row carries no RS columns, so a row without them reads as before.
export const paneFacts = row => [volumeFact(row), plainFact('adr_pct', row.adr_pct), rsLineFact(row), rsRatingFact(row)].filter(Boolean).join(' · ')
