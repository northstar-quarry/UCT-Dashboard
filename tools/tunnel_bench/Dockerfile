# Tunnel-hop bench (zero-network item 3): BENCH ONLY, deployed into a throwaway Railway project by
# tools/tunnel_bench/bench.py, never into production. No secrets.
FROM python:3.12-slim
ADD https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 /usr/local/bin/cloudflared
RUN chmod +x /usr/local/bin/cloudflared && cloudflared --version
COPY tools/tunnel_bench/server.py tools/tunnel_bench/probe.py tools/tunnel_bench/run.sh /bench/
RUN chmod +x /bench/run.sh
CMD ["/bench/run.sh"]
