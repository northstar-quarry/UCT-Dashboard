"""The load harness (tools/load/member_load.py) loads THIS machine only, unless a host is named; production never.

A load test against production would be 500 simulated members on the members' own site. These rails hold the one
function every target passes (`check_target`: `run` checks --target, --bars-target and --stream-target through it) and
the data-root guard `seed` / `serve-local` use (`check_data_dir`), plus the CLI's exit code on a refusal.
"""
import os

import pytest

from tools.load import member_load as ml


@pytest.mark.parametrize("url", [
    "http://127.0.0.1:8000",
    "http://localhost:8000/",
    "http://[::1]:8000",
    "https://LOCALHOST.:8443",
])
def test_this_machine_is_allowed(url):
    assert ml.check_target(url) == url


@pytest.mark.parametrize("url", [
    "https://uctintelligence.com",
    "https://www.uctintelligence.com",
    "https://UCTintelligence.com.",
    "https://web-production-1234.up.railway.app",
    "http://web.railway.internal:8080",
    "https://localhost.uctintelligence.com",
])
def test_production_is_refused_even_when_named(url):
    host = ml.urlsplit(url).hostname
    with pytest.raises(ml.TargetRefused, match="production"):
        ml.check_target(url, allow_hosts=[host, "uctintelligence.com", "up.railway.app"])


@pytest.mark.parametrize("url", [
    "https://staging.example.net",
    "http://10.0.0.5:8000",
    "http://127.0.0.1.nip.io:8000",
    "http://localhost@staging.example.net",          # credentials trick: the host is staging.example.net
])
def test_another_host_needs_allow_host(url):
    with pytest.raises(ml.TargetRefused):
        ml.check_target(url)


def test_allow_host_admits_only_the_named_host():
    assert ml.check_target("https://staging.example.net/x", allow_hosts=["staging.example.net"])
    with pytest.raises(ml.TargetRefused):
        ml.check_target("https://other.example.net", allow_hosts=["staging.example.net"])


@pytest.mark.parametrize("url", ["ftp://127.0.0.1/", "file:///etc/passwd", "127.0.0.1:8000", "http://user:pw@127.0.0.1:8000"])
def test_odd_urls_are_refused(url):
    with pytest.raises(ml.TargetRefused):
        ml.check_target(url)


def test_run_refuses_production_before_any_request(tmp_path, capsys):
    tokens = tmp_path / "t.json"
    tokens.write_text('{"tokens": ["' + "x" * 64 + '"]}')
    syms = tmp_path / "s.txt"
    syms.write_text("AAPL,MSFT,NVDA,AMZN")
    rc = ml.main(["run", "--target", "https://uctintelligence.com", "--allow-host", "uctintelligence.com",
                  "--tokens", str(tokens), "--symbols", str(syms), "--out", str(tmp_path / "o.json")])
    assert rc == 2
    assert "production" in capsys.readouterr().err
    assert not (tmp_path / "o.json").exists()


def test_a_production_bars_target_is_refused_too(tmp_path):
    tokens = tmp_path / "t.json"
    tokens.write_text('{"tokens": ["' + "x" * 64 + '"]}')
    syms = tmp_path / "s.txt"
    syms.write_text("AAPL,MSFT,NVDA,AMZN")
    rc = ml.main(["run", "--target", "http://127.0.0.1:9", "--bars-target", "https://bars.up.railway.app",
                  "--tokens", str(tokens), "--symbols", str(syms), "--out", str(tmp_path / "o.json")])
    assert rc == 2


@pytest.mark.parametrize("p", ["C:/data", "C:/data/auth.db", "/data/auth.db"])
def test_production_data_roots_are_refused(p):
    with pytest.raises(ml.TargetRefused):
        ml.check_data_dir(p)


def test_a_scratch_data_dir_is_allowed(tmp_path):
    assert ml.check_data_dir(tmp_path / "data") == (tmp_path / "data").resolve()


def test_the_backend_inherits_no_secret_from_the_shell(tmp_path, monkeypatch):
    monkeypatch.setenv("SUNDAY_SCAN_WEBHOOK_URL", "https://discord.example/hook")
    monkeypatch.setenv("DATA_SYNC_ACCESS_KEY", "k")
    monkeypatch.setenv("MASSIVE_API_KEY", "k")
    env = ml.serve_env(tmp_path)
    assert set(env) <= set(ml.ENV_PASSTHROUGH) | set(ml.LOCAL_ENV) | {"DATA_DIR", "AUTH_DB_PATH"}


def test_the_backend_never_gets_the_vendor_socket_opt_in(tmp_path):
    with pytest.raises(ml.TargetRefused):
        ml.serve_env(tmp_path, ["ALLOW_LOCAL_VENDOR_SOCKETS=1"])
    env = ml.serve_env(tmp_path)
    assert "ALLOW_LOCAL_VENDOR_SOCKETS" not in env
    assert env["LOCAL_LIGHT_MODE"] == "1"
    # no outbound HTTP: every proxy-honouring client is sent to a closed local port
    assert env["HTTPS_PROXY"].startswith("http://127.0.0.1:") and env["HTTP_PROXY"].startswith("http://127.0.0.1:")
    assert env["DATA_DIR"] == str(tmp_path)


