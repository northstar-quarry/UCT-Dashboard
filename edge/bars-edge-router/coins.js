/**
 * coins.js: a coin's chart while web restarts (2026-12-25).
 *
 * WHY, measured on production: a coin (BTCUSD) is answered by web alone, and web is restarted by every release. In one
 * restart coin reads failed for 26 s (502, or no answer at all) while reads of AAPL in the same seconds did not fail
 * once: those go to bars-api. A coin the browser had not opened before said "Failed to load chart".
 *
 * WEB STAYS FIRST: it has the live prices. bars-api is asked only when web FAILS (no connection, a 5xx that is not a
 * deliberate shed), or has not answered within COIN_HEDGE_MS. After such a failure the next reads of this isolate wait
 * only COIN_DOWN_HEDGE_MS for COIN_DOWN_MS, because a restarting web more often hangs than refuses.
 *
 * ⛔ WHO MAY READ IT: bars-api knows no member, so its public routes refuse a coin (501) and its private one answers
 * this Worker alone (the tier secret). This file asks it ONLY for a read whose entitlement the Worker verified itself
 * (`entitled === true`) and only when the secret is configured. Anyone else gets web's answer, whatever it is.
 */
import { BARS_TIER_ORIGIN, tierAuthHeaders, isDeliberateTierShed } from "./tail.js";

export const COIN_HEDGE_MS = 2500;
export const COIN_DOWN_MS = 5000;
export const COIN_DOWN_HEDGE_MS = 150;
export const COIN_WEB_TIMEOUT_MS = 8000;
/** A deep scroll-back is a large answer: web may take longer over it before it is called stuck. */
export const COIN_HISTORY_WEB_TIMEOUT_MS = 25000;
export const COIN_TIER_TIMEOUT_MS = 6000;
export const COIN_STANDIN_EDGE = "coin-standin";
/** Only these travel to bars-api: a private path never carries a query string nobody read. */
const PARAMS = ["tf", "bars", "since", "to"];

let downUntil = 0;
export function resetCoinState() { downUntil = 0; }

/** bars-api's private address for this read, or null when it is not one of the two chart reads. */
export function standinUrl(url) {
  const m = /^\/api\/(bars|bars-history)\/([^\/?#]+)$/.exec(url.pathname);
  if (!m) return null;
  const q = new URLSearchParams();
  for (const k of PARAMS) if (url.searchParams.get(k)) q.set(k, url.searchParams.get(k));
  // the history route's own default (web: 60000), which the shared private route cannot know
  if (m[1] === "bars-history" && !q.has("bars")) q.set("bars", "60000");
  const s = q.toString();
  return BARS_TIER_ORIGIN + "/internal/coin/" + m[1] + "/" + m[2] + (s ? "?" + s : "");
}

/**
 * Web's answer, or bars-api's when web gives none. `askWeb(signal)` resolves to web's Response (or throws).
 * Returns null when neither had an answer to hand over.
 */
export async function coinRead(url, { askWeb, fetchImpl, env, entitled, method = "GET", now = () => Date.now(),
                                      webTimeoutMs = COIN_WEB_TIMEOUT_MS }) {
  const auth = tierAuthHeaders(env);
  const target = entitled === true && method === "GET" && Object.keys(auth).length ? standinUrl(url) : null;
  const webAc = new AbortController();
  const tierAc = new AbortController();
  const timers = [];
  const after = (ms, fn) => { const t = setTimeout(fn, ms); timers.push(t); };
  after(webTimeoutMs, () => webAc.abort());

  let refused = null;                       // web's own failing answer: handed over when nobody has a better one
  const web = (async () => {
    const r = await askWeb(webAc.signal);
    if (r.status >= 500 && !(await isDeliberateTierShed(r))) { refused = r; throw new Error("web " + r.status); }
    return r;
  })();
  if (!target) {
    try { return await web; } catch (_e) { return refused; } finally { timers.forEach(clearTimeout); }
  }

  const tier = async () => {
    after(COIN_TIER_TIMEOUT_MS, () => tierAc.abort());
    const r = await fetchImpl(target, { method: "GET", headers: { ...auth }, redirect: "manual", signal: tierAc.signal });
    // a 503 "warming" is an answer too: the chart asks again in a moment and finds the rows here
    if (r.status !== 200 && !(r.status === 503 && await isDeliberateTierShed(r))) throw new Error("tier " + r.status);
    const out = new Response(r.body, r);
    out.headers.set("X-Bars-Edge", COIN_STANDIN_EDGE);
    out.headers.set("cache-control", "no-store");
    return out;
  };
  let started = null;
  const standin = new Promise((resolve, reject) => {
    const start = () => { started = started || tier(); started.then(resolve, reject); };
    after(now() < downUntil ? COIN_DOWN_HEDGE_MS : COIN_HEDGE_MS, start);
    web.catch(() => { downUntil = now() + COIN_DOWN_MS; start(); });
  });
  standin.catch(() => {});
  try {
    const won = await Promise.any([web.then((r) => ({ r, web: true })), standin.then((r) => ({ r, web: false }))]);
    if (won.web) {
      downUntil = 0;
      tierAc.abort();
    } else {
      downUntil = now() + COIN_DOWN_MS;
      webAc.abort();
      if (refused) refused.body?.cancel().catch(() => {});
    }
    return won.r;
  } catch (_e) {
    return refused;
  } finally {
    timers.forEach(clearTimeout);
  }
}
