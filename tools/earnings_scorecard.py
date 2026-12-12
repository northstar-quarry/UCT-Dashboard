"""The earnings tables' nightly scorecard, scored against production (plan: earnings tables, Stage 3).

    python tools/earnings_scorecard.py                     # all three parts, saved under --out
    python tools/earnings_scorecard.py --skip-speed        # accuracy and coverage only
    python tools/earnings_scorecard.py --speed-n 60 --out C:/uct-runs/earnings-scorecard

Three parts, each read the way a member or an auditor would:

1. Accuracy, the hand-checked set: 60 companies picked for the hard cases (off-cycle years, banks,
   turned profitable, foreign, twice a year). Each one's two latest periods as production shows them,
   against the figures the company filed with the SEC (companyfacts, a different path from the
   nightly frames the record is built against). Sales agree within 1% under any revenue line the
   company files; GAAP diluted EPS agrees to the cent. A period the SEC has no figure for is
   "not filed alone" (a foreign filer, a fourth quarter's EPS), never a failure.
2. Coverage and freshness: the record's own nightly report (`/api/earningspack/coverage`, admin).
3. Speed: a real browser signed in as the bench member switches the chart between cold random
   companies from the pack and times the earnings table's first new row from the key press.

Automatic fix: a company whose figure disagrees with its filing is rebuilt once on production through
the admin rebuild route and judged again; what the rebuild clears is counted fixed, what stays is
listed for a person (`--no-fix` only reports).

Signs in only as the synthetic accounts (`tools/synthetic_session.py`: smoke for the admin report,
bench for the member's view). Saves nothing to either account: the layout the browser opens with is
rewritten in the response, never written back. Output: `<out>/<day>.json`, `<out>/<day>.md` and a
line in `<out>/history.jsonl`. Exit 0 scored, 2 a part could not run.
"""
from __future__ import annotations

import argparse
import json
import os
import random
import sys
import time
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import conftest  # noqa: E402,F401 -- every *_DB_PATH -> a sandbox before any api.* import (reads production over HTTP only)

BASE = "https://uctintelligence.com"
SET = {
    "megacap": "AAPL MSFT NVDA AMZN GOOGL META TSLA AVGO JPM BRK-B".split(),
    "off-cycle year": "ORCL NKE FDX MU COST ADBE DE CSCO WMT HD CRM DELL INTU".split(),
    "financial / REIT": "BAC WFC GS USB PGR O PLD".split(),
    "turned profitable / growth": "PLTR RKLB SOFI HOOD CELH APP DUOL AFRM".split(),
    "foreign": "TSM ASML SAP NVO BABA SHOP TM".split(),
    "twice a year": "RIO UL HLN".split(),
    "industrial / energy": "XOM CVX CAT GE GEV BA LMT".split(),
    "other": "NFLX DIS KO PEP CRWD".split(),
}
REV_TAGS = ("RevenueFromContractWithCustomerExcludingAssessedTax", "Revenues", "SalesRevenueNet",
            "RevenueFromContractWithCustomerIncludingAssessedTax", "RevenuesNetOfInterestExpense",
            "Revenue", "InterestAndDividendIncomeOperating")
EPS_TAGS = ("EarningsPerShareDiluted", "EarningsPerShareBasicAndDiluted", "DilutedEarningsLossPerShare")
POINTS = {"speed": 20, "accuracy": 25, "freshness": 10, "reliability": 15, "depth": 15, "visual": 15}


# ── 1. accuracy ─────────────────────────────────────────────────────────────
def _days(a: str, b: str) -> int:
    return (date.fromisoformat(b[:10]) - date.fromisoformat(a[:10])).days


