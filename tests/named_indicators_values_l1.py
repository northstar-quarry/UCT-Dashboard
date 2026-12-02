"""⭐ LANE L1 (2026-12-01): the independent calculations for the classic indicators the 2026-12-02 capability sweep
found built from the model's memory (VIDYA on the CCI, the Chande Kroll stops swapped, VPCI's volume multiplier on
price, Elder's SafeZone on the current low ...), and the classics beside them.

Each reference is written HERE in plain Python from the definition the entry cites (`evidence.published.says`), with
no engine code and nothing copied from the entry's formula. `tests/test_named_indicators_values.py` reads
``REFERENCES_L1`` and ``OTHER_L1`` into its own tables, so every rail there (two seeds at the defaults, other numbers
written at the entry's sites, the census of references) holds each of these exactly as it holds the others.

Not collected by pytest by itself (no ``test_`` prefix): it is a table, and its rails are the values file's.
"""
from __future__ import annotations

import math

NAN = float("nan")
WINDOW = 300          # a running value's restart window, as the formula's text says


def ok(v):
    return v is not None and not (isinstance(v, float) and math.isnan(v))


def col(bars, k):
    return [b[k] for b in bars]


def sma(xs, n):
    out = []
    for i in range(len(xs)):
        w = xs[i - n + 1:i + 1] if i >= n - 1 else []
        out.append(sum(w) / n if len(w) == n and all(ok(v) for v in w) else NAN)
    return out


def ema(xs, n):
    """alpha = 2 / (n + 1), started from the simple average of the first n known values."""
    out, prev, seen = [], None, []
    a = 2.0 / (n + 1)
    for v in xs:
        if not ok(v):
            out.append(NAN if prev is None else prev)
            continue
        if prev is None:
            seen.append(v)
            if len(seen) == n:
                prev = sum(seen) / n
        else:
            prev = prev + a * (v - prev)
        out.append(NAN if prev is None else prev)
    return out


def wilder(xs, n):
    """Wilder's average: the simple mean of the first n known values, then prev + (x - prev) / n."""
    out, prev, seen = [], None, []
    for v in xs:
        if not ok(v):
            out.append(NAN if prev is None else prev)
            continue
        if prev is None:
            seen.append(v)
            if len(seen) == n:
                prev = sum(seen) / n
        else:
            prev = prev + (v - prev) / n
        out.append(NAN if prev is None else prev)
    return out


def wma(xs, n):
    out, denom = [], n * (n + 1) / 2
    for i in range(len(xs)):
        w = xs[i - n + 1:i + 1] if i >= n - 1 else []
        out.append(sum(w[k] * (k + 1) for k in range(n)) / denom if len(w) == n and all(ok(v) for v in w) else NAN)
    return out


def _extreme_of_known(xs, n, pick):
    """The highest / lowest of the last n KNOWN values (a value that is not known is passed over, as Pine's are)."""
    out, kept = [], []
    for i, v in enumerate(xs):
        if ok(v):
            kept.append(v)
            kept = kept[-n:]
        out.append(pick(kept) if i >= n - 1 and kept else NAN)
    return out


def highest(xs, n):
    return _extreme_of_known(xs, n, max)


def lowest(xs, n):
    return _extreme_of_known(xs, n, min)


def back(xs, k):
    return [xs[i - k] if i >= k else NAN for i in range(len(xs))]


def true_range(bars):
    return [NAN] + [max(bars[i]["h"] - bars[i]["l"], abs(bars[i]["h"] - bars[i - 1]["c"]),
                        abs(bars[i]["l"] - bars[i - 1]["c"])) for i in range(1, len(bars))]


def rsi(xs, n):
    gains = [NAN] + [max(xs[i] - xs[i - 1], 0.0) for i in range(1, len(xs))]
    losses = [NAN] + [max(xs[i - 1] - xs[i], 0.0) for i in range(1, len(xs))]
    out = []
    for g, l in zip(wilder(gains, n), wilder(losses, n)):
        out.append(NAN if not (ok(g) and ok(l)) else 100.0 if l == 0 else 100.0 - 100.0 / (1.0 + g / l))
    return out


