"""A fake bars worker for the /api/bars-history proxy rails: an httpx-style AsyncClient whose `.stream("GET", ...)`
answers `body` (raw bytes, as `aiter_raw` hands them on), with the given headers. Records every call."""
from __future__ import annotations

import gzip as _gzip


class _Resp:
    def __init__(self, status, headers, body):
        self.status_code = status
        self.headers = headers
        self._body = body

    async def aiter_raw(self):
        yield self._body


class _Stream:
    def __init__(self, resp):
        self.resp = resp

    async def __aenter__(self):
        return self.resp

    async def __aexit__(self, *exc):
        return False


class FakeWorker:
    def __init__(self, content: bytes, cache_control: str, *, gzipped: bool = False, status: int = 200,
                 server_timing: str = 'bars;desc="history-read";dur=5000'):
        headers = {"content-type": "application/json", "cache-control": cache_control, "server-timing": server_timing}
        body = content
        if gzipped:
            body = _gzip.compress(content, mtime=0)
            headers["content-encoding"] = "gzip"
            headers["content-length"] = str(len(body))
        self.resp = _Resp(status, headers, body)
        self.calls = []

    def stream(self, method, url, params=None, headers=None):
        self.calls.append({"method": method, "url": url, "params": params, "headers": headers})
        return _Stream(self.resp)


class BrokenWorker:
    def stream(self, *a, **k):
        raise Exception("worker unreachable")