def filed_values(cf: dict, tags, unit_ok, end: str, months: int) -> list[float]:
    """Every figure the company filed for the period ending `end` spanning `months`, under any of
    `tags`; a three-month sales figure may be its year less nine months (never a per-share one)."""
    lo, hi = (80, 100) if months == 3 else (170, 195)
    out: list[float] = []
    per_share = tags is EPS_TAGS
    for tax in ("us-gaap", "ifrs-full"):
        facts = (cf.get("facts") or {}).get(tax) or {}
        for tag in tags:
            for unit, rows in ((facts.get(tag) or {}).get("units") or {}).items():
                if not unit_ok(unit):
                    continue
                rows = [r for r in rows if r.get("start") and r.get("end")]
                near = [r for r in rows if abs(_days(r["end"], end)) <= 4]
                out += [float(r["val"]) for r in near if lo <= _days(r["start"], r["end"]) <= hi]
                if months == 3 and not per_share:
                    years = [r for r in near if 350 <= _days(r["start"], r["end"]) <= 380]
                    for y in years:
                        nine = [r for r in rows if abs(_days(r["start"], y["start"])) <= 4
                                and 260 <= _days(r["start"], r["end"]) <= 285]
                        out += [float(y["val"]) - float(n["val"]) for n in nine]
    return sorted(set(out))


def judge_period(q: dict, cf: dict, months: int, ccy: str) -> dict:
    """One period: sales and GAAP EPS against what was filed. States: agree, differ, not filed alone."""
    end = str(q.get("period_end"))[:10]
    out = {"label": q.get("label"), "end": end}
    rev = q.get("revenue_actual")
    vals = filed_values(cf, REV_TAGS, lambda u: u == ccy, end, months) if rev else []
    if rev is None:
        out["sales"] = "blank"
    elif not vals:
        out["sales"] = "not filed alone"
    else:
        best = min(vals, key=lambda v: abs(v - rev))
        out["sales"] = ("agree" if best and abs(rev / best - 1) <= 0.01
                        else "flagged" if q.get("sales_filed") is not None else "differ")
        out["sales_shown"], out["sales_filed"] = rev, best
    gaap = q.get("eps_gaap") if q.get("eps_gaap") is not None else (
        q.get("eps_actual") if str(q.get("eps_basis") or "").startswith("gaap") else None)
    evals = filed_values(cf, EPS_TAGS, lambda u: u.startswith(ccy + "/"), end, months) if gaap is not None else []
    if gaap is None:
        out["eps"] = "blank"
    elif not evals:
        out["eps"] = "not filed alone"
    else:
        best = min(evals, key=lambda v: abs(v - gaap))
        out["eps"] = "agree" if abs(best - gaap) <= 0.005 else "differ"
        out["eps_shown"], out["eps_filed"] = gaap, best
    return out


def accuracy(request) -> dict:
    from api.services.fundamentals_pit import sec_client as sc
    tickers = sc.company_tickers()
    rows, tally = [], {"agree": 0, "flagged": 0, "differ": 0, "not filed alone": 0, "blank": 0}
    for group, syms in SET.items():
        for sym in syms:
            d = request.get(f"{BASE}/api/earnings-intel/{sym}", timeout=60000).json()
            months = d.get("period_months") or 3
            ccy = d.get("quarters_currency") or d.get("currency") or "USD"
            cik = tickers.get(sym) or tickers.get(sym.replace("-", "."))
            cf = sc.companyfacts(int(cik)) if cik else {}
            periods = [judge_period(q, cf, months, ccy)
                       for q in [x for x in d.get("quarters") or [] if x.get("reported")][:2]]
            for p in periods:
                for k in ("sales", "eps"):
                    tally[p[k]] += 1
            rows.append({"sym": sym, "group": group, "periods": periods})
    # The plan's bar: every figure agrees with the filing OR is flagged on screen with the filed one.
    checked = tally["agree"] + tally["flagged"] + tally["differ"]
    return {"tally": tally, "agree_pct": round(100 * (tally["agree"] + tally["flagged"]) / checked, 2) if checked else None,
            "differ": [(r["sym"], p["label"], k, p.get(f"{k}_shown"), p.get(f"{k}_filed"))
                       for r in rows for p in r["periods"] for k in ("sales", "eps") if p[k] == "differ"],
            "companies": rows}


