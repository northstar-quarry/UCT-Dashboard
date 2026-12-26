"""Proxy-and-cache company logos on our own volume.

Resolves each ticker's logo ONCE from a multi-source chain, normalizes to
PNG, and stores under /data/logo_cache/{SYM}.png. Thereafter we serve from
our own disk (~10ms), immune to third-party outages. Misses write a
{SYM}.miss sentinel so we don't refetch every request.

A miss sentinel is NOT one thing: a source that came back and said "no logo
for this ticker" (a genuine absence) gets the full 7-day retry window, but a
source that never got a clean answer at all (timeout, connection error, 429,
5xx -- a provider hiccup, not a verdict) gets a short retry window instead.
Conflating the two used to pin a monogram in place of a perfectly-findable
logo for a full week whenever a single request happened to land during a
provider blip. `_recent_miss` distinguishes the two by a one-word marker
written into the .miss file's content; `resolve_and_cache` decides which one
to write via a per-call transient-failure tracker (`_reset_transient` /
`_mark_transient` / `_was_transient`) that every network-touching source
function reports into.

Mirrors the ticker_meta disk-cache + ticker_names prewarm patterns.
Never raises.

The Finnhub `/stock/profile2` leg (last resort, `_finnhub_logo_bytes`) tries
FMP `stable/profile` first (2026-08-05 migration) -- see that function's
docstring for why FMP is a real but currently always-empty attempt here (no
logo field on that endpoint) rather than a replacement.

Licensed-first pass 2 (2026-11-28): Massive's ticker-details branding
(`_massive_logo_bytes`, register T-07) is the first automated source, before
logo.dev, Parqet, FMP's image CDN and Finnhub; Clearbit-via-Yahoo stays last.
"""
import collections
import io
import json
import logging
import os
import threading
import time

import requests

from api.services import yf_util

_logger = logging.getLogger(__name__)
_CACHE_DIR = os.path.join(os.environ.get("DATA_DIR", "/data"), "logo_cache")
_MISS_TTL = 7 * 86400            # a genuine "no logo anywhere" verdict — retry after 7 days
_MISS_TRANSIENT_TTL = 1800       # a provider hiccup (timeout/429/5xx) — retry in 30 min
_MISS_TRANSIENT_MARKER = "transient"
_HEADERS = {"User-Agent": "Mozilla/5.0"}
_TIMEOUT = 8

# D4 CP5 (GATE-D4-CP5-TICKER-LOGOS, signed 2026-09-21, fingerprint ce60908e5):
# the ordered vocabulary `_fetch_sources`' own chain walks — shared between the
# write side (what `failed` names in a fresh `.miss`) and the read side (what
# `skip` may name on a retry), so the two can never drift into two
# independently-typed lists. `_CLEARBIT_SOURCE_NAME` is deliberately NOT a
# member of `_SOURCE_NAMES` — Clearbit is only ever attempted by the EXTENDED
# chain (`_fetch_sources_with_clearbit`, run_miss_retry only), so it can never
# appear in a `.miss` written by `resolve_and_cache`'s base chain, and a retry
# therefore always still attempts it even when every base-chain provider is
# in `skip` (§4 item 5 — the retry can never degenerate into a no-op).
_SOURCE_NAMES = ("override", "massive", "logodev", "parqet", "fmp_image", "finnhub")
_CLEARBIT_SOURCE_NAME = "clearbit"

# ── per-call transient-failure tracker ─────────────────────────────────────
# Thread-local because `resolve_and_cache` runs on whatever thread called it
# (a request-path caller, the bounded resolve pool, or the miss-retry pool) —
# each call chains through several source functions on the SAME thread, so a
# thread-local flag correctly scopes "did anything in THIS attempt look like
# a provider hiccup rather than a clean not-found."
_transient_ctx = threading.local()


def _reset_transient() -> None:
    _transient_ctx.hit = False


def _mark_transient() -> None:
    _transient_ctx.hit = True


def _was_transient() -> bool:
    return bool(getattr(_transient_ctx, "hit", False))


def _safe(sym: str) -> str:
    return os.path.basename((sym or "").upper().strip())


def _png_path(sym: str) -> str:
    return os.path.join(_CACHE_DIR, f"{_safe(sym)}.png")


def _miss_path(sym: str) -> str:
    return os.path.join(_CACHE_DIR, f"{_safe(sym)}.miss")


def _source_path(sym: str) -> str:
    """D4 CP5: the `.source` sidecar — plain text, one value, naming which
    provider produced the winning bytes on a resolved hit. Observability only;
    nothing in this checkpoint reads it back (the SHOULD item, `GET
    /api/logos/status`'s per-source breakdown, is deferred to the owner's
    judgment — §4 SHOULD, this packet's §9)."""
    return os.path.join(_CACHE_DIR, f"{_safe(sym)}.source")


def get_logo_path(sym: str):
    """Return the cached PNG path if present on disk, else None."""
    p = _png_path(sym)
    return p if os.path.exists(p) else None


# ── A coin's logo is the coin's own (2026-12-24) ──────────────────────────────────────────────
# The ticker sources know a coin by its SYMBOL, and coins share symbols: SUIUSD wore another coin's
# mark, ARBUSD a tree, HYPEUSD an old token's. `crypto_markets` already matches each pair to one
# CoinGecko coin by symbol AND name and holds that coin's picture (the COINS board shows it), so that
# picture comes first, and one cached from a ticker source before this is replaced on first ask.
_COIN_SOURCE = "coingecko"
_COIN_RETRY_S = 1800
_coin_tried: dict = {}