# ── STAGING (2026-12-09, capacity-500): a Railway STAGING environment may be loaded; production's domains never ──

# Production's real Railway service domains (railway status --json, 2026-12-09): refused even when named.
PRODUCTION_RAILWAY = ["web-production-05cb6.up.railway.app", "bars-api-production-1052.up.railway.app",
                      "stream-edge-production.up.railway.app", "web-front-production-2fbe6602.up.railway.app"]


@pytest.mark.parametrize("host", PRODUCTION_RAILWAY)
def test_productions_railway_domains_are_refused_even_when_named(host):
    with pytest.raises(ml.TargetRefused, match="production"):
        ml.check_target(f"https://{host}/api/health", allow_hosts=[host])


@pytest.mark.parametrize("host", ["web-staging.up.railway.app", "bars-api-staging-9f2c.up.railway.app",
                                  "stream-edge-staging.up.railway.app"])
def test_a_named_staging_railway_host_is_allowed(host):
    assert ml.check_target(f"https://{host}/x", allow_hosts=[host]) == f"https://{host}/x"


@pytest.mark.parametrize("host,allow", [
    ("web-staging.up.railway.app", []),                                   # not named
    ("web-staging.up.railway.app", ["bars-api-staging.up.railway.app"]),  # another host named
    ("web-staging.up.railway.app", ["up.railway.app"]),                   # a parent named is not the host
    ("web-qa.up.railway.app", ["web-qa.up.railway.app"]),                 # named, but its label says no staging
    ("web-staging-production.up.railway.app", ["web-staging-production.up.railway.app"]),
    ("prod-staging.up.railway.app", ["prod-staging.up.railway.app"]),
    ("web.staging.up.railway.app", ["web.staging.up.railway.app"]),       # staging is not in the FIRST label
    ("web-staging.railway.internal", ["web-staging.railway.internal"]),   # the private network: never
])
def test_a_railway_host_that_is_not_a_named_staging_host_is_refused(host, allow):
    with pytest.raises(ml.TargetRefused):
        ml.check_target(f"https://{host}", allow_hosts=allow)


def test_run_loads_a_named_staging_target_but_refuses_a_production_stream_target(tmp_path):
    tokens = tmp_path / "t.json"
    tokens.write_text('{"tokens": ["' + "x" * 64 + '"]}')
    syms = tmp_path / "s.txt"
    syms.write_text("AAPL,MSFT,NVDA,AMZN")
    rc = ml.main(["run", "--target", "https://web-staging.up.railway.app", "--allow-host", "web-staging.up.railway.app",
                  "--stream-target", "https://stream-edge-production.up.railway.app",
                  "--allow-host", "stream-edge-production.up.railway.app", "--steps", "1",
                  "--tokens", str(tokens), "--symbols", str(syms), "--out", str(tmp_path / "o.json")])
    assert rc == 2
    assert not (tmp_path / "o.json").exists()


@pytest.mark.parametrize("env", [None, "", "production", "prod-staging", "qa"])
def test_seed_staging_is_refused_outside_a_staging_environment(monkeypatch, tmp_path, env):
    if env is None:
        monkeypatch.delenv("RAILWAY_ENVIRONMENT_NAME", raising=False)
    else:
        monkeypatch.setenv("RAILWAY_ENVIRONMENT_NAME", env)
    with pytest.raises(ml.TargetRefused, match="STAGING"):
        ml.check_data_dir(tmp_path / "auth.db", staging=True)


@pytest.mark.skipif(os.name == "nt", reason="on Windows /data resolves to C:/data, production's root on this PC")
def test_seed_staging_allows_the_staging_containers_own_volume(monkeypatch):
    monkeypatch.setenv("RAILWAY_ENVIRONMENT_NAME", "staging")
    assert str(ml.check_data_dir("/data/auth.db", staging=True)).replace("\\", "/").endswith("/data/auth.db")
    monkeypatch.setenv("RAILWAY_ENVIRONMENT_NAME", "production")
    with pytest.raises(ml.TargetRefused):
        ml.check_data_dir("/data/auth.db", staging=True)


def test_seed_staging_never_allows_the_production_pcs_data(monkeypatch):
    monkeypatch.setenv("RAILWAY_ENVIRONMENT_NAME", "staging")
    for p in ("C:/data", "C:/data/auth.db"):
        with pytest.raises(ml.TargetRefused):
            ml.check_data_dir(p, staging=True)
    with pytest.raises(ml.TargetRefused):
        ml.check_data_dir("/data/auth.db")          # without --staging: refused wherever it runs