def autofix(admin_request, acc: dict, wait_s: float = 2.0) -> dict:
    """The automatic fix: each company with a figure that disagrees with its filing is rebuilt once on
    production (`POST /api/earningspack/rebuild/{t}`, admin) and judged again. A difference the rebuild
    clears was a stale record and is now fixed for every member; one that stays is the record's own
    reading (a sales definition, or a defect for a person to fix) and is listed as still differing."""
    from api.services.fundamentals_pit import sec_client as sc
    tickers = sc.company_tickers()
    fixed, still, failed = [], [], []
    for sym in sorted({d[0] for d in acc.get("differ") or []}):
        r = admin_request.post(f"{BASE}/api/earningspack/rebuild/{sym}", timeout=180000)
        if r.status != 200 or not (r.json() or {}).get("rebuilt"):
            failed.append((sym, r.status))
            continue
        time.sleep(wait_s)
        d = admin_request.get(f"{BASE}/api/earnings-intel/{sym}", timeout=60000).json()
        months = d.get("period_months") or 3
        ccy = d.get("quarters_currency") or d.get("currency") or "USD"
        cik = tickers.get(sym) or tickers.get(sym.replace("-", "."))
        cf = sc.companyfacts(int(cik)) if cik else {}
        now = {(p["label"], k): p[k] for p in (judge_period(q, cf, months, ccy) for q in
               [x for x in d.get("quarters") or [] if x.get("reported")][:2]) for k in ("sales", "eps")}
        for s_, label, k, shown, filed in [x for x in acc["differ"] if x[0] == sym]:
            (fixed if now.get((label, k)) == "agree" else still).append((sym, label, k, shown, filed))
    return {"fixed": fixed, "still_differ": still, "rebuild_failed": failed}


# ── 2. coverage and freshness ───────────────────────────────────────────────
#: Owner, 2026-12-12: "If they are ETFs or SPACs or funds then missing the sales and EPS estimates and
#: everything else is fine." Those, and a listed company's preferreds and notes, are left out of depth.
FUND_FORMS = frozenset({"N-CSR", "N-CSRS", "NPORT-P", "N-PORT-P", "N-2", "N-CEN"})
KINDS_PATH = Path(r"C:\uct-runs\earnings-scorecard\kinds.json")
KIND_DAYS = 7


def kind_of(sym: str, sub: dict) -> str:
    """'spac', 'fund', 'security' (a preferred, note or unit of a company listed under its own symbol)
    or 'company', from the filer's SEC submissions (`sub`). Anything unsure is a company."""
    sic = str(sub.get("sic") or "")
    forms = set((((sub.get("filings") or {}).get("recent") or {}).get("form") or [])[:60])
    if sic == "6770":
        return "spac"
    if sic == "6726" or forms & FUND_FORMS:
        return "fund"
    first = str((sub.get("tickers") or [""])[0] or "").upper().replace(".", "-")
    # A preferred or note extends the company's symbol (HBAN -> HBANZ, XEL -> XELLL); a share class's
    # letter (A, B, C, K: UONE -> UONEK) is common stock, and a company.
    if (first and sym != first and len(sym) >= 5 and sym.startswith(first)
            and sym[len(first):] not in ("A", "B", "C", "K")):
        return "security"
    return "company"


def classify(syms, path: Path = KINDS_PATH, today: date | None = None) -> dict:
    """{symbol: kind} for `syms`, from the SEC (a symbol with no SEC filer is a company). Kept on disk
    for KIND_DAYS: a fund does not stop being one overnight."""
    today = today or date.today()
    try:
        held = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        held = {}
    fresh = lambda v: (today - date.fromisoformat(v["at"])).days < KIND_DAYS  # noqa: E731
    need = [s for s in syms if s not in held or not fresh(held[s])]
    if need:
        from api.services.fundamentals_pit import sec_client
        ciks = sec_client.company_tickers()
        for s in need:
            cik = ciks.get(s) or ciks.get(s.replace("-", "."))
            k = "company"
            if cik:
                try:
                    k = kind_of(s, sec_client.get_json(f"https://data.sec.gov/submissions/CIK{int(cik):010d}.json"))
                except Exception:  # noqa: BLE001 -- unsure is a company: it stays counted
                    k = "company"
            held[s] = {"kind": k, "at": today.isoformat()}
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(held), encoding="utf-8")
        os.replace(tmp, path)
    return {s: held[s]["kind"] for s in syms}