def _coin_image_url(sym: str):
    """The matched coin's picture for a USD pair, else None (a stock, an unmatched coin, no list held)."""
    s = _safe(sym)
    if not _coin_shaped(s):
        return None
    try:
        from api.services import crypto_markets
        crypto_markets.ensure()                         # the list from disk once; any read it owes runs in the background
        url = (crypto_markets.info(s) or {}).get("image")
    except Exception:                                   # noqa: BLE001 -- no list: the ticker sources answer
        return None
    return url if url and _is_ssrf_safe_url(url) else None


def coin_logo_stale(sym: str) -> bool:
    """Is the picture on disk from a source that may have mixed this coin up with another?"""
    s = _safe(sym)
    if not get_logo_path(s) or not _coin_image_url(s):
        return False
    try:
        with open(_source_path(s), encoding="utf-8") as f:
            return f.read().strip() != _COIN_SOURCE
    except OSError:
        return True


def coin_logo_tried(sym: str) -> bool:
    """Did a replacement fail in the last half hour? Then the held picture is shown, uncached."""
    return time.time() - _coin_tried.get(_safe(sym), 0) < _COIN_RETRY_S


def _coin_untried(sym: str) -> bool:
    """A "no logo anywhere" verdict reached before the coin's own picture was ever asked for (RENDERUSD) does not stand."""
    transient, failed = _read_miss(sym)
    return not transient and _COIN_SOURCE not in failed and _coin_image_url(sym) is not None


def _replace_coin_logo(sym: str):
    """The coin's own picture over the one held. A failure keeps the held one and is retried later."""
    s = _safe(sym)
    url = _coin_image_url(s)
    raw = _url_bytes(url) if url else None
    png = _normalize_png(raw) if raw else None
    if not png:
        _coin_tried[s] = time.time()
        return get_logo_path(s)
    tmp = _png_path(s) + ".tmp"
    try:
        with open(tmp, "wb") as fh:
            fh.write(png)
        os.replace(tmp, _png_path(s))
        forget_served(s)   # a held copy of the old bytes must not outlive the file
    except OSError as e:
        _logger.warning("coin logo write failed for %s: %s", s, e)
        _coin_tried[s] = time.time()
        return get_logo_path(s)
    _write_source(s, _COIN_SOURCE)
    return _png_path(s)


def _read_miss(sym: str) -> tuple:
    """Parse a `.miss` file's content. Returns `(transient, failed)` —
    `failed` a tuple of provider names already tried and cleanly ruled out.

    D4 CP5: the `.miss` sentinel's content is now JSON
    (`{"transient": bool, "failed": [...], "ts": epoch}`), but every `.miss`
    file already on a production volume the moment this ships still holds the
    OLD two-shape format (empty, or the bare 9-byte marker `"transient"`) —
    `json.loads` raises on both, and the `except` branch below is that OLD
    check, verbatim, unmodified, so an old file's TTL classification is
    byte-identical to today until it is naturally re-resolved or re-misses
    under the new writer. No backfill, no migration script.

    An unreadable file reads as a genuine (non-transient, un-skippable) miss —
    the same conservative direction `_recent_miss` has always defaulted to on
    an unreadable `.miss`.
    """
    try:
        with open(_miss_path(sym)) as f:
            raw = f.read()
    except OSError:
        return False, ()
    try:
        data = json.loads(raw)
        if isinstance(data, dict):
            failed = data.get("failed") or []
            return bool(data.get("transient")), tuple(str(x) for x in failed)
    except (json.JSONDecodeError, ValueError, TypeError):
        pass
    # Legacy bare-marker format — the only bit it ever carried was "transient".
    return raw.strip() == _MISS_TRANSIENT_MARKER, ()


def _write_miss(sym: str, *, transient: bool, failed) -> None:
    """The `.miss` sentinel's write side (D4 CP5). `failed` is `()` for a
    transient miss — a hiccup, not a verdict, so a retry after the short TTL
    must still re-try everything, exactly as today (§4 item 4) — and the full
    set of providers `_fetch_sources` actually walked this attempt otherwise."""
    try:
        with open(_miss_path(sym), "w") as f:
            json.dump({"transient": bool(transient), "failed": list(failed),
                       "ts": time.time()}, f)
    except OSError:
        pass


def _write_source(sym: str, source: str) -> None:
    """The `.source` sidecar's write side (D4 CP5) — best-effort, mirroring
    `.miss`'s own non-atomic write (§7 row 3: pre-existing, not introduced or
    worsened by this checkpoint)."""
    try:
        with open(_source_path(sym), "w") as f:
            f.write(source or "")
    except OSError:
        pass


def _recent_miss(sym: str) -> bool:
    mp = _miss_path(sym)
    try:
        if not os.path.exists(mp):
            return False
        age = time.time() - os.path.getmtime(mp)
    except OSError:
        return False
    transient, _failed = _read_miss(sym)
    return age < (_MISS_TRANSIENT_TTL if transient else _MISS_TTL)


