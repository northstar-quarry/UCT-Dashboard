"""The chart and the edge pre-warm sweep ask for the SAME /api/bars-history URL (2026-11-29: the URL carries a revision,
raised when a serve-time rule changes sealed rows, so a year-immutable copy is never served after the rule)."""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_the_chart_and_the_sweep_carry_the_same_history_url_revision():
    js = (ROOT / "app/src/data/barStore/network.js").read_text(encoding="utf-8")
    m = re.search(r"export const HISTORY_URL_REV = '([^']+)'", js)
    assert m, "network.js names its history URL revision"
    from api.services import history_prewarm as H
    assert H.URL_REV == m.group(1)


def test_both_builders_append_it_the_same_way():
    js = (ROOT / "app/src/data/barStore/network.js").read_text(encoding="utf-8")
    py = (ROOT / "api/services/history_prewarm.py").read_text(encoding="utf-8")
    assert "&r=${HISTORY_URL_REV}`" in js
    assert '&d={d}&r={URL_REV}"' in py


# ── (2026-12-11) the WHOLE URL, byte for byte as each side puts it on the wire ────────────────────────────────────────
#: `encodeURIComponent` by its ECMAScript definition (everything but A-Z a-z 0-9 - _ . ! ~ * ' ( ) is %XX-escaped, as
#: UTF-8). Not a copy of either builder: the spec's answers for the symbol shapes the universe and the chart carry.
_ENCODE_URI_COMPONENT = {
    "AAPL": "AAPL", "BRK.B": "BRK.B", "BF-B": "BF-B", "^VIX": "%5EVIX", "CRYPTO:BTCUSD": "CRYPTO%3ABTCUSD",
    "ES=F": "ES%3DF", "A/B": "A%2FB", "X&Y": "X%26Y", "A B": "A%20B", "T_1": "T_1",
    "A!*'()~B": "A!*'()~B",          # the marks encodeURIComponent leaves: httpx must not escape them either (L5)
}


def _client_history_url(sym, tf, d):
    """network.js `barsHistoryUrl(sym, tf, d)`, rendered from the client's OWN template line (so a reordered or
    renamed parameter there turns this rail red until the sweep follows)."""
    js = (ROOT / "app/src/data/barStore/network.js").read_text(encoding="utf-8")
    fn = js[js.index("export function barsHistoryUrl(sym, tf, sealedDate = '') {"):]
    line = next(l.strip() for l in fn.splitlines() if l.strip().startswith("return `/api/bars-history/"))
    tpl = line[len("return `"):-1]
    rev = re.search(r"export const HISTORY_URL_REV = '([^']+)'", js).group(1)
    from api.services import history_prewarm as H
    out = (tpl.replace("${sealedDate ? `&d=${sealedDate}` : ''}", f"&d={d}")
              .replace("${encodeURIComponent(sym)}", _ENCODE_URI_COMPONENT[sym])
              .replace("${tf}", tf)
              .replace("${fullBarsFor(tf)}", str(H._FULL[tf]))     # railed equal to the client's in test_history_prewarm
              .replace("${HISTORY_URL_REV}", rev))
    assert "${" not in out and "`" not in out, f"the client template has a part this rail does not know: {out}"
    return out


def test_the_sweep_sends_the_browser_s_url_byte_for_byte():
    """⛔ httpx sent `^VIX` raw where every browser sends `%5EVIX` (and `:` / `=` likewise): a different spelling is a
    different edge key, so those symbols were warmed on keys nobody reads. Compared as the bytes httpx puts on the wire."""
    import httpx
    from api.services import history_prewarm as H
    for sym in _ENCODE_URI_COMPONENT:
        for tf in H._TFS:
            want = _client_history_url(sym, tf, "2026-12-10")
            sent = httpx.Request("GET", H._history_url(sym, tf, "2026-12-10")).url
            assert sent.raw_path.decode("ascii") == want, (sym, tf)
            assert f"{sent.scheme}://{sent.host}" == H._BASE


def test_the_symbol_encoding_is_encodeURIComponent_where_node_can_say_so():
    """The spec table above, checked against a real `encodeURIComponent` when node is on the box (CI has it)."""
    import json
    import shutil
    import subprocess
    import pytest
    from api.services import history_prewarm as H
    node = shutil.which("node")
    if not node:
        pytest.skip("node is not installed here")
    syms = list(_ENCODE_URI_COMPONENT) + ["Ünï", "a~b*c'(d)!", "%41"]
    js = "const s=JSON.parse(process.argv[1]);process.stdout.write(JSON.stringify(s.map(encodeURIComponent)))"
    got = json.loads(subprocess.run([node, "-e", js, json.dumps(syms)], capture_output=True, text=True,
                                    check=True, encoding="utf-8").stdout)
    assert [H._encode_symbol(x) for x in syms] == got
    assert all(_ENCODE_URI_COMPONENT[x] == g for x, g in zip(syms, got) if x in _ENCODE_URI_COMPONENT)