def coverage(request, kinds=classify) -> dict:
    d = request.get(f"{BASE}/api/earningspack/coverage", timeout=60000).json()
    rep = d.get("report") or {}
    out = {k: rep.get(k) for k in ("day", "companies", "complete", "noted", "missing", "shown_pct", "fresh", "reasons")}
    short = [s for s, v in (rep.get("companies_listed") or {}).items() if (v or {}).get("state") != "complete"]
    if short and out.get("companies"):
        not_co = {s: k for s, k in kinds(short).items() if k != "company"}
        tally: dict = {}
        for k in not_co.values():
            tally[k] = tally.get(k, 0) + 1
        out["not_companies"] = tally
        out["companies_counted"] = out["companies"] - len(not_co)
    return out


# ── 3. speed ────────────────────────────────────────────────────────────────
_TIMER = """()=>{ if(window.__sw) return; window.__sw={t0:0,t:0,old:new WeakSet()};
 document.addEventListener('keydown',e=>{ if(e.key!=='Enter') return; const o=new WeakSet();
  document.querySelectorAll('[class*=etRow_]').forEach(n=>o.add(n)); window.__sw={t0:e.timeStamp,t:0,old:o};
  const f=()=>{ const n=document.querySelector('[data-testid=company-panel] [class*=etRow_]');
   if(n&&!window.__sw.old.has(n)){ window.__sw.t=performance.now(); return }
   if(performance.now()-e.timeStamp<8000) requestAnimationFrame(f)}; requestAnimationFrame(f)},true)}"""


def _dock(body):
    """The layout as served, with the chart's company panel open on Earnings (never written back)."""
    def walk(o):
        if isinstance(o, dict):
            if o.get("type") in ("chart", "Chart"):
                o.setdefault("opts", {})["dock"] = {"company": True, "open": True, "tab": "earnings", "rightW": 420}
            for v in o.values():
                walk(v)
        elif isinstance(o, list):
            for v in o:
                walk(v)
    walk(body)
    return body


def _universe() -> list[str]:
    """Cold random companies: the listed-company universe the pack is built over."""
    raw = json.loads((Path(__file__).resolve().parents[1] / "api" / "data" / "cap_universe.json").read_text(encoding="utf-8"))
    rows = raw.get("tickers", raw) if isinstance(raw, dict) else raw
    return [r if isinstance(r, str) else r.get("ticker", "") for r in rows]