def _is_ssrf_safe_url(url: str) -> bool:
    """Return True only for https:// URLs with a non-private hostname.

    Blocks: http://, localhost, 127.x, 10.x, 172.16-31.x, 192.168.x, 169.254.x
    Simple prefix check — good enough for logo URLs which should be CDN hosts.
    """
    if not url or not url.startswith("https://"):
        return False
    try:
        from urllib.parse import urlparse
        host = urlparse(url).hostname or ""
    except Exception:
        return False
    host_lower = host.lower()
    # Reject localhost variants
    if host_lower in ("localhost", "localhost."):
        return False
    # Reject private/link-local IP prefixes
    _BLOCKED_PREFIXES = (
        "127.", "10.", "169.254.",
        "192.168.",
    )
    for prefix in _BLOCKED_PREFIXES:
        if host_lower.startswith(prefix):
            return False
    # Reject 172.16.0.0/12 (172.16.x.x – 172.31.x.x)
    if host_lower.startswith("172."):
        try:
            second_octet = int(host_lower.split(".")[1])
            if 16 <= second_octet <= 31:
                return False
        except (ValueError, IndexError):
            pass
    return True


# FMP's own bounded budget for the leg below — NEVER routed through
# Finnhub's shared token bucket (finnhub_client.py). Separate from the
# _TIMEOUT used for the CDN/Finnhub sources in this file.
_FMP_TIMEOUT = 6


def _fmp_profile_row(sym: str):
    """FMP `stable/profile` — the new PRIMARY attempt for this leg (2026-08-05
    profile2 migration, plan Task 8). Returns the parsed row dict or None.
    Never raises (`earnings_estimates._fmp_get` already swallows every
    failure and returns None; this just normalizes the list-of-one shape)."""
    from api.services import earnings_estimates as ee

    try:
        data = _fmp_client.get_company_profile(sym, timeout=_FMP_TIMEOUT).value
    except Exception:                   # noqa: BLE001 -- see the docstring's promise
        return None
    if isinstance(data, list) and data and isinstance(data[0], dict):
        return data[0]
    if isinstance(data, dict):
        return data
    return None


def _finnhub_logo_bytes(sym: str):
    # FMP-primary attempt first (2026-08-05 profile2->FMP migration, plan
    # Task 8). Probed live: FMP's `stable/profile` schema has NO logo/image
    # field (confirmed 2026-08-05) -- so this is a real, tested attempt that
    # today always falls through to the Finnhub leg below, the ONLY source in
    # this chain that actually supplies a logo URL. Kept explicit (not
    # skipped) so this leg mirrors the FMP-primary / Finnhub-fallback pattern
    # used at the other two profile2 call sites, and so a defensive
    # `image`/`logo` field FMP might add later is picked up automatically
    # without anyone having to remember to touch this file again.
    row = _fmp_profile_row(sym)
    if row:
        fmp_url = (row.get("image") or row.get("logo") or "").strip()
        if fmp_url and _is_ssrf_safe_url(fmp_url):
            try:
                r = requests.get(fmp_url, headers=_HEADERS, timeout=_FMP_TIMEOUT)
                if r.ok and r.content:
                    return r.content
                if r.status_code == 429 or r.status_code >= 500:
                    _mark_transient()
            except requests.exceptions.RequestException:
                _mark_transient()
            except Exception:
                pass

    # The profile2 lookup is routed through the shared finnhub_client.fh_get
    # (2026-08-05) so it shares the process-wide token bucket / 429 cooldown
    # with every other Finnhub caller. The SECOND request below (fetching the
    # actual logo image bytes from whatever CDN URL Finnhub returned) is NOT
    # a Finnhub API call — it stays a plain `requests.get` against that CDN.
    from api.services.finnhub_client import fh_get
    try:
        j = fh_get("/stock/profile2", {"symbol": sym}, timeout=_TIMEOUT) or {}
        url = j.get("logo") or "" if isinstance(j, dict) else ""
        if url and _is_ssrf_safe_url(url):
            r = requests.get(url, headers=_HEADERS, timeout=_TIMEOUT)
            if r.ok and r.content:
                return r.content
            if r.status_code == 429 or r.status_code >= 500:
                _mark_transient()
    except requests.exceptions.RequestException:
        # Timeout / connection error / etc. — a hiccup talking to Finnhub or
        # the CDN, not a verdict that this ticker has no logo.
        _mark_transient()
        return None
    except Exception:
        return None
    return None


def _url_bytes(url: str):
    try:
        r = requests.get(url, headers=_HEADERS, timeout=_TIMEOUT, allow_redirects=True)
        if r.ok and r.content and len(r.content) > 200:
            return r.content
        if r.status_code == 429 or r.status_code >= 500:
            # Rate-limited or the provider is having a bad day — transient,
            # not "this ticker has no logo."
            _mark_transient()
    except requests.exceptions.RequestException:
        _mark_transient()
        return None
    except Exception:
        return None
    return None


# logo.dev publishable key — safe to embed (per logo.dev: "Safe to share
# publicly. Used with img.logo.dev."). Env override wins.
_LOGODEV_TOKEN = os.environ.get("LOGODEV_TOKEN") or "pk_VBp-OevvQhy4D94cOdDhTA"


