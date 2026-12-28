// app/src/pages/optionsFlow/parseCsv.js
//
// The options flow file's own CSV reader, moved out of flowCompute.js as it was (2026-12-28, the Charts page's first load): the Charts page's
// Options Flow widget needs this and nothing else of that file, 15 KB of it compressed. flowCompute.js hands it on under the same names.
// ─── CSV Parser (fast-path: split on comma, fallback for quoted fields) ────────
export function parseCSVLine(line) {
  const result = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') { inQuotes = !inQuotes; }
    else if (line[i] === "," && !inQuotes) { result.push(current.trim().replace(/^"|"$/g, "")); current = ""; }
    else { current += line[i]; }
  }
  result.push(current.trim().replace(/^"|"$/g, ""));
  return result;
}

export function parseCSV(text) {
  const lines = text.split("\n");
  // Find first non-empty line for headers
  let headerIdx = 0;
  while (headerIdx < lines.length && !lines[headerIdx].trim()) headerIdx++;
  if (headerIdx >= lines.length - 1) return [];
  const rawHeaders = parseCSVLine(lines[headerIdx].replace(/\r$/, ""));
  const headers = rawHeaders.map(h => h.toLowerCase().replace(/[^a-z0-9]/g, ""));
  const ALIASES = {
    ticker:["symbol","ticker","sym","stock","underlying","name"],
    date:["createddate","date","tradedate","day"],
    time:["createdtime","time","tradetime"],
    expiry:["expirationdate","expiry","expiration","exp","expdate"],
    strike:["strike","strikeprice","k"],
    type:["type","details","tradetype","tradedetails","description","ordertype"],
    cp:["callput","cp","optiontype","callorput","putorcall"],
    spot:["spot","stockprice","underprice","underlyingprice","last","underlast","stocklast"],
    side:["side","aggressorside","aggressor","orderside"],
    volume:["volume","vol","qty","contracts","size","quantity"],
    oi:["oi","openinterest","openint","opint"],
    iv:["impliedvolatility","iv","impliedvol","implvol","ivol"],
    premium:["premium","prem","totalpremium","value","totalvalue","notional"],
    price:["price","contractprice","optionprice","lastprice","midprice","mid"],
    color:["color","signal","oicolor","oisignal","flag"],
    dte:["dte","daystoexpiry","daystoexp","dtex"],
    mktcap:["mktcap","marketcap","mcap"],
    sector:["sector"],
    uoa:["uoa"],
    stocketf:["stocketf","stocketf","assettype","type2"],
    er:["er","earnings","earningsdate"],
  };
  const colIdx = {};
  Object.entries(ALIASES).forEach(([field, aliases]) => {
    for (const alias of aliases) {
      const idx = headers.indexOf(alias);
      if (idx >= 0) { colIdx[field] = idx; break; }
    }
  });
  // Pre-flatten to array for tight inner loop
  const fieldPairs = Object.entries(colIdx); // [[field, idx], ...]
  const numFields = fieldPairs.length;
  const tickerIdx = colIdx.ticker;
  const result = [];
  for (let li = headerIdx + 1; li < lines.length; li++) {
    const raw = lines[li];
    if (!raw || raw.length < 3) continue; // skip empty/whitespace lines
    // Fast path: no quotes → split on comma (covers 95%+ of flow data rows)
    const cols = raw.indexOf('"') === -1 ? raw.replace(/\r$/, "").split(",") : parseCSVLine(raw.replace(/\r$/, ""));
    // Quick reject: no ticker
    const tk = cols[tickerIdx];
    if (!tk || tk.length === 0) continue;
    const row = {};
    for (let f = 0; f < numFields; f++) {
      row[fieldPairs[f][0]] = (cols[fieldPairs[f][1]] || "").trim();
    }
    if (row.ticker.length > 0) result.push(row);
  }
  return result;
}