def speed(context, n: int, goal_ms: int = 60) -> dict:
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda e: errors.append(str(e)[:120]))
    seen: list[str] = []
    page.on("request", lambda q: seen.append(q.url) if "earningspack/" in q.url or "earnings-intel/" in q.url else None)

    def prefs(route):
        if route.request.method != "GET":
            return route.fulfill(json={"ok": True})          # nothing is written back to the account
        r = route.fetch()
        text = r.text()
        try:
            j = json.loads(text)

            def fix(o):
                for k, v in list(o.items()) if isinstance(o, dict) else []:
                    if k == "charts_workspace_layout":
                        o[k] = json.dumps(_dock(json.loads(v))) if isinstance(v, str) else _dock(v)
                    elif isinstance(v, dict):
                        fix(v)
            fix(j)
            text = json.dumps(j)
        except ValueError:
            pass
        route.fulfill(response=r, body=text)
    page.route("**/api/auth/preferences*", prefs)
    page.route("**/api/preferences*", prefs)
    page.goto(f"{BASE}/charts", wait_until="domcontentloaded")
    page.wait_for_timeout(6000)
    page.keyboard.press("Escape")
    page.wait_for_timeout(30000)                              # the pack arrives and the board settles
    syms = [s for s in _universe() if s.isalpha() and len(s) < 5]
    random.shuffle(syms)
    shards = sum("/earningspack/" in u and "manifest" not in u and "changed" not in u for u in seen)
    page.evaluate(_TIMER)
    out = []
    pane = page.locator("[class*=dockRoot]:has([data-testid=company-panel]) [class*=dockChartPane]").first
    for sym in syms[:n]:
        pane.locator("canvas").first.click(position={"x": 90, "y": 330}, force=True)
        page.keyboard.type(sym, delay=45)
        page.wait_for_timeout(350)
        page.keyboard.press("Enter")
        page.wait_for_timeout(1500)
        t0, t = page.evaluate("[window.__sw.t0, window.__sw.t]")
        out.append((sym, round(t - t0) if t else None))
    page.close()
    # A fund or an index has no table to time: it answers "no earnings" (not_applicable), and the
    # timer, which waits for a row, would count it a miss. Left out of the sample, and listed.
    funds = []
    for sym, ms in list(out):
        if ms is None:
            try:
                d = context.request.get(f"{BASE}/api/earnings-intel/{sym}", timeout=60000).json()
            except Exception:  # noqa: BLE001 -- unreadable: it stays a miss
                continue
            if d.get("not_applicable"):
                funds.append(sym)
    out = [(s, ms) for s, ms in out if s not in funds]
    got = sorted(ms for _, ms in out if ms is not None)
    return {"n": len(out), "missing": [s for s, ms in out if ms is None],
            "p50": got[len(got) // 2] if got else None, "p95": got[max(0, int(len(got) * .95) - 1)] if got else None,
            "max": got[-1] if got else None, "within_goal_pct": round(100 * sum(ms <= goal_ms for ms in got) / len(out), 1) if out else None,
            "over": [(s, ms) for s, ms in out if ms is None or ms > goal_ms], "page_errors": errors[:5],
            "pack_shards_loaded": shards, "not_companies": funds}


# ── the score ───────────────────────────────────────────────────────────────
def score(acc: dict | None, cov: dict | None, spd: dict | None) -> dict:
    """Points per the plan's table, from what was measured; None where a part did not run. Visual is
    the owner's sign-off on real screens, never scored by a tool."""
    s: dict = {}
    if spd and spd.get("within_goal_pct") is not None:
        s["speed"] = round(POINTS["speed"] * spd["within_goal_pct"] / 100 * (0 if spd["page_errors"] else 1), 1)
    if acc and acc.get("agree_pct") is not None:
        s["accuracy"] = round(POINTS["accuracy"] * acc["agree_pct"] / 100, 1)
    fresh = (cov or {}).get("fresh") or {}
    if fresh.get("reports"):
        caught = fresh["reports"] - (fresh.get("not_caught") or 0) - (fresh.get("over_5m") or 0)
        s["freshness"] = round(POINTS["freshness"] * caught / fresh["reports"], 1)
    if cov and cov.get("shown_pct") is not None:
        s["reliability"] = round(POINTS["reliability"] * cov["shown_pct"] / 100, 1)
        if cov.get("companies"):
            s["depth"] = round(POINTS["depth"] * cov["complete"] / (cov.get("companies_counted") or cov["companies"]), 1)
    return s


def markdown(day: str, acc, cov, spd, pts) -> str:
    lines = [f"# Earnings scorecard, {day}", "", "| Area | Points | Score |", "|---|---|---|"]
    for k, full in POINTS.items():
        v = pts.get(k)
        lines.append(f"| {k} | {full} | {'-' if v is None else v} |")
    if acc:
        lines += ["", f"Accuracy: {acc['tally']} ({acc['agree_pct']}% of checked figures agree)."]
        fix = acc.get("autofix")
        if fix:
            lines += [f"- fixed automatically (record rebuilt): {d}" for d in fix["fixed"]]
            lines += [f"- still differs: {d}" for d in fix["still_differ"]]
            lines += [f"- rebuild failed: {d}" for d in fix["rebuild_failed"]]
        else:
            lines += [f"- differs: {d}" for d in acc["differ"]]
    if cov and cov.get("companies") is None:
        lines += ["", "Coverage: no nightly report stored yet (the first comes with the first full night)."]
    elif cov:
        lines += ["", f"Coverage: {cov.get('companies')} companies, {cov.get('shown_pct')}% shown, "
                  f"{cov.get('missing')} missing; freshness {cov.get('fresh')}."]
        if cov.get("not_companies"):
            lines += [f"Depth counts {cov['companies_counted']} companies: left out as not companies "
                      f"(no earnings estimates expected) {cov['not_companies']}."]
    if spd:
        lines += ["", f"Speed: n={spd['n']} p50={spd['p50']} p95={spd['p95']} max={spd['max']} ms, "
                  f"{spd['within_goal_pct']}% within 60 ms; over: {spd['over'][:10]}; page errors: {spd['page_errors']}"]
    return "\n".join(lines) + "\n"


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=os.path.expanduser("~/uct-runs/earnings-scorecard"))
    ap.add_argument("--speed-n", type=int, default=40)
    ap.add_argument("--skip-speed", action="store_true")
    ap.add_argument("--skip-accuracy", action="store_true")
    ap.add_argument("--no-fix", action="store_true", help="report differences without rebuilding them")
    a = ap.parse_args(argv)
    from playwright.sync_api import sync_playwright
    from tools import synthetic_session as S
    day = date.today().isoformat()
    acc = cov = spd = None
    failed = []
    with sync_playwright() as p:
        browser = p.chromium.launch()
        try:
            admin = browser.new_context()
            s1 = S.sign_in_playwright(admin, BASE, "smoke")
            try:
                cov = coverage(admin.request)
            except Exception as e:  # noqa: BLE001 -- a part that cannot run is named, the rest still scores
                failed.append(f"coverage: {e!r}"[:200])
            member = browser.new_context(viewport={"width": 1900, "height": 1000})
            s2 = S.sign_in_playwright(member, BASE, "bench")
            try:
                # Speed first: sixty record reads ahead of it measured the server's queue (p50 280 ms
                # after them, 16 ms on its own, 2026-12-11), not the member's switch.
                if not a.skip_speed:
                    try:
                        spd = speed(member, a.speed_n)
                    except Exception as e:  # noqa: BLE001
                        failed.append(f"speed: {e!r}"[:200])
                try:
                    acc = None if a.skip_accuracy else accuracy(member.request)
                except Exception as e:  # noqa: BLE001
                    failed.append(f"accuracy: {e!r}"[:200])
            finally:
                s2.close()
            if acc and acc.get("differ") and not a.no_fix:
                try:
                    fix = autofix(admin.request, acc)
                    acc["autofix"] = fix
                    # Scored on what members see now: a difference the rebuild cleared is an agreement.
                    n = len(fix["fixed"])
                    acc["tally"]["agree"] += n
                    acc["tally"]["differ"] -= n
                    t = acc["tally"]
                    checked = t["agree"] + t.get("flagged", 0) + t["differ"]
                    acc["agree_pct"] = round(100 * (t["agree"] + t.get("flagged", 0)) / checked, 2) if checked else None
                except Exception as e:  # noqa: BLE001
                    failed.append(f"autofix: {e!r}"[:200])
            s1.close()
        finally:
            browser.close()
    pts = score(acc, cov, spd)
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    full = {"day": day, "at": time.time(), "points": pts, "failed": failed,
            "accuracy": acc, "coverage": cov, "speed": spd}
    (out / f"{day}.json").write_text(json.dumps(full, indent=1), encoding="utf-8")
    (out / f"{day}.md").write_text(markdown(day, acc, cov, spd, pts), encoding="utf-8")
    with open(out / "history.jsonl", "a", encoding="utf-8") as f:
        f.write(json.dumps({"day": day, "points": pts, "failed": failed,
                            "agree_pct": (acc or {}).get("agree_pct"), "shown_pct": (cov or {}).get("shown_pct"),
                            "within_goal_pct": (spd or {}).get("within_goal_pct")}) + "\n")
    print(markdown(day, acc, cov, spd, pts))
    if failed:
        print("NOT RUN:", failed)
    return 2 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