def _logodev_logo_bytes(sym: str):
    """logo.dev ticker logo — highest-coverage source. `fallback=404` makes
    unknown tickers return 404 (→ None here) so we fall through to the next
    source / monogram instead of caching logo.dev's generic placeholder."""
    if not _LOGODEV_TOKEN:
        return None
    url = (
        f"https://img.logo.dev/ticker/{_safe(sym)}"
        f"?token={_LOGODEV_TOKEN}&format=png&size=256&retina=true&fallback=404"
    )
    return _url_bytes(url)


def _clearbit_logo_bytes(sym: str):
    """Fetch logo from Clearbit Logo API using the company's domain.

    Derives the domain from yfinance fundamentals website field (e.g.
    "https://www.apple.com" → "apple.com"). Returns image bytes or None.
    Free public API — no key required; rate-limited so use only as a miss-retry
    source (≤2 concurrent callers).
    """
    try:
        import yfinance as yf
        info = yf_util.bounded_call(lambda: yf.Ticker(sym).info, None) or {}
        website = info.get("website") or ""
        if not website:
            return None
        # Strip scheme + www prefix to get bare domain
        domain = website.strip()
        for prefix in ("https://", "http://"):
            if domain.startswith(prefix):
                domain = domain[len(prefix):]
        if domain.startswith("www."):
            domain = domain[4:]
        # Strip trailing path
        domain = domain.split("/")[0].strip()
        if not domain or "." not in domain:
            return None
        url = f"https://logo.clearbit.com/{domain}"
        return _url_bytes(url)
    except Exception:
        return None


def _logodev_domain_bytes(domain: str):
    """logo.dev logo by DOMAIN (e.g. samsung.com) — for foreign names that have
    no US-ticker logo. Same publishable token; fallback=404 → None on a miss."""
    if not _LOGODEV_TOKEN or not domain:
        return None
    url = (
        f"https://img.logo.dev/{domain}"
        f"?token={_LOGODEV_TOKEN}&format=png&size=256&retina=true&fallback=404"
    )
    return _url_bytes(url)


def _name_to_domain(name: str):
    """Resolve a company NAME → primary domain via Clearbit's free autocomplete
    (e.g. "Samsung Electronics" → "samsung.com"). Best-effort; returns None on
    any failure. Used so non-US tickers (005930, 000660) still get a real logo."""
    n = (name or "").strip()
    if len(n) < 2:
        return None
    try:
        r = requests.get(
            "https://autocomplete.clearbit.com/v1/companies/suggest",
            params={"query": n}, headers=_HEADERS, timeout=_TIMEOUT,
        )
        if not r.ok:
            return None
        arr = r.json() or []
        for item in arr:
            dom = (item.get("domain") or "").strip()
            if dom and "." in dom:
                return dom
    except Exception:
        return None
    return None


def _name_logo_bytes(name: str):
    """Name → domain → logo (logo.dev domain, then Clearbit domain)."""
    domain = _name_to_domain(name)
    if not domain:
        return None
    return _logodev_domain_bytes(domain) or _url_bytes(f"https://logo.clearbit.com/{domain}")


# ── Manual ticker → domain overrides ─────────────────────────────────────────
# The automated chain misses a thin tail: recent IPOs not yet indexed by ticker,
# ticker reuse, and cases where a provider returns an un-normalizable SVG that
# SHORT-CIRCUITS the chain (Parqet does this for CBRS — its SVG is non-None so it
# beats FMP + the domain sources behind it, then fails Pillow normalization, so
# the whole resolve marks a miss and the monogram shows). For those, pin the
# company's real domain and resolve the logo from it (logo.dev-by-domain, then
# Clearbit-by-domain) BEFORE the automated chain. Add a line whenever a ticker
# shows the fallback letter and its logo.dev-by-domain returns a real image.
_DOMAIN_OVERRIDES = {
    "CBRS": "cerebras.ai",   # Cerebras Systems — IPO'd before providers indexed CBRS
}


def _override_logo_bytes(sym: str):
    """Real logo via a pinned domain, for a ticker the automated chain misses."""
    dom = _DOMAIN_OVERRIDES.get(_safe(sym))
    if not dom:
        return None
    return _logodev_domain_bytes(dom) or _url_bytes(f"https://logo.clearbit.com/{dom}")


#: Hosts Massive's ticker-details branding URLs point at. The API key is added to the
#: request only for these, never to any other host a vendor answer might name.
_MASSIVE_BRANDING_HOSTS = ("api.massive.com", "api.polygon.io")


def _massive_logo_bytes(sym: str):
    """The company's icon from Massive's ticker details (`branding.icon_url`, licensing
    register T-07, `("massive", "reference")` = LA), licensed-first pass 2 (2026-11-28).
    `logo_url` is read only when there is no icon. The image must normalise to a PNG:
    Massive's logos are often SVG, which Pillow cannot read, and a source that returns
    bytes the cache cannot store would end the chain on a miss (the Parqet/CBRS trap).
    Never raises; never logs the URL (it carries the API key)."""
    from urllib.parse import urlparse
    from api.services import licensed_reference as lr
    branding = (lr.massive_details(sym) or {}).get("branding") or {}
    if not isinstance(branding, dict):
        return None
    for key in ("icon_url", "logo_url"):
        url = str(branding.get(key) or "").strip()
        if not url or not _is_ssrf_safe_url(url):
            continue
        if (urlparse(url).hostname or "").lower() not in _MASSIVE_BRANDING_HOSTS:
            continue
        try:
            from api.services import massive
            api_key = massive._get_client()._api_key
        except Exception:                                   # noqa: BLE001 -- no key: no request
            return None
        if not api_key:
            return None
        sep = "&" if "?" in url else "?"
        raw = _url_bytes(f"{url}{sep}apiKey={api_key}")
        if raw and _normalize_png(raw):
            return raw
    return None


