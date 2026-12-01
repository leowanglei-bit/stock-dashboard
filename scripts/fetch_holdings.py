#!/usr/bin/env python3
"""抓取同花顺投资账本（TZZB MCP）当前持仓，生成 public/data/holdings.json。

静态站点没有后端，「持仓」页的数据来源是这份部署时下发的静态 JSON：
- 页面运行时 fetch `${BASE_PATH}/data/holdings.json`（见 src/lib/dataSource.ts）
- 本脚本在本地跑（Mac），TZZB 的 OAuth 令牌取自 Hermes 的 MCP 令牌库
  （~/.hermes/mcp-tokens/TZZB*.json），与 Hermes 共用同一份令牌，刷新后原样写回，
  并复用 Hermes 的 `TZZB.json.refresh.lock`（flock）避免并发刷新。

用法：
    env -u PYTHONPATH ~/.hermes/venvs/finance/bin/python3 scripts/fetch_holdings.py
    # 只看结果不落盘：加 --dry-run

令牌有效期只有 5 分钟，脚本每次运行都会检查；过期则用 refresh_token 换新。
"""
from __future__ import annotations

import argparse
import fcntl
import json
import os
import sys
import tempfile
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import requests

MCP_URL = "https://tzzb.10jqka.com.cn/mcp"
HERMES_TOKEN_DIR = Path.home() / ".hermes" / "mcp-tokens"
TOKEN_FILE = HERMES_TOKEN_DIR / "TZZB.json"
CLIENT_FILE = HERMES_TOKEN_DIR / "TZZB.client.json"
META_FILE = HERMES_TOKEN_DIR / "TZZB.meta.json"
OUT_FILE = Path(__file__).resolve().parent.parent / "public" / "data" / "holdings.json"
CST = timezone(timedelta(hours=8))

RZRQ_PARAM = "rzrqFundKey"


def _atomic_write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix=path.name, suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, ensure_ascii=False, indent=2)
            fh.write("\n")
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


def unchanged(payload: dict) -> bool:
    """已有文件除 generatedAt 外内容一致时视为无变化，避免每天一个空提交。"""
    if not OUT_FILE.exists():
        return False
    try:
        old = json.loads(OUT_FILE.read_text())
    except json.JSONDecodeError:
        return False
    old.pop("generatedAt", None)
    new = dict(payload)
    new.pop("generatedAt", None)
    return old == new


def access_token() -> str:
    """取可用 access_token；快过期就用 refresh_token 换新并按 Hermes 的格式写回。"""
    tokens = json.loads(TOKEN_FILE.read_text())
    if tokens.get("expires_at", 0) > time.time() + 60:
        return tokens["access_token"]

    # 与 Hermes 共用同一把 flock，避免两边同时刷新把轮换后的 refresh_token 用废
    lock_path = TOKEN_FILE.with_suffix(TOKEN_FILE.suffix + ".refresh.lock")
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    with open(lock_path, "a+") as lock:
        deadline = time.time() + 30
        while True:
            try:
                fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.time() > deadline:
                    raise SystemExit("等锁超时：TZZB 令牌正在被 Hermes 刷新，稍后重试")
                time.sleep(0.3)
        try:
            tokens = json.loads(TOKEN_FILE.read_text())  # 拿到锁后重读
            if tokens.get("expires_at", 0) > time.time() + 60:
                return tokens["access_token"]
            client = json.loads(CLIENT_FILE.read_text())
            meta = json.loads(META_FILE.read_text())
            resp = requests.post(
                meta["token_endpoint"],
                data={
                    "grant_type": "refresh_token",
                    "refresh_token": tokens["refresh_token"],
                    "client_id": client["client_id"],
                },
                timeout=30,
            )
            if resp.status_code != 200:
                raise SystemExit(f"刷新 TZZB 令牌失败：HTTP {resp.status_code} {resp.text[:200]}")
            fresh = resp.json()
            if not fresh.get("access_token"):
                raise SystemExit(f"刷新 TZZB 令牌失败：响应缺 access_token {list(fresh)}")
            tokens.update(fresh)
            tokens["expires_at"] = time.time() + int(fresh.get("expires_in", 299))
            _atomic_write_json(TOKEN_FILE, tokens)
            os.chmod(TOKEN_FILE, 0o600)
            return tokens["access_token"]
        finally:
            fcntl.flock(lock.fileno(), fcntl.LOCK_UN)


