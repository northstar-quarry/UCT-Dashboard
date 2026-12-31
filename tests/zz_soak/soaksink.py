"""soaksink.py <port>: where the uploads go (PUT, encrypted, at most 25 MB/s, like the bucket) and where the push goes (POST, plain, answered after 0.15 s)."""
import asyncio, json, ssl, sys, time
port = int(sys.argv[1]); got = {'put': [], 'post': []}
async def serve_one(r, w, slow):
    try:
        while True:
            head = await r.readuntil(b'\r\n\r\n'); line = head.split(b'\r\n', 1)[0].decode(); n = 0
            for h in head.split(b'\r\n'):
                if h.lower().startswith(b'content-length:'): n = int(h.split(b':')[1])
            t = time.time(); left = n
            while left:
                b = await r.read(min(left, 262144))
                if not b: return
                left -= len(b)
                if slow and n > 1_000_000:
                    ahead = (n - left) / 25e6 - (time.time() - t)
                    if ahead > 0.002: await asyncio.sleep(ahead)
            if not slow: await asyncio.sleep(0.15)
            got['put' if slow else 'post'].append((round(t, 2), n, round(time.time() - t, 2)))
            body = b'{"ok":true}'
            w.write(b'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ' + str(len(body)).encode() + b'\r\n\r\n' + body); await w.drain()
    except Exception: pass
    finally: w.close()
async def main():
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); ctx.load_cert_chain('cert.pem', 'key.pem')
    a = await asyncio.start_server(lambda r, w: serve_one(r, w, True), '127.0.0.1', port, ssl=ctx, limit=1 << 20)
    b = await asyncio.start_server(lambda r, w: serve_one(r, w, False), '127.0.0.1', port + 1, limit=1 << 20)
    print('ready', flush=True)
    while True:
        await asyncio.sleep(2); json.dump(got, open('sink.json', 'w'))
asyncio.run(main())