def _fetch_sources(sym: str, skip: frozenset = frozenset()):
    """Try each source in priority order; return `(bytes, name)` on success,
    else `(None, tried)` where `tried` names every unskipped source this
    attempt actually walked.

    D4 CP5: `skip` bypasses a named source ENTIRELY — no call at all — which is
    what makes a retry a real reduction in provider egress rather than merely a
    bookkeeping change. `tried` needs no per-provider return-tracking added
    anywhere: for a chain that returns falsy overall, `tried` is simply "every
    unskipped name," the same fact the old bare `or` chain's short-circuit
    semantics already guaranteed (§4 item 4) — this loop only makes that fact
    observable.

    A pinned-domain OVERRIDE (recent-IPO / broken-source tail) wins first. Then
    CDN sources (Parqet, FMP) — they need no API key and tolerate concurrency,
    which keeps the universe-wide bulk warm fast. Finnhub's profile2 logo is the
    last resort because its free tier is rate-limited (~60/min) and would throttle
    a bulk pass if it ran first. Clearbit-by-domain is NOT included here — it's
    only used by run_miss_retry() at low concurrency (≤2 workers).
    """
    s = _safe(sym)
    from api.services import licensed_reference as _lr
    if _lr.first():
        # ⭐ LICENSED FIRST (pass 2, 2026-11-28): Massive's own branding for the company
        # (a vendor we hold a licence with) before logo.dev and Parqet (register T-92: not
        # researched); Finnhub stays behind them and Clearbit-via-Yahoo last, in the retry
        # chain only. ⚠️ FMP's image CDN keeps its place behind Parqet ON PURPOSE: whether it
        # answers an unknown ticker with a generic placeholder (which would then be cached
        # as the company's logo ahead of logo.dev's real one) has never been measured.
        chain = (
            ("override", lambda: _override_logo_bytes(s)),
            ("massive", lambda: _massive_logo_bytes(s)),
            ("logodev", lambda: _logodev_logo_bytes(s)),
            ("parqet", lambda: _url_bytes(f"https://assets.parqet.com/logos/symbol/{s}")),
            ("fmp_image", lambda: _url_bytes(f"https://financialmodelingprep.com/image-stock/{s}.png")),
            ("finnhub", lambda: _finnhub_logo_bytes(s)),
        )
    else:
        chain = (
            ("override", lambda: _override_logo_bytes(s)),
            ("logodev", lambda: _logodev_logo_bytes(s)),
            ("parqet", lambda: _url_bytes(f"https://assets.parqet.com/logos/symbol/{s}")),
            ("fmp_image", lambda: _url_bytes(f"https://financialmodelingprep.com/image-stock/{s}.png")),
            ("finnhub", lambda: _finnhub_logo_bytes(s)),
        )
    coin_url = _coin_image_url(s)
    if coin_url:
        chain = ((_COIN_SOURCE, lambda: _url_bytes(coin_url)),) + chain
    tried = []
    for name, fn in chain:
        if name in skip:
            continue
        tried.append(name)
        raw = fn()
        if raw:
            return raw, name
    return None, tuple(tried)


def _fetch_sources_with_clearbit(sym: str, skip: frozenset = frozenset()):
    """Extended source chain (adds Clearbit last) used only by run_miss_retry()
    at low concurrency. Composes `_fetch_sources` rather than duplicating its
    five-term chain, so the two can never drift apart. Clearbit is deliberately
    NOT a member of `_SOURCE_NAMES`/`_fetch_sources`' own `tried` vocabulary
    (§4 item 5) — passing `skip` here never suppresses it."""
    s = _safe(sym)
    raw, tried = _fetch_sources(sym, skip=skip)
    if raw:
        return raw, tried
    if _CLEARBIT_SOURCE_NAME not in skip:
        raw = _clearbit_logo_bytes(s)
        if raw:
            return raw, _CLEARBIT_SOURCE_NAME
        tried = tried + (_CLEARBIT_SOURCE_NAME,)
    return None, tried


def _normalize_png(raw: bytes):
    """Rasterize/convert any input (PNG/SVG/JPG) to a square-ish PNG via Pillow.
    SVGs aren't handled by Pillow directly — if Pillow can't open it, keep raw
    bytes only if they already look like PNG, else None."""
    try:
        from PIL import Image
        im = Image.open(io.BytesIO(raw)).convert("RGBA")
        im.thumbnail((256, 256))
        out = io.BytesIO()
        im.save(out, format="PNG")
        return out.getvalue()
    except Exception:
        # Pillow can't read SVG; accept raw only if it's already a PNG.
        if raw[:8] == b"\x89PNG\r\n\x1a\n":
            return raw
        return None


