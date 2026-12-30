/** The tax center's file: one row per closed trade in the columns of Form 8949, the totals, and the server's disclaimer. */

function cell(v) {
  const s = v == null ? '' : String(v)
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function buildTaxCsv(report) {
  const head = 'Description,Acquired,Sold,Proceeds,Cost Basis,Gain/Loss,Term,Fees,Wash Sale Disallowed (est)'
  const rows = (report?.lines || []).map((l) => [
    l.description, l.acquired, l.sold, l.proceeds, l.basis, l.gain,
    l.term, l.fees, l.washSale ? l.washSale.disallowedEstimate : '',
  ].map(cell).join(','))
  const totals = report?.totals || {}
  return [
    head, ...rows,
    '', `Short-term total,${totals.shortTermGain ?? ''}`,
    `Long-term total,${totals.longTermGain ?? ''}`,
    `Wash-sale disallowed (estimate),${totals.washDisallowedEstimate ?? ''}`,
    `Fees total,${totals.feesTotal ?? ''}`,
    `,"${report?.disclaimer || ''}"`,
  ].join('\n')
}