def stdev_population(xs, n):
    out = []
    for i in range(len(xs)):
        w = xs[i - n + 1:i + 1] if i >= n - 1 else []
        if len(w) != n or not all(ok(v) for v in w):
            out.append(NAN)
            continue
        m = sum(w) / n
        out.append(math.sqrt(sum((v - m) ** 2 for v in w) / n))
    return out


def zip_with(f, *cols):
    return [f(*vs) if all(ok(v) for v in vs) else NAN for vs in zip(*cols)]


def div(a, b):
    return zip_with(lambda x, y: x / y if y else NAN, a, b)


# ── the references ───────────────────────────────────────────────────────────

def vidya(bars, length=14, cmo_length=9):
    """MetaTrader 5's page: VIDYA = price x F x |CMO| + VIDYA[1] x (1 - F x |CMO|), F = 2 / (n + 1), the CMO the
    fraction (up - down) / (up + down) over the CMO length. Carried the way the engine carries a running value: from
    the close 300 bars back, one step per bar."""
    c = col(bars, "c")
    f = 2.0 / (length + 1)

    def cmo(j):
        moves = [c[k] - c[k - 1] for k in range(j - cmo_length + 1, j + 1)]
        up, down = sum(m for m in moves if m > 0), sum(-m for m in moves if m < 0)
        return (up - down) / (up + down)

    out = []
    for i in range(len(bars)):
        if i < WINDOW:
            out.append(NAN)
            continue
        v = c[i - WINDOW]
        for j in range(i - WINDOW + 1, i + 1):
            k = f * abs(cmo(j))
            v = c[j] * k + v * (1 - k)
        out.append(v)
    return out


def _first_stops(bars, length, multiplier):
    a = wilder(true_range(bars), length)
    high_side = zip_with(lambda h, x: h - multiplier * x, highest(col(bars, "h"), length), a)
    low_side = zip_with(lambda l, x: l + multiplier * x, lowest(col(bars, "l"), length), a)
    return high_side, low_side


def chande_kroll_long(bars, length=10, multiplier=1, stop_length=9):
    """stop long = the LOWEST, over q bars, of (the lowest low of p bars + x ATR(p))."""
    return lowest(_first_stops(bars, length, multiplier)[1], stop_length)


def chande_kroll_short(bars, length=10, multiplier=1, stop_length=9):
    """stop short = the HIGHEST, over q bars, of (the highest high of p bars - x ATR(p))."""
    return highest(_first_stops(bars, length, multiplier)[0], stop_length)


def vpci(bars, short=5, long=20):
    """Dormeier: (VWMA(long) - SMA(long)) x (VWMA(short) / SMA(short)) x (SMA(volume, short) / SMA(volume, long))."""
    c, v = col(bars, "c"), col(bars, "v")
    cv = [x * y for x, y in zip(c, v)]

    def vwma(n):
        return div(sma(cv, n), sma(v, n))
    vpc = zip_with(lambda a, b: a - b, vwma(long), sma(c, long))
    vpr = div(vwma(short), sma(c, short))
    vm = div(sma(v, short), sma(v, long))
    return zip_with(lambda a, b, m: a * b * m, vpc, vpr, vm)


def _safezone(bars, length, multiplier, hold, low_side):
    k = "l" if low_side else "h"
    x = col(bars, k)
    stops = [NAN]
    for i in range(1, len(bars)):
        if i < length:
            stops.append(NAN)
            continue
        pens = []
        for j in range(i - length + 1, i + 1):
            moved = (x[j - 1] - x[j]) if low_side else (x[j] - x[j - 1])
            if moved > 0:
                pens.append(moved)
        if not pens:
            stops.append(NAN)
            continue
        avg = sum(pens) / len(pens)                # the NUMBER of penetrations, never the lookback
        stops.append(x[i - 1] - multiplier * avg if low_side else x[i - 1] + multiplier * avg)
    return highest(stops, hold) if low_side else lowest(stops, hold)


def safezone_long(bars, length=10, multiplier=2, hold=5):
    return _safezone(bars, length, multiplier, hold, True)