def resolve_and_cache(sym: str, name: str = None, alt: str = None, force: bool = False):
    """Resolve+cache the logo. Returns the PNG path on success, else None.

    `alt` is an alternate/exchange-suffixed provider symbol (e.g. 005930.KS) and
    `name` the company name — both used as extra fallbacks so non-US tickers,
    which have no logo under their bare numeric symbol, still resolve (alt-symbol
    sources → company-name→domain). `force` ignores a prior miss marker so a
    later request carrying name/alt re-attempts. Always cached under bare `sym`."""
    s = _safe(sym)
    if not s:
        return None
    existing = get_logo_path(s)
    if existing:
        return _replace_coin_logo(s) if coin_logo_stale(s) else existing
    if _recent_miss(s) and not force and not _coin_untried(s):
        return None

    _reset_transient()
    raw, source = _fetch_sources(s)
    if not raw and alt and _safe(alt) != s:
        raw, alt_source = _fetch_sources(_safe(alt))   # try the exchange-suffixed symbol
        if raw:
            source = "alt:" + alt_source
    if not raw and name:
        raw = _name_logo_bytes(name)       # company name → domain → logo
        if raw:
            source = "name_domain"
    png = _normalize_png(raw) if raw else None

    os.makedirs(_CACHE_DIR, exist_ok=True)
    if not png:
        # A provider hiccup (timeout/429/5xx) during this attempt is NOT the
        # same verdict as "no source has ever heard of this ticker" — pin the
        # short retry window instead of 7 days so it self-heals once the
        # provider recovers, rather than showing a monogram for a week while
        # the source was healthy the whole time.
        #
        # D4 CP5: `failed` is `()` for a transient miss (a retry must re-try
        # everything, unchanged from today) and `_SOURCE_NAMES` in full
        # otherwise — resolve_and_cache never passes `skip`, so every base
        # provider was genuinely walked this attempt (§4 item 4).
        transient = _was_transient()
        walked = _SOURCE_NAMES + ((_COIN_SOURCE,) if _coin_image_url(s) else ())
        _write_miss(s, transient=transient, failed=() if transient else walked)
        return None

    tmp = _png_path(s) + ".tmp"
    try:
        with open(tmp, "wb") as fh:
            fh.write(png)
        os.replace(tmp, _png_path(s))
        forget_served(s)   # a held copy of the old bytes must not outlive the file
    except OSError as e:
        _logger.warning("logo write failed for %s: %s", s, e)
        return None
    _write_source(s, source)
    return _png_path(s)


# ── Bounded async resolver (politeness to third parties) ──────────────────────
import threading
from concurrent.futures import ThreadPoolExecutor
from api.services import fmp_client as _fmp_client

_POOL = ThreadPoolExecutor(max_workers=2, thread_name_prefix="logo-resolve")
_INFLIGHT: set = set()
_INFLIGHT_LOCK = threading.Lock()

# 1x1 transparent PNG returned on cold miss so the client never shows a broken img.
TRANSPARENT_PNG = bytes.fromhex(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4"
    "890000000a49444154789c6360000002000154a24f5f0000000049454e44ae426082"
)


def schedule_resolve(sym: str, name: str = None, alt: str = None) -> None:
    s = _safe(sym)
    if not s:
        return
    force = bool(name or alt)   # a name/alt-carrying request re-attempts past a bare miss
    with _INFLIGHT_LOCK:
        if s in _INFLIGHT or len(_INFLIGHT) >= 8:
            return
        _INFLIGHT.add(s)

    def _job():
        try:
            resolve_and_cache(s, name=name, alt=alt, force=force)
        finally:
            with _INFLIGHT_LOCK:
                _INFLIGHT.discard(s)

    _POOL.submit(_job)


# ── Miss-retry pass: re-attempt .miss tickers via extended source chain ───────

# ── Serving a logo without the shared thread pool (2026-12-25) ─────────────────
# ⚰️ MEASURED 2026-12-25 16:48Z on the web leader: 379 `/api/ticker-logo` requests in one minute, 5.4 s each on
# average, held all 64 tokens of the process's shared anyio pool with 185 tasks waiting, and the event loop went
# 1.1 s and 2.2 s without running (the dev-Discord page). The handler was a sync `def` (one token per call) answering
# with `FileResponse` (more pool hops: `os.stat`, `open_file`, the reads), and nearly every request was a MISS: the
# 1x1 pixel, `no-store`, retried 7 times per mounted logo per browser. The route is now `async def`:
#   * a hit held here is answered from memory (no I/O at all);
#   * anything else reads the disk ONCE in `lookup`, on the route's own lane (`route_lanes` "logo"), never the
#     shared pool that every other sync route and dependency needs;
#   * a miss found in the last MISS_MEMO_S is answered from memory too: the retries of a burst do not touch the disk.
#: Bytes of PNG held in memory, the least recently served let go first. A 256 px logo is ~5-30 KB, so ~1,000-4,000
#: logos: the ones members are looking at.
HIT_HOLD_MAX_BYTES = 24 * 1024 * 1024
#: A held logo is read again after this long, so a replaced file (a hires pass, a coin's own picture) written by
#: ANOTHER process is picked up within it. A write in this process drops its copy at once (`forget_served`).
HIT_HOLD_S = 600.0
#: How long "no logo on disk" is believed without looking again. A resolve in this process clears it at once.
MISS_MEMO_S = 30.0
_held: "collections.OrderedDict[str, tuple[float, bytes]]" = collections.OrderedDict()
_held_bytes = [0]
_miss_memo: dict = {}
_serve_lock = threading.Lock()
_clock = time.monotonic   # the hold and the memo's clock (a test moves it without moving asyncio's)