class Mcp:
    def __init__(self, token: str):
        self.http = requests.Session()
        self.headers = {
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        }
        resp = self.http.post(
            MCP_URL,
            headers=self.headers,
            json={
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": "2025-06-18",
                    "capabilities": {},
                    "clientInfo": {"name": "stock-dashboard-holdings", "version": "1.0"},
                },
            },
            timeout=30,
        )
        resp.raise_for_status()
        sid = resp.headers.get("Mcp-Session-Id")
        if sid:
            self.headers["Mcp-Session-Id"] = sid
        self._id = 1

    def call(self, name: str, arguments: dict):
        self._id += 1
        resp = self.http.post(
            MCP_URL,
            headers=self.headers,
            json={
                "jsonrpc": "2.0",
                "id": self._id,
                "method": "tools/call",
                "params": {"name": name, "arguments": arguments},
            },
            timeout=120,
        )
        body = resp.json()
        if "error" in body:
            raise SystemExit(f"{name} 调用失败：{body['error']}")
        content = body.get("result", {}).get("content") or []
        if not content:
            raise SystemExit(f"{name} 返回空内容：{json.dumps(body, ensure_ascii=False)[:300]}")
        text = content[0].get("text", "")
        try:
            return json.loads(text)
        except json.JSONDecodeError:
            return {"raw": text}


def num(value, default=0.0) -> float:
    try:
        if value is None or value == "":
            return default
        return float(value)
    except (TypeError, ValueError):
        return default