def safezone_short(bars, length=10, multiplier=2, hold=5):
    return _safezone(bars, length, multiplier, hold, False)


def demarker(bars, length=14):
    h, l = col(bars, "h"), col(bars, "l")
    demax = [NAN] + [h[i] - h[i - 1] if h[i] > h[i - 1] else 0.0 for i in range(1, len(bars))]
    demin = [NAN] + [l[i - 1] - l[i] if l[i] < l[i - 1] else 0.0 for i in range(1, len(bars))]
    a, b = sma(demax, length), sma(demin, length)
    return zip_with(lambda x, y: x / (x + y) if x + y else NAN, a, b)


def qstick(bars, length=10):
    return sma([b["c"] - b["o"] for b in bars], length)


def williams_vix_fix(bars, length=22):
    hc = highest(col(bars, "c"), length)
    return zip_with(lambda top, low: 100.0 * (top - low) / top, hc, col(bars, "l"))


def inverse_fisher_rsi(bars, rsi_length=5, wma_length=9):
    av = wma([0.1 * (r - 50) if ok(r) else NAN for r in rsi(col(bars, "c"), rsi_length)], wma_length)
    return [(math.exp(2 * x) - 1) / (math.exp(2 * x) + 1) if ok(x) else NAN for x in av]


def chaikin_volatility(bars, length=10, roc_length=10):
    e = ema([b["h"] - b["l"] for b in bars], length)
    then = back(e, roc_length)
    return zip_with(lambda now, was: 100.0 * (now - was) / was, e, then)


def accelerator_oscillator(bars, fast=5, slow=34, signal=5):
    mid = [(b["h"] + b["l"]) / 2 for b in bars]
    ao = zip_with(lambda a, b: a - b, sma(mid, fast), sma(mid, slow))
    return zip_with(lambda a, s: a - s, ao, sma(ao, signal))


def zlema(bars, length=30):
    """TA-Lib: lag = the whole part of (n - 1) / 2; EMA(2 x price - price[lag], n)."""
    c = col(bars, "c")
    lag = (length - 1) // 2
    return ema([2 * c[i] - c[i - lag] if i >= lag else NAN for i in range(len(c))], length)


def _rvgi_parts(bars):
    def weighted(xs):
        return [(xs[i] + 2 * xs[i - 1] + 2 * xs[i - 2] + xs[i - 3]) / 6 if i >= 3 else NAN for i in range(len(xs))]
    return weighted([b["c"] - b["o"] for b in bars]), weighted([b["h"] - b["l"] for b in bars])


def rvgi(bars, length=10):
    num, den = _rvgi_parts(bars)
    return div(sma(num, length), sma(den, length))


def relative_volatility_index(bars, stdev_length=10, length=14):
    c = col(bars, "c")
    sd = stdev_population(c, stdev_length)
    up = [NAN] + [(sd[i] if c[i] > c[i - 1] else 0.0) for i in range(1, len(c))]
    down = [NAN] + [(sd[i] if c[i] < c[i - 1] else 0.0) for i in range(1, len(c))]
    u, d = wilder(up, length), wilder(down, length)
    return zip_with(lambda a, b: 100.0 * a / (a + b) if a + b else NAN, u, d)


def r_squared(bars, length=14):
    """StockCharts: 1 - (sum of squared deviations from the least-squares line / sum of squared deviations from the
    average), the line fitted to the close against the bar's place in the window."""
    c = col(bars, "c")
    out = []
    xs = list(range(length))
    mx = sum(xs) / length
    sxx = sum((x - mx) ** 2 for x in xs)
    for i in range(len(c)):
        if i < length - 1:
            out.append(NAN)
            continue
        y = c[i - length + 1:i + 1]
        my = sum(y) / length
        slope = sum((x - mx) * (v - my) for x, v in zip(xs, y)) / sxx
        line = [my + slope * (x - mx) for x in xs]
        ss_res = sum((v - f) ** 2 for v, f in zip(y, line))
        ss_tot = sum((v - my) ** 2 for v in y)
        out.append(1.0 - ss_res / ss_tot if ss_tot else NAN)
    return out


