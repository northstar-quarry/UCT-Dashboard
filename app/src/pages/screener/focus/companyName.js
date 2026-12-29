// A company's name in two parts: the name, and the ending that only says what kind of company it is (", Inc.", " Corp.", " plc
// American Depositary Shares"). Where a line is short of room the ending is the first to go.
const FORM = String.raw`(?:& )?(?:Inc|Incorporated|Corp|Corporation|Co|Company|Ltd|Limited|plc|p\.l\.c|N\. ?V|S\. ?A|S\. ?A\. ?B\. de C\. ?V|S\.p\.A|A\/S|AB|AG|SE|Oyj|L\. ?P|LP|LLC|L\.L\.C)\b\.?`
const SHARE = String.raw`(?:Class [A-Z] )?(?:Common Stock|Common Shares|Ordinary Shares|American Depositary Shares)`
const ENDING = new RegExp(String.raw`^(.*?[^\s,])(,? ${FORM}(?:,? ${FORM})*(?: ${SHARE})?)$`, 'i')

/** "Okeanis Eco Tankers Corp." → ["Okeanis Eco Tankers", " Corp."]. A name without such an ending is itself and "". */
export function nameParts(company) {
  const name = String(company || '').replace(/\s+/g, ' ').trim()
  const cut = ENDING.exec(name)
  return cut ? [cut[1], cut[2]] : [name, '']
}
