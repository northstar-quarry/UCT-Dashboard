"""Tunnel-hop bench (zero-network item 3, 2026-11-29). BENCH ONLY, never production.

  python tools/tunnel_bench/bench.py --probe-n 150 [--keep-min 25]

  T1  a NEW private Railway project `uct-tunnel-<ts>` (one environment); its id goes to TUNNEL_ID_FILE at once
  T2  one service `tunnel-bench` from branch bench/tunnel-hop (tools/tunnel_bench/Dockerfile), production's region
      (read-only from production's bars-api deployment), 1 vCPU / 1 GB, a Railway public domain, no secrets
  T3  waits for the deploy and the quick tunnel's URL (GET /bench/stats on the public domain)
  T4  from THIS machine: (A) the Railway public domain and (B) the tunnel URL, `--probe-n` spaced GETs of /ok each,
      reused connection and fresh connections; cloudflared CPU / RSS before and after
  T5  failure: POST /bench/kill-tunnel, then probe (B) every 250 ms until it answers again (and with which URL)
  T6  writes the URLs to OUT/tunnel-urls.json and waits `--keep-min` minutes (the GitHub-runner vantage runs then)
  T7  ALWAYS deletes the project (also on error / Ctrl-C) and confirms it is gone

Every mutation goes through `mut()`, which refuses anything naming the production project or environment, and the
production project is snapshot-checked after each step (the capacity bench's guard, capacity_bench.sh).
"""
from __future__ import annotations

import argparse
import http.client
import json
import os
import ssl
import statistics
import sys
import time
import urllib.request

PROD_PROJECT = "d6574d0b-7973-4ece-b35c-65c0ad4c453d"      # READ ONLY here
PROD_ENV = "4c2149a7-d7bd-4bf9-9a4c-a879a5800067"          # READ ONLY here
WORKSPACE = "97438902-177c-4287-ab64-996cf2d026fa"
NAME = "uct-tunnel-%s" % time.strftime("%Y%m%d-%H%M%S")
ENV_NAME = "tunnel-bench"
REPO = "northstar-quarry/UCT-Dashboard"
BRANCH = "bench/tunnel-hop"
OUT = "C:/uct-runs/zero-network-20261128/bench-results"
TUNNEL_ID_FILE = os.path.join(OUT, "tunnel-project-id.txt")
state = {"project": None, "env": None, "svc": None}
PROD0 = None


def say(m):
    print("[%s] %s" % (time.strftime("%H:%M:%S"), m), flush=True)


def token():
    return json.load(open(os.path.expanduser("~/.railway/config.json")))["user"]["accessToken"]


def gql(q, v=None):
    req = urllib.request.Request("https://backboard.railway.com/graphql/v2",
                                 data=json.dumps({"query": q, "variables": v or {}}).encode(),
                                 headers={"Authorization": "Bearer " + token(), "Content-Type": "application/json",
                                          "User-Agent": "tunnel-bench"})
    out = json.load(urllib.request.urlopen(req, timeout=60))
    if out.get("errors"):
        raise RuntimeError("GraphQL: %s" % out["errors"])
    return out["data"]


def mut(q, v=None):
    assert q.lstrip().startswith("mutation")
    blob = json.dumps(v or {}) + q
    if PROD_PROJECT in blob or PROD_ENV in blob:
        raise SystemExit("REFUSED: a mutation named the production project/environment")
    if state["project"] is None and "projectCreate" not in q:
        raise SystemExit("REFUSED: a mutation before the bench project exists")
    return gql(q, v)


def prod_snapshot():
    d = gql("""query($p:String!){project(id:$p){environments{edges{node{id name serviceInstances{edges{node{serviceId serviceName}}}}}}
      services{edges{node{id name}}}}}""", {"p": PROD_PROJECT})["project"]
    envs = {e["node"]["name"]: e["node"] for e in d["environments"]["edges"]}
    p = envs["production"]
    assert p["id"] == PROD_ENV
    return (sorted((s["node"]["serviceName"], s["node"]["serviceId"]) for s in p["serviceInstances"]["edges"]),
            sorted(s["node"]["name"] for s in d["services"]["edges"]), sorted(envs))