def _prior(bars, k):
    return [bars[i - 1][k] if i >= 1 else NAN for i in range(len(bars))]


def _pivot_parts(bars):
    h, l, c = _prior(bars, "h"), _prior(bars, "l"), _prior(bars, "c")
    p = zip_with(lambda a, b, d: (a + b + d) / 3, h, l, c)
    return p, h, l, c


def _floor(which):
    def ref(bars):
        p, h, l, _c = _pivot_parts(bars)
        f = {"p": lambda p, h, l: p, "r1": lambda p, h, l: 2 * p - l, "s1": lambda p, h, l: 2 * p - h,
             "r2": lambda p, h, l: p + (h - l), "s2": lambda p, h, l: p - (h - l),
             "r3": lambda p, h, l: 2 * p + (h - 2 * l), "s3": lambda p, h, l: 2 * p - (2 * h - l)}[which]
        return zip_with(f, p, h, l)
    return ref


def _fib(which):
    ratio = {"1": 0.382, "2": 0.618, "3": 1.0}

    def ref(bars):
        p, h, l, _c = _pivot_parts(bars)
        if which == "p":
            return p
        sign = 1 if which[0] == "r" else -1
        return zip_with(lambda p, h, l: p + sign * ratio[which[1]] * (h - l), p, h, l)
    return ref


def _woodie(which):
    def ref(bars):
        h, l = _prior(bars, "h"), _prior(bars, "l")
        p = zip_with(lambda a, b, o: (a + b + 2 * o) / 4, h, l, col(bars, "o"))      # THIS bar's open
        f = {"p": lambda p, h, l: p, "r1": lambda p, h, l: 2 * p - l, "s1": lambda p, h, l: 2 * p - h,
             "r2": lambda p, h, l: p + (h - l), "s2": lambda p, h, l: p - (h - l)}[which]
        return zip_with(f, p, h, l)
    return ref


def _camarilla(which):
    divisor = {"1": 12, "2": 6, "3": 4, "4": 2}[which[1]]
    sign = 1 if which[0] == "r" else -1

    def ref(bars):
        _p, h, l, c = _pivot_parts(bars)
        return zip_with(lambda c, h, l: c + sign * (h - l) * 1.1 / divisor, c, h, l)
    return ref


def _demark(which):
    def ref(bars):
        out = [NAN]
        for i in range(1, len(bars)):
            b = bars[i - 1]
            if b["c"] < b["o"]:
                x = b["h"] + 2 * b["l"] + b["c"]
            elif b["c"] > b["o"]:
                x = 2 * b["h"] + b["l"] + b["c"]
            else:
                x = b["h"] + b["l"] + 2 * b["c"]
            out.append({"p": x / 4, "r1": x / 2 - b["l"], "s1": x / 2 - b["h"]}[which])
        return out
    return ref


def _fractal(up):
    def ref(bars, periods=2):
        x = col(bars, "h" if up else "l")
        n = len(x)
        out = []
        for i in range(n):
            if i < periods or i + periods >= n:
                out.append(0.0)                    # not (yet) known to be one: no mark
                continue
            left = all((x[i] >= x[i - k]) if up else (x[i] <= x[i - k]) for k in range(1, periods + 1))
            right = all((x[i] > x[i + k]) if up else (x[i] < x[i + k]) for k in range(1, periods + 1))
            out.append(1.0 if left and right else 0.0)
        return out
    return ref


