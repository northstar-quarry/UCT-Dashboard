"""Made-up daily bars for the coin tests: seven days a week, no vendor data in the repo."""
import datetime as dt
import math
import random


def days(n=700, seed=1, price=400.0, scale=1.0, last=None):
    """`n` UTC days up to `last` (default: today, which is still trading): trends, bases and pullbacks."""
    rng = random.Random(seed)
    last = last or dt.datetime.now(dt.timezone.utc).date()
    out, c = [], price
    for i in range(n):
        o = c
        drift = 0.012 * math.sin(i / 37.0 + seed) + 0.006 * math.sin(i / 11.0)
        c = max(price / 2, min(price * 4, o * math.exp(drift * 0.6 + rng.gauss(0, 0.018))))
        hi, lo = max(o, c) * (1 + abs(rng.gauss(0, 0.009))), min(o, c) * (1 - abs(rng.gauss(0, 0.009)))
        t = int((last - dt.timedelta(days=n - 1 - i)).strftime("%Y%m%d"))
        out.append({"t": t, "o": o * scale, "h": hi * scale, "l": lo * scale, "c": c * scale,
                    "v": 1e7 * (1 + rng.random() + 12 * abs(c / o - 1)) / scale})
    return out