def build(dry_run: bool) -> dict:
    mcp = Mcp(access_token())

    selection = mcp.call("promptAccountSelection", {"scope": "all"})
    accounts_meta: list[dict] = []
    for group, kind in (("fund_key", "fund"), ("rzrq_fund_key", "rzrq"), ("manual_id", "manual"), ("fund_id", "fundid")):
        for item in selection.get(group) or []:
            accounts_meta.append(
                {
                    "id": str(item.get("id")),
                    "name": item.get("name") or str(item.get("id")),
                    "kind": kind,
                    "param": item.get("param"),
                    "lastSync": item.get("lastSyncTime"),
                }
            )
    if not accounts_meta:
        raise SystemExit("TZZB 未返回任何股票账户，终止（不覆盖旧数据）")

    stock_ids = [a["id"] for a in accounts_meta if a["kind"] in ("fund", "rzrq")]
    manual_ids = [a["id"] for a in accounts_meta if a["kind"] == "manual"]
    stock_ids_join = ",".join(stock_ids)
    manual_join = ",".join(manual_ids)

    # 逐账户取持仓（合并查询拿不到 account 归属），空账户也要保留
    accounts: list[dict] = []
    positions: list[dict] = []
    for acc in accounts_meta:
        args = {"fundKey": "", "rzrqFundKey": "", "manualId": ""}
        if acc["kind"] == "fund":
            args["fundKey"] = acc["id"]
        elif acc["kind"] == "rzrq":
            args["rzrqFundKey"] = acc["id"]
        elif acc["kind"] == "manual":
            args["manualId"] = acc["id"]
        else:  # 手工基金/爱基金账户不在股票持仓接口里
            continue
        snap = mcp.call("queryStockPosition", args)
        summary = {
            "id": acc["id"],
            "name": acc["name"],
            "kind": acc["kind"],
            "lastSync": acc["lastSync"],
            "totalAsset": round(num(snap.get("totalAsset")), 2),
            "marketValue": round(num(snap.get("totalMarketValue")), 2),
            "cash": round(num(snap.get("availableFunds")), 2),
            "liability": round(num(snap.get("totalLiability")), 2),
            "positionRatio": num(snap.get("positionRatio"), 0.0),
        }
        accounts.append(summary)
        for row in snap.get("holdings") or []:
            market_value = num(row.get("marketValue"))
            day_pct = num(row.get("closeRate"))
            cost = num(row.get("costPrice"))
            qty = num(row.get("holdQuantity"))
            # closeProfit 在负成本标的（江阴银行）上不是当日盈亏，统一按当日涨跌幅折算
            day_pnl = market_value * day_pct / (1 + day_pct) if day_pct else 0.0
            positions.append(
                {
                    "code": str(row.get("stockCode")),
                    "name": row.get("stockName") or str(row.get("stockCode")),
                    "accountId": acc["id"],
                    "accountName": acc["name"],
                    "qty": qty,
                    "cost": round(cost, 4),
                    "price": round(num(row.get("currentPrice")), 4),
                    "marketValue": round(market_value, 2),
                    "floatPnl": round(num(row.get("holdProfit")), 2),
                    # 负成本（分红已覆盖本金）时浮动比例无意义，置空由前端显示「—」
                    "floatPct": None if cost <= 0 else round(num(row.get("holdRate")), 6),
                    "dayPct": round(day_pct, 6),
                    "dayPnl": round(day_pnl, 2),
                    "holdDays": int(num(row.get("holdDays"))),
                }
            )

    total_mv = sum(p["marketValue"] for p in positions)
    for pos in positions:
        pos["weight"] = round(pos["marketValue"] / total_mv, 6) if total_mv else 0.0
    positions.sort(key=lambda p: p["marketValue"], reverse=True)

    # 单账户当日盈亏：账户级口径只能从 queryPnlSummary 的净值序列取，取最近 10 天即可
    today = date.today()
    recent_start = (today - timedelta(days=10)).strftime("%Y%m%d")
    recent_end = date.today().strftime("%Y%m%d")
    for acc in accounts:
        args = {
            "startDate": recent_start,
            "endDate": recent_end,
            "fundKey": "",
            "rzrqFundKey": "",
            "manualId": "",
            "fundId": "",
            "custId": "",
        }
        key = {"fund": "fundKey", "rzrq": "rzrqFundKey", "manual": "manualId"}[acc["kind"]]
        args[key] = acc["id"]
        try:
            detail = mcp.call("queryPnlSummary", args)
            series = detail.get("netValueTrend") or []
            tail = series[-1] if series else {}
            acc["dayPnl"] = round(num(tail.get("dailyProfitLoss")), 2)
            acc["dayPct"] = round(num(tail.get("dailyReturnRate")), 6)
            acc["netValueIndex"] = round(num(tail.get("netValueIndex")), 2)
        except SystemExit:
            acc["dayPnl"] = None
            acc["dayPct"] = None
            acc["netValueIndex"] = None

    # 合并净值序列（近一年），用于回撤与净值指数
    today = date.today()
    start = (today - timedelta(days=370)).strftime("%Y%m%d")
    end = today.strftime("%Y%m%d")
    pnl = mcp.call(
        "queryPnlSummary",
        {
            "startDate": start,
            "endDate": end,
            "fundKey": stock_ids_join if stock_ids_join else "",
            "rzrqFundKey": ",".join(a["id"] for a in accounts_meta if a["kind"] == "rzrq"),
            "manualId": manual_join,
            "fundId": "",
            "custId": "",
        },
    )
    trend = pnl.get("netValueTrend") or []
    points: list[list] = []
    peak = None
    max_dd = 0.0
    for item in trend:
        idx = num(item.get("netValueIndex"), 0.0)
        if idx <= 0:
            continue
        points.append([item.get("time"), round(idx, 3), round(num(item.get("netAsset")), 2)])
        peak = idx if peak is None else max(peak, idx)
        if peak:
            max_dd = min(max_dd, idx / peak - 1)

    last = trend[-1] if trend else {}
    data_date = (last.get("time") or "")
    if data_date:
        data_date = f"{data_date[:4]}-{data_date[4:6]}-{data_date[6:]}"

    totals = {
        "asset": round(sum(a["totalAsset"] for a in accounts), 2),
        "marketValue": round(total_mv, 2),
        "cash": round(sum(a["cash"] for a in accounts), 2),
        "liability": round(sum(a["liability"] for a in accounts), 2),
        "netAsset": round(num(last.get("netAsset")), 2),
        "dayPnl": round(num(last.get("dailyProfitLoss")), 2),
        "dayPct": round(num(last.get("dailyReturnRate")), 6),
        "floatPnl": round(sum(p["floatPnl"] for p in positions if p["cost"] > 0), 2),
        "floatPnlExcluded": sum(1 for p in positions if p["cost"] <= 0),
        "positionRatio": round(num(last.get("positionRatio")), 4),
        "netValueIndex": round(num(last.get("netValueIndex")), 2),
        "totalNetValueIndex": round(num(last.get("totalNetValueIndex")), 2),
    }
    totals["leverage"] = round(totals["liability"] / totals["netAsset"], 4) if totals["netAsset"] else 0.0

    payload = {
        "generatedAt": datetime.now(CST).strftime("%Y-%m-%d %H:%M:%S"),
        "dataDate": data_date,
        "source": "同花顺投资账本",
        "accounts": accounts,
        "positions": positions,
        "totals": totals,
        "netValue": {
            "start": points[0][0] if points else "",
            "end": points[-1][0] if points else "",
            "index": totals["netValueIndex"],
            "totalIndex": totals["totalNetValueIndex"],
            "profitLoss": round(num(pnl.get("totalProfitLoss")), 2),
            "returnRate": round(num(pnl.get("totalReturnRate")), 6),
            "maxDrawdownPct": round(max_dd, 6),
            "points": points,
        },
    }

    if dry_run:
        print(json.dumps(payload, ensure_ascii=False, indent=2)[:4000])
        print(f"\n[dry-run] positions={len(positions)} accounts={len(accounts)} points={len(points)}")
    elif unchanged(payload):
        print(f"数据无实质变化（数据日 {data_date}），不覆盖 {OUT_FILE}")
        return payload
    else:
        _atomic_write_json(OUT_FILE, payload)
        print(
            f"已写入 {OUT_FILE}\n持仓 {len(positions)} 只 · 账户 {len(accounts)} 个 · "
            f"数据日 {data_date} · 总资产 {totals['asset']:,.2f} · 当日盈亏 {totals['dayPnl']:,.2f}"
        )
    return payload


def main() -> int:
    parser = argparse.ArgumentParser(description="生成 stock-dashboard 持仓数据集")
    parser.add_argument("--dry-run", action="store_true", help="只打印，不写文件")
    args = parser.parse_args()
    build(args.dry_run)
    return 0


if __name__ == "__main__":
    sys.exit(main())