def key(sym: str) -> str:
    """The one spelling every cache here is keyed by (the same as the files on disk)."""
    return _safe(sym)


def held_logo(sym: str):
    """The PNG bytes held for `sym` while fresh, else None. Memory only: safe on the event loop."""
    s = _safe(sym)
    with _serve_lock:
        hit = _held.get(s)
        if hit is None:
            return None
        if _clock() >= hit[0]:
            _held_bytes[0] -= len(hit[1])
            del _held[s]
            return None
        _held.move_to_end(s)
        return hit[1]


def _hold(s: str, data: bytes) -> None:
    if not data or len(data) > HIT_HOLD_MAX_BYTES // 8:
        return
    with _serve_lock:
        old = _held.pop(s, None)
        if old is not None:
            _held_bytes[0] -= len(old[1])
        _held[s] = (_clock() + HIT_HOLD_S, data)
        _held_bytes[0] += len(data)
        while _held_bytes[0] > HIT_HOLD_MAX_BYTES and _held:
            _k, (_t, d) = _held.popitem(last=False)
            _held_bytes[0] -= len(d)
        _miss_memo.pop(s, None)


def recent_miss(sym: str) -> bool:
    """Did `lookup` find no logo for `sym` within MISS_MEMO_S? Memory only: safe on the event loop."""
    s = _safe(sym)
    with _serve_lock:
        t = _miss_memo.get(s)
        if t is None:
            return False
        if _clock() >= t:
            del _miss_memo[s]
            return False
        return True


def forget_served(sym: str) -> None:
    """Drop what this process holds for `sym` (its bytes and its miss memo): called right after a PNG is written."""
    s = _safe(sym)
    with _serve_lock:
        old = _held.pop(s, None)
        if old is not None:
            _held_bytes[0] -= len(old[1])
        _miss_memo.pop(s, None)


def _coin_shaped(s: str) -> bool:
    """The symbols `_coin_image_url` would ask the coin list about (a USD pair). Pure: no list, no disk."""
    return len(s) >= 5 and s.endswith("USD")


def lookup(sym: str):
    """The route's disk read, on a worker thread: ("hit", bytes), ("coin_held", bytes), ("miss", None) or, on a web
    FOLLOWER, ("leader", None) for a coin-shaped symbol.

    ⛔ A FOLLOWER NEVER ASKS THE COIN LIST (review of #6486). `coin_logo_stale` reaches `crypto_markets.ensure()`,
    which loads the lists and, once they are a day old, starts a CoinGecko read and rewrites them on the volume: a
    vendor call and a second writer racing the leader's. So on a follower a coin-shaped symbol is the leader's whole
    (the router hands it off) and only a plain symbol's PNG is read, from disk, with nothing else.

    The same decisions the sync route made: a coin whose picture may be another coin's is "coin_held" while its
    replacement failed in the last half hour (shown, never cached for long) and a miss otherwise (the resolve replaces
    it). A hit is held for the next request; a miss is remembered for MISS_MEMO_S."""
    s = _safe(sym)
    if not s:
        return "miss", None
    from api.services import web_roles
    follower = web_roles.is_follower()
    if follower and _coin_shaped(s):
        return "leader", None
    path = get_logo_path(s)
    on_disk = bool(path)
    if path and not follower and coin_logo_stale(s):   # a follower holds only plain symbols here: no coin check
        if coin_logo_tried(s):
            try:
                with open(path, "rb") as f:
                    return "coin_held", f.read()
            except OSError:
                pass
        path = None
    if path:
        try:
            with open(path, "rb") as f:
                data = f.read()
        except OSError:
            data = b""
        if data:
            _hold(s, data)
            return "hit", data
    if not on_disk:
        # Only "nothing on disk" is remembered. A coin's held picture awaiting its replacement is looked at again
        # every time: `coin_logo_tried` turns it into "coin_held" the moment a replacement fails.
        with _serve_lock:
            _miss_memo[s] = _clock() + MISS_MEMO_S
    return "miss", None


def _reset_serving_for_tests() -> None:
    with _serve_lock:
        _held.clear()
        _held_bytes[0] = 0
        _miss_memo.clear()


_MISS_RETRY_LOCK = threading.Lock()
_HIRES_LOCK = threading.Lock()
_MISS_RETRY_WORKERS = 2       # ≤2 — Finnhub/Clearbit/yfinance are rate-limited
_MISS_RETRY_SLEEP  = 1.0      # seconds between attempts per worker


