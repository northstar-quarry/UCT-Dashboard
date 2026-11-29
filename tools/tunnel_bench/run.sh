#!/bin/sh
# Tunnel-hop bench (BENCH ONLY): the server on $PORT (Railway's public domain reaches it) and cloudflared in QUICK-tunnel
# mode (no account, no token) pointing at the same server, restarted whenever it exits. The tunnel's URL is logged and
# written to /tmp/tunnel_url (GET /bench/stats reads it).
PORT="${PORT:-8080}"
python /bench/server.py &
SERVER=$!
while kill -0 "$SERVER" 2>/dev/null; do
  : > /tmp/cf.log
  cloudflared tunnel --no-autoupdate --url "http://127.0.0.1:${PORT}" > /tmp/cf.log 2>&1 &
  CF=$!
  for i in $(seq 1 60); do
    URL=$(grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' /tmp/cf.log | head -1)
    [ -n "$URL" ] && break
    sleep 1
  done
  echo "$URL" > /tmp/tunnel_url
  echo "[tunnel-bench] tunnel up $(date -u +%H:%M:%S) $URL"
  wait "$CF"
  echo "[tunnel-bench] cloudflared exited $(date -u +%H:%M:%S); restarting"
  sleep 1
done
