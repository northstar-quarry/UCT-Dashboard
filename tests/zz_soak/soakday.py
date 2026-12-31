"""soakday.py <repo> <out> <seqs> <day> <offset minutes>: the day so far as the price server would have published it: 16,000 tickers, about 2,330 of them with a bar in a minute, 2,850 day rows that changed."""
import os, random, sys, time, multiprocessing as mp
from datetime import timedelta, timezone
repo, out, seqs, day, off = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5])
sys.path.insert(0, repo)
from api.services import minute_frames as mf
mf._et = lambda: timezone(timedelta(minutes=off))
NAMES = ['ZZ' + ''.join(chr(65 + (i // 26 ** k) % 26) for k in range(3)) for i in range(16000)]
def row(rnd, base):
    o = round(base * (1 + rnd.random() * 0.01), rnd.choice((2, 2, 2, 3, 4))); c = round(o * (1 + (rnd.random() - .5) * 0.004), 2)
    return (o, max(o, c) + 0.05, min(o, c) - 0.05, c, float(rnd.randrange(1, 90000)))
def some(a):
    lo, hi = a; out_ = []
    for seq in range(lo, hi):
        rnd = random.Random(seq); n = 2330; w = {}
        while len(w) < n: w[NAMES[int(16000 * rnd.random() ** 2.2)]] = 1
        rows = {s: (*[round(x, 4) for x in row(rnd, 20 + hash_(s) % 300)], float(100000 + seq * 1000 + rnd.randrange(999))) for s in w}
        d = {}
        if seq >= 330:
            while len(d) < 2850: d[NAMES[int(16000 * rnd.random() ** 1.5)]] = 1
            d = {s: (*[round(x, 4) for x in row(rnd, 20 + hash_(s) % 300)], round(20 + hash_(s) % 300 + 0.5, 2)) for s in d}
        m = mf.minute_of_seq(day, seq)
        out_.append(mf.encode_frame(day=day, seq=seq, prev_seq=seq - 1 if seq else mf.NO_SEQ, epoch=1, minute=m, blocks=[(m, mf.KIND_ONTIME, rows)], with_av=True, complete=True, daily=d or None))
    return out_
def hash_(s): return sum(ord(c) * (7 ** i) for i, c in enumerate(s))
if __name__ == '__main__':
    t = time.time(); step = 25; jobs = [(a, min(seqs, a + step)) for a in range(0, seqs, step)]
    w = mf.TodayWriter(day=day, epoch=1); k = 0
    with mp.get_context('fork' if sys.platform != 'win32' else 'spawn').Pool(4) as p:
        for fr in p.imap(some, jobs):
            for f in fr: w.add(f, k); k += 1
    b = w.snapshot(); open(out, 'wb').write(b)
    print('day: %d frames, %.1f MB on the wire, made in %.0f s' % (k, len(b) / 1e6, time.time() - t), flush=True)