def run_miss_retry() -> dict:
    """Re-attempt every .miss ticker using the extended source chain (includes
    Clearbit-by-domain). Only touches tickers with a .miss sentinel — never
    overwrites existing .png files.

    Runs at low concurrency (≤2 workers) with inter-attempt sleeps to respect
    Finnhub/Clearbit/yfinance rate limits. Removes the .miss file and writes
    a .png on success. Returns a dict with stats.

    Safe to call concurrently — a second call while one is running returns
    immediately with {"skipped": True}.
    """
    if not _MISS_RETRY_LOCK.acquire(blocking=False):
        _logger.info("[logo-miss-retry] already running — skipping")
        return {"skipped": True}

    stats = {"total": 0, "resolved": 0, "still_miss": 0}
    try:
        os.makedirs(_CACHE_DIR, exist_ok=True)
        # Collect all .miss files that are NOT already resolved
        miss_syms = []
        try:
            for fname in os.listdir(_CACHE_DIR):
                if fname.endswith(".miss"):
                    sym = fname[:-5]  # strip .miss
                    if not get_logo_path(sym):  # skip if .png already exists
                        miss_syms.append(sym)
        except OSError as e:
            _logger.warning("[logo-miss-retry] listdir failed: %s", e)
            return stats

        stats["total"] = len(miss_syms)
        if not miss_syms:
            _logger.info("[logo-miss-retry] no .miss tickers — nothing to do")
            return stats

        _logger.info("[logo-miss-retry] starting: %d .miss tickers to retry", len(miss_syms))

        def _retry_one(sym: str) -> bool:
            """Retry a single .miss ticker with the extended source chain.
            Returns True if resolved, False if still a miss.

            D4 CP5 (§4 item 5): skips whichever providers this ticker's own
            `.miss` already recorded as a clean failure — Clearbit is never
            among them (§4 item 5's own guarantee, `_fetch_sources_with_
            clearbit`'s docstring), so this can never degenerate into a
            no-op walk. A CONTINUED failure leaves the `.miss` file exactly as
            it was (unchanged from today) — its own age keeps counting toward
            the 7-day TTL, at which point `resolve_and_cache` gives it a
            completely fresh, unskipped attempt regardless (§7 row 2).
            """
            s = _safe(sym)
            try:
                time.sleep(_MISS_RETRY_SLEEP)
                _transient, skip = _read_miss(s)
                raw, source = _fetch_sources_with_clearbit(s, skip=frozenset(skip))
                png = _normalize_png(raw) if raw else None
                if not png:
                    return False
                tmp = _png_path(s) + ".tmp"
                with open(tmp, "wb") as fh:
                    fh.write(png)
                os.replace(tmp, _png_path(s))
                forget_served(s)   # a held copy of the old bytes must not outlive the file
                _write_source(s, source)
                # Remove .miss sentinel
                try:
                    os.remove(_miss_path(s))
                except OSError:
                    pass
                _logger.debug("[logo-miss-retry] resolved: %s", s)
                return True
            except Exception as e:
                _logger.debug("[logo-miss-retry] %s still failed: %s", s, e)
                return False

        with ThreadPoolExecutor(max_workers=_MISS_RETRY_WORKERS,
                                thread_name_prefix="logo-miss") as ex:
            from concurrent.futures import as_completed
            futs = {ex.submit(_retry_one, sym): sym for sym in miss_syms}
            for fut in as_completed(futs):
                ok = fut.result()
                stats["resolved" if ok else "still_miss"] += 1

        _logger.info("[logo-miss-retry] done: resolved=%d still_miss=%d",
                     stats["resolved"], stats["still_miss"])
    finally:
        _MISS_RETRY_LOCK.release()

    return stats


def run_hires_upgrade(sleep_seconds: float = _MISS_RETRY_SLEEP) -> dict:
    """Re-resolve every already-cached {SYM}.png at the current (256px) cap and
    overwrite it in place. One-shot upgrade for logos cached at the old 96px size.

    Low concurrency (≤2 workers) with inter-fetch sleeps to respect upstream rate
    limits. Never deletes a logo: a failed re-fetch leaves the existing file alone
    (an existing soft logo beats a blank). Safe to call concurrently — a second
    call while one is running returns {"skipped": True}.
    """
    if not _HIRES_LOCK.acquire(blocking=False):
        _logger.info("[logo-hires] already running — skipping")
        return {"skipped": True}

    stats = {"total": 0, "upgraded": 0, "unchanged": 0}
    try:
        os.makedirs(_CACHE_DIR, exist_ok=True)
        try:
            syms = [f[:-4] for f in os.listdir(_CACHE_DIR) if f.endswith(".png")]
        except OSError as e:
            _logger.warning("[logo-hires] listdir failed: %s", e)
            return stats

        stats["total"] = len(syms)
        if not syms:
            return stats
        _logger.info("[logo-hires] starting: %d cached logos to upgrade", len(syms))

        def _upgrade_one(sym: str) -> bool:
            s = _safe(sym)
            try:
                if sleep_seconds:
                    time.sleep(sleep_seconds)
                raw, source = _fetch_sources(s)
                png = _normalize_png(raw) if raw else None
                if not png:
                    return False
                tmp = _png_path(s) + ".tmp"
                with open(tmp, "wb") as fh:
                    fh.write(png)
                os.replace(tmp, _png_path(s))
                forget_served(s)   # a held copy of the old bytes must not outlive the file
                _write_source(s, source)
                return True
            except Exception as e:
                _logger.debug("[logo-hires] %s failed: %s", s, e)
                return False

        with ThreadPoolExecutor(max_workers=_MISS_RETRY_WORKERS,
                                thread_name_prefix="logo-hires") as ex:
            from concurrent.futures import as_completed
            futs = {ex.submit(_upgrade_one, sym): sym for sym in syms}
            for fut in as_completed(futs):
                stats["upgraded" if fut.result() else "unchanged"] += 1

        _logger.info("[logo-hires] done: upgraded=%d unchanged=%d",
                     stats["upgraded"], stats["unchanged"])
    finally:
        _HIRES_LOCK.release()
    return stats