def _hikkake(up):
    """Chesler: an inside bar (b1 inside b0), then b2 breaking it the false way (bullish: a lower high and lower low);
    confirmed on the first close back through b1's high (low) within three bars of b2."""
    def ref(bars):
        h, l, c = col(bars, "h"), col(bars, "l"), col(bars, "c")
        n = len(bars)
        setup = [False] * n
        for i in range(2, n):
            inside = h[i - 1] < h[i - 2] and l[i - 1] > l[i - 2]
            false_move = (h[i] < h[i - 1] and l[i] < l[i - 1]) if up else (h[i] > h[i - 1] and l[i] > l[i - 1])
            setup[i] = inside and false_move

        def level(i):                          # the inside bar's high (low) of the latest setup in the last 4 bars
            for j in range(i, max(i - 4, -1), -1):
                if setup[j]:
                    return h[j - 1] if up else l[j - 1]
            return NAN

        def since(i):
            for d in range(0, 4):
                if i - d >= 0 and setup[i - d]:
                    return d
            return 4
        out = []
        for i in range(n):
            if i < 1:
                out.append(0.0)
                continue
            now, before = level(i), level(i - 1)
            crossed = (ok(now) and ok(before)
                       and ((c[i] > now and c[i - 1] <= before) if up else (c[i] < now and c[i - 1] >= before)))
            out.append(1.0 if crossed and 1 <= since(i) <= 3 else 0.0)
        return out
    return ref


def linreg_slope(bars, length=14):
    """TA-Lib's LINEARREG_SLOPE: the least-squares slope of the last n closes against their place in the window."""
    c = col(bars, "c")
    out = []
    xs = list(range(length))
    sx, sxx = sum(xs), sum(x * x for x in xs)
    for i in range(len(c)):
        if i < length - 1:
            out.append(NAN)
            continue
        y = c[i - length + 1:i + 1]
        sy, sxy = sum(y), sum(x * v for x, v in zip(xs, y))
        out.append((length * sxy - sx * sy) / (length * sxx - sx * sx))
    return out


def _hikkake(up):
    """Chesler: an inside bar (b1 inside b0), then b2 breaking it the false way (bullish: a lower high and lower low);
    confirmed on the first close back through b1's high (low) within three bars of b2."""
    def ref(bars):
        h, l, c = col(bars, "h"), col(bars, "l"), col(bars, "c")
        n = len(bars)
        setup = [False] * n
        for i in range(2, n):
            inside = h[i - 1] < h[i - 2] and l[i - 1] > l[i - 2]
            false_move = (h[i] < h[i - 1] and l[i] < l[i - 1]) if up else (h[i] > h[i - 1] and l[i] > l[i - 1])
            setup[i] = inside and false_move

        def level(i):                          # the inside bar's high (low) of the latest setup in the last 4 bars
            for j in range(i, max(i - 4, -1), -1):
                if setup[j]:
                    return h[j - 1] if up else l[j - 1]
            return NAN

        def since(i):
            for d in range(0, 4):
                if i - d >= 0 and setup[i - d]:
                    return d
            return 4
        out = []
        for i in range(n):
            if i < 1:
                out.append(0.0)
                continue
            now, before = level(i), level(i - 1)
            crossed = (ok(now) and ok(before)
                       and ((c[i] > now and c[i - 1] <= before) if up else (c[i] < now and c[i - 1] >= before)))
            out.append(1.0 if crossed and 1 <= since(i) <= 3 else 0.0)
        return out
    return ref


def klinger(bars, fast=34, slow=55):
    """Klinger as TradingView's help prints it: trend +1 when H + L + C rises, else -1; cm carries dm while the trend
    holds and restarts at dm[1] + dm when it turns; VF = V x 2 x (dm / cm - 1) x T x 100; KVO = EMA34 - EMA55 of VF.
    cm is carried the way the engine carries a running value: from dm 300 bars back."""
    h, l, c, v = col(bars, "h"), col(bars, "l"), col(bars, "c"), col(bars, "v")
    n = len(bars)
    trend = [NAN] + [1.0 if h[i] + l[i] + c[i] > h[i - 1] + l[i - 1] + c[i - 1] else -1.0 for i in range(1, n)]
    dm = [h[i] - l[i] for i in range(n)]
    vf = []
    for i in range(n):
        if i < WINDOW or i < 2:
            vf.append(NAN)
            continue
        cm = dm[i - WINDOW]
        for j in range(i - WINDOW + 1, i + 1):
            same = j >= 2 and trend[j] == trend[j - 1]
            cm = (cm if same else dm[j - 1]) + dm[j]
        vf.append(v[i] * (2 * (dm[i] / cm - 1)) * trend[i] * 100)
    return zip_with(lambda a, b: a - b, ema(vf, fast), ema(vf, slow))