def check_prod(step):
    if prod_snapshot() != PROD0:
        raise SystemExit("ABORT at %s: the production project CHANGED. A human must inspect it." % step)
    say("production unchanged after %s" % step)


def prod_region():
    d = gql("""query($p:String!){project(id:$p){services{edges{node{id name}}}}}""", {"p": PROD_PROJECT})
    sid = {e["node"]["name"]: e["node"]["id"] for e in d["project"]["services"]["edges"]}["bars-api"]
    d = gql("""query($s:String!){deployments(first:1,input:{serviceId:$s,status:{in:[SUCCESS]}}){edges{node{meta}}}}""",
            {"s": sid})
    cfg = d["deployments"]["edges"][0]["node"]["meta"]["serviceManifest"]["deploy"]["multiRegionConfig"]
    return next(iter(cfg))


# -- the probe (probe.py: shared with the remote-region client) --------------------------------------------------
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from probe import probe, summarize  # noqa: E402


def stats(public):
    with urllib.request.urlopen(urllib.request.Request(public + "/bench/stats", headers={"User-Agent": "tunnel-bench"}),
                                timeout=15) as r:
        return json.load(r)


def main():
    global PROD0
    ap = argparse.ArgumentParser()
    ap.add_argument("--probe-n", type=int, default=150)
    ap.add_argument("--keep-min", type=float, default=25.0)
    ap.add_argument("--client-region", default="us-west2",
                    help="a second service in ANOTHER region probes A and B from there (the second vantage)")
    a = ap.parse_args()
    os.makedirs(OUT, exist_ok=True)
    results = {"started": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
    PROD0 = prod_snapshot()
    region = prod_region()
    say("production snapshot taken; production bars-api region %s" % region)
    try:
        d = mut("mutation($i:ProjectCreateInput!){projectCreate(input:$i){id}}",
                {"i": {"name": NAME, "workspaceId": WORKSPACE, "defaultEnvironmentName": ENV_NAME, "isPublic": False,
                       "prDeploys": False, "description": "tunnel-hop bench (no secrets); deleted by tools/tunnel_bench/bench.py"}})
        state["project"] = d["projectCreate"]["id"]
        if state["project"] == PROD_PROJECT:
            raise SystemExit("ABORT: projectCreate answered the production id")
        open(TUNNEL_ID_FILE, "w").write("%s %s\n" % (NAME, state["project"]))
        say("T1 bench project %s %s (delete by hand if this dies)" % (NAME, state["project"]))
        envs = gql("""query($p:String!){project(id:$p){environments{edges{node{id name}}}}}""",
                   {"p": state["project"]})["project"]["environments"]["edges"]
        state["env"] = envs[0]["node"]["id"]
        assert state["env"] != PROD_ENV
        check_prod("T1")
        d = mut("mutation($i:ServiceCreateInput!){serviceCreate(input:$i){id}}",
                {"i": {"projectId": state["project"], "environmentId": state["env"], "name": "tunnel-bench"}})
        sid = state["svc"] = d["serviceCreate"]["id"]
        mut("mutation($i:VariableCollectionUpsertInput!){variableCollectionUpsert(input:$i)}",
            {"i": {"projectId": state["project"], "environmentId": state["env"], "serviceId": sid,
                   "variables": {"PORT": "8080", "RAILWAY_DOCKERFILE_PATH": "tools/tunnel_bench/Dockerfile"},
                   "skipDeploys": True}})
        mut("""mutation($e:String!,$s:String!,$i:ServiceInstanceUpdateInput!){serviceInstanceUpdate(environmentId:$e, serviceId:$s, input:$i)}""",
            {"e": state["env"], "s": sid, "i": {"healthcheckPath": "/bench/health", "healthcheckTimeout": 300,
                                                "restartPolicyType": "ON_FAILURE", "sleepApplication": False,
                                                "multiRegionConfig": {region: {"numReplicas": 1}}}})
        mut("mutation($i:ServiceInstanceLimitsUpdateInput!){serviceInstanceLimitsUpdate(input:$i)}",
            {"i": {"environmentId": state["env"], "serviceId": sid, "vCPUs": 1, "memoryGB": 1}})
        dom = mut("mutation($i:ServiceDomainCreateInput!){serviceDomainCreate(input:$i){domain}}",
                  {"i": {"environmentId": state["env"], "serviceId": sid, "targetPort": 8080}})["serviceDomainCreate"]["domain"]
        public = "https://" + dom
        mut("mutation($i:String!,$c:ServiceConnectInput!){serviceConnect(id:$i, input:$c){id}}",
            {"i": sid, "c": {"repo": REPO, "branch": BRANCH}})
        say("T2 service tunnel-bench, region %s, public %s" % (region, public))
        check_prod("T2")
        t_end = time.time() + 1200
        tunnel = None
        while time.time() < t_end:
            try:
                s = stats(public)
                if s.get("tunnel_url"):
                    tunnel = s["tunnel_url"]
                    break
            except Exception:  # noqa: BLE001
                pass
            time.sleep(10)
        if not tunnel:
            raise SystemExit("ABORT: no tunnel URL within 20 min")
        say("T3 tunnel %s" % tunnel)
        time.sleep(20)                                       # let the tunnel's edge connections settle
        results["region"], results["public"], results["tunnel"] = region, public, tunnel
        results["stats_before"] = stats(public)
        for name, url in (("A_railway", public), ("B_tunnel", tunnel)):
            for mode in ("reused", "fresh"):
                rows = probe(url, a.probe_n, fresh=(mode == "fresh"))
                results["%s_%s" % (name, mode)] = summarize(rows)
                say("T4 %s %s %s" % (name, mode, json.dumps(results["%s_%s" % (name, mode)])))
        results["stats_after"] = stats(public)
        # the second vantage: the same image in another region, asked to probe A and B from inside it
        if a.client_region:
            d = mut("mutation($i:ServiceCreateInput!){serviceCreate(input:$i){id}}",
                    {"i": {"projectId": state["project"], "environmentId": state["env"], "name": "probe-client"}})
            cid = d["serviceCreate"]["id"]
            mut("mutation($i:VariableCollectionUpsertInput!){variableCollectionUpsert(input:$i)}",
                {"i": {"projectId": state["project"], "environmentId": state["env"], "serviceId": cid,
                       "variables": {"PORT": "8080", "RAILWAY_DOCKERFILE_PATH": "tools/tunnel_bench/Dockerfile"},
                       "skipDeploys": True}})
            mut("""mutation($e:String!,$s:String!,$i:ServiceInstanceUpdateInput!){serviceInstanceUpdate(environmentId:$e, serviceId:$s, input:$i)}""",
                {"e": state["env"], "s": cid, "i": {"healthcheckPath": "/bench/health", "healthcheckTimeout": 300,
                                                    "restartPolicyType": "ON_FAILURE", "sleepApplication": False,
                                                    "multiRegionConfig": {a.client_region: {"numReplicas": 1}}}})
            mut("mutation($i:ServiceInstanceLimitsUpdateInput!){serviceInstanceLimitsUpdate(input:$i)}",
                {"i": {"environmentId": state["env"], "serviceId": cid, "vCPUs": 1, "memoryGB": 1}})
            cdom = mut("mutation($i:ServiceDomainCreateInput!){serviceDomainCreate(input:$i){domain}}",
                       {"i": {"environmentId": state["env"], "serviceId": cid, "targetPort": 8080}})["serviceDomainCreate"]["domain"]
            mut("mutation($i:String!,$c:ServiceConnectInput!){serviceConnect(id:$i, input:$c){id}}",
                {"i": cid, "c": {"repo": REPO, "branch": BRANCH}})
            check_prod("client service")
            client = "https://" + cdom
            t_end = time.time() + 1200
            while time.time() < t_end:
                try:
                    if stats(client).get("now"):
                        break
                except Exception:  # noqa: BLE001
                    pass
                time.sleep(10)
            say("client %s up in %s" % (client, a.client_region))
            from urllib.parse import quote
            for name, url in (("A_railway", public), ("B_tunnel", tunnel)):
                for mode in ("reused", "fresh"):
                    q = "%s/bench/probe?url=%s&n=%d&mode=%s" % (client, quote(url, safe=""), a.probe_n, mode)
                    with urllib.request.urlopen(urllib.request.Request(q, headers={"User-Agent": "tunnel-bench"}),
                                                timeout=290) as r:
                        res = json.load(r)
                    results["client_%s_%s_%s" % (a.client_region, name, mode)] = res
                    say("T4c %s %s %s %s" % (a.client_region, name, mode, json.dumps(res)))
            results["stats_after_client"] = stats(public)
        # T5: kill cloudflared, then how long until a request through a tunnel answers again
        killed = urllib.request.urlopen(urllib.request.Request(public + "/bench/kill-tunnel", data=b"", method="POST",
                                                               headers={"User-Agent": "tunnel-bench"}), timeout=15).read()
        t_kill = time.time()
        old_fail, back, new_url = 0, None, None
        while time.time() - t_kill < 180:
            r = probe(tunnel, 1, gap_s=0)[0]
            if r.get("status") == 200:
                back = round(time.time() - t_kill, 2)
                break
            old_fail += 1
            try:
                u = stats(public).get("tunnel_url")
                if u and u != tunnel:
                    new_url = u
                    r2 = probe(u, 1, gap_s=0)[0]
                    if r2.get("status") == 200:
                        back = round(time.time() - t_kill, 2)
                        break
            except Exception:  # noqa: BLE001
                pass
            time.sleep(0.25)
        results["kill"] = {"killed": json.loads(killed), "failed_probes": old_fail, "seconds_until_answer": back,
                           "url_changed": bool(new_url), "new_url": new_url}
        say("T5 %s" % json.dumps(results["kill"]))
        if new_url:
            results["tunnel"] = new_url
        with open(os.path.join(OUT, "tunnel-urls.json"), "w") as f:
            json.dump({"public": public, "tunnel": results["tunnel"]}, f)
        with open(os.path.join(OUT, "tunnel-results.json"), "w") as f:
            json.dump(results, f, indent=1)
        say("T6 URLs in %s; keeping the project %.0f min for the GitHub-runner vantage" % (OUT, a.keep_min))
        t_keep = time.time() + a.keep_min * 60
        while time.time() < t_keep and not os.path.exists(os.path.join(OUT, "tunnel-done")):
            time.sleep(15)
        results["stats_end"] = stats(public)
        with open(os.path.join(OUT, "tunnel-results.json"), "w") as f:
            json.dump(results, f, indent=1)
    finally:
        if state["project"]:
            say("T7 deleting the bench project %s" % state["project"])
            try:
                mut("mutation($i:String!){projectDelete(id:$i)}", {"i": state["project"]})
            except Exception as e:  # noqa: BLE001
                say("DELETE FAILED (%s): delete %s by hand" % (e, state["project"]))
            time.sleep(5)
            try:
                gone = gql("""query($w:String!){workspace(workspaceId:$w){projects{edges{node{id}}}}}""",
                           {"w": WORKSPACE})
                ids = {e["node"]["id"] for e in gone["workspace"]["projects"]["edges"]}
                say("bench project gone: %s" % (state["project"] not in ids))
            except Exception as e:  # noqa: BLE001
                say("could not confirm the delete (%s)" % e)
            check_prod("T7")


if __name__ == "__main__":
    sys.exit(main())