def linreg_slope(bars, length=14):
    """TA-Lib's LINEARREG_SLOPE: the least-squares slope of the last n closes against their place in the window."""
    c = col(bars, "c")
    out = []
    xs = list(range(length))
    sx, sxx = sum(xs), sum(x * x for x in xs)
    for i in range(len(c)):
        if i < length - 1:
            out.append(NAN)
            continue
        y = c[i - length + 1:i + 1]
        sy, sxy = sum(y), sum(x * v for x, v in zip(xs, y))
        out.append((length * sxy - sx * sy) / (length * sxx - sx * sx))
    return out


def _ribbon(lengths):
    def one(i, d):
        return lambda bars, **lengths_: ema(col(bars, "c"), lengths_.get(f"len{i}", d))
    return {f"ema{i}": one(i, d) for i, d in enumerate(lengths, 1)}


REFERENCES_L1 = {
    "variable_index_dynamic_average": {"vidya": vidya},
    "chande_kroll_stop": {"stop_long": chande_kroll_long, "stop_short": chande_kroll_short},
    "volume_price_confirmation_indicator": {"vpci": vpci},
    "elder_safezone_stop": {"long": safezone_long, "short": safezone_short},
    "demarker": {"dem": demarker},
    "qstick": {"qstick": qstick},
    "williams_vix_fix": {"wvf": williams_vix_fix},
    "inverse_fisher_rsi": {"ifish": inverse_fisher_rsi},
    "chaikin_volatility": {"cv": chaikin_volatility},
    "accelerator_oscillator": {"ac": accelerator_oscillator},
    "zero_lag_exponential_moving_average": {"zlema": zlema},
    "relative_vigor_index": {"rvgi": rvgi},
    "relative_volatility_index": {"rvi": relative_volatility_index},
    "linear_regression_r_squared": {"r2": r_squared},
    "floor_pivot_points": {k: _floor(k) for k in ("p", "r1", "s1", "r2", "s2", "r3", "s3")},
    "woodie_pivot_points": {k: _woodie(k) for k in ("p", "r1", "s1", "r2", "s2")},
    "camarilla_pivot_points": {k: _camarilla(k) for k in ("r1", "r2", "r3", "r4", "s1", "s2", "s3", "s4")},
    "fibonacci_pivot_points": {k: _fib(k) for k in ("r1", "r2", "r3", "s1", "s2", "s3")},
    "demark_pivot_points": {k: _demark(k) for k in ("p", "r1", "s1")},
    "williams_fractals": {"up": _fractal(True), "down": _fractal(False)},
    "hikkake_pattern": {"bullish": _hikkake(True), "bearish": _hikkake(False)},
    "linear_regression_slope": {"slope": linreg_slope},
}

#: other numbers for each setting, written at the entry's sites by the values file's second rail
OTHER_L1 = {
    "variable_index_dynamic_average": {"length": 20, "cmo_length": 14},
    "chande_kroll_stop": {"length": 14, "multiplier": 1.5, "stop_length": 5},
    "volume_price_confirmation_indicator": {"short": 7, "long": 30},
    "elder_safezone_stop": {"length": 14, "multiplier": 2.5, "hold": 3},
    "demarker": {"length": 9},
    "qstick": {"length": 20},
    "williams_vix_fix": {"length": 30},
    "inverse_fisher_rsi": {"rsi_length": 9, "wma_length": 5},
    "chaikin_volatility": {"length": 12, "roc_length": 8},
    "accelerator_oscillator": {"fast": 4, "slow": 28, "signal": 6},
    "zero_lag_exponential_moving_average": {"length": 21},
    "relative_vigor_index": {"length": 14},
    "relative_volatility_index": {"stdev_length": 14, "length": 10},
    "linear_regression_r_squared": {"length": 20},
    "floor_pivot_points": {}, "woodie_pivot_points": {}, "camarilla_pivot_points": {},
    "fibonacci_pivot_points": {}, "demark_pivot_points": {},
    "williams_fractals": {"periods": 3},
    "hikkake_pattern": {},
    "linear_regression_slope": {"length": 20},
}
