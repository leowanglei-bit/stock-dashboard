'use client';

/**
 * 持仓页：数据来自同花顺投资账本（TZZB）快照，静态数据集是
 * public/data/holdings.json（本地跑 scripts/fetch_holdings.py 生成，CI 不生成）。
 * 纯静态导出没有 SSR，所以首帧必有 loading 态；取数失败必须显式提示，不许静默空表。
 */

import { useEffect, useMemo, useState } from 'react';
import styles from './page.module.css';
import { fetchDataset } from '@/src/lib/dataSource';

interface AccountRow {
  id: string;
  name: string;
  kind: 'fund' | 'rzrq' | 'manual';
  lastSync: string | null;
  totalAsset: number;
  marketValue: number;
  cash: number;
  liability: number;
  positionRatio: number;
  dayPnl: number | null;
  dayPct: number | null;
  netValueIndex: number | null;
}

interface PositionRow {
  code: string;
  name: string;
  accountId: string;
  accountName: string;
  qty: number;
  cost: number;
  price: number;
  marketValue: number;
  floatPnl: number;
  floatPct: number | null;
  dayPct: number;
  dayPnl: number;
  holdDays: number;
  weight: number;
}

interface Totals {
  asset: number;
  marketValue: number;
  cash: number;
  liability: number;
  netAsset: number;
  dayPnl: number;
  dayPct: number;
  floatPnl: number;
  floatPnlExcluded: number;
  positionRatio: number;
  netValueIndex: number;
  totalNetValueIndex: number;
  leverage: number;
}

interface NetValue {
  start: string;
  end: string;
  index: number;
  totalIndex: number;
  profitLoss: number;
  returnRate: number;
  maxDrawdownPct: number;
  /** [日期 yyyymmdd, 净值指数, 净资产] */
  points: Array<[string, number, number]>;
}

interface HoldingsData {
  generatedAt: string;
  dataDate: string;
  source: string;
  accounts: AccountRow[];
  positions: PositionRow[];
  totals: Totals;
  netValue: NetValue;
}

const fmtMoney = (v: number | null | undefined, digits = 2) =>
  v === null || v === undefined || Number.isNaN(v)
    ? '—'
    : v.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits });

const fmtSignedMoney = (v: number | null | undefined) =>
  v === null || v === undefined || Number.isNaN(v) ? '—' : `${v >= 0 ? '+' : ''}${fmtMoney(v)}`;

const fmtPct = (v: number | null | undefined, digits = 2) =>
  v === null || v === undefined || Number.isNaN(v) ? '—' : `${v >= 0 ? '+' : ''}${(v * 100).toFixed(digits)}%`;

/** 结构类占比（权重、仓位、杠杆）不带正负号 */
const fmtShare = (v: number | null | undefined, digits = 1) =>
  v === null || v === undefined || Number.isNaN(v) ? '—' : `${(v * 100).toFixed(digits)}%`;

const fmtQty = (v: number) => v.toLocaleString('zh-CN', { maximumFractionDigits: 0 });

const toneClass = (v: number | null | undefined) =>
  v === null || v === undefined || Number.isNaN(v) || v === 0
    ? styles.flat
    : v > 0
      ? styles.rise
      : styles.fall;

const dotClass = (level: 'ok' | 'warn' | 'bad') =>
  level === 'ok' ? `${styles.dot} ${styles.dotOk}` : level === 'warn' ? `${styles.dot} ${styles.dotWarn}` : `${styles.dot} ${styles.dotBad}`;

const fmtDate = (v: string) => (v && v.length === 8 ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` : v || '—');

function Sparkline({ points }: { points: Array<[string, number, number]> }) {
  const W = 640;
  const H = 150;
  const PAD = 4;
  const { line, area, min, max, first, last } = useMemo(() => {
    const values = points.map((p) => p[1]).filter((v) => Number.isFinite(v) && v > 0);
    const lo = Math.min(...values);
    const hi = Math.max(...values);
    const span = hi - lo || 1;
    const x = (i: number) => PAD + (i / Math.max(1, points.length - 1)) * (W - PAD * 2);
    const y = (v: number) => H - PAD - ((v - lo) / span) * (H - PAD * 2);
    const d = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(p[1]).toFixed(1)}`).join(' ');
    const fill = `${d} L${x(points.length - 1).toFixed(1)},${H - PAD} L${x(0).toFixed(1)},${H - PAD} Z`;
    return { line: d, area: fill, min: lo, max: hi, first: points[0], last: points[points.length - 1] };
  }, [points]);

  if (points.length < 2) return null;

  return (
    <svg className={styles.spark} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="净值指数走势">
      <path className={styles.sparkArea} d={area} />
      <path className={styles.sparkLine} d={line} />
      <text className={styles.sparkAxis} x={PAD} y={12}>
        {fmtDate(first[0])}
      </text>
      <text className={styles.sparkAxis} x={W - PAD} y={H - 6} textAnchor="end">
        {fmtDate(last[0])} · {last[1].toFixed(1)}
      </text>
      <text className={styles.sparkAxis} x={W - PAD} y={12} textAnchor="end">
        区间高 {max.toFixed(1)} · 低 {min.toFixed(1)}
      </text>
    </svg>
  );
}

export default function HoldingsBoard() {
  const [data, setData] = useState<HoldingsData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [accountId, setAccountId] = useState<string>('all');

  useEffect(() => {
    let alive = true;
    fetchDataset<HoldingsData>('holdings.json')
      .then((d) => {
        if (!alive) return;
        if (!Array.isArray(d.accounts) || !Array.isArray(d.positions)) {
          setError('持仓数据集格式异常（缺少 accounts / positions）');
          return;
        }
        setData(d);
      })
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, []);

  const currentAccount = useMemo(
    () => (accountId === 'all' ? null : data?.accounts.find((a) => a.id === accountId) ?? null),
    [data, accountId],
  );

  const positions = useMemo(
    () => (data ? data.positions.filter((p) => accountId === 'all' || p.accountId === accountId) : []),
    [data, accountId],
  );

  const view = useMemo(() => {
    if (!data) return null;
    const marketValue = positions.reduce((sum, p) => sum + p.marketValue, 0);
    const asset = accountId === 'all' ? data.totals.asset : currentAccount?.totalAsset ?? 0;
    const liability = accountId === 'all' ? data.totals.liability : currentAccount?.liability ?? 0;
    const cash = accountId === 'all' ? data.totals.cash : currentAccount?.cash ?? 0;
    const dayPnl = accountId === 'all' ? data.totals.dayPnl : currentAccount?.dayPnl ?? null;
    const dayPct = accountId === 'all' ? data.totals.dayPct : currentAccount?.dayPct ?? null;
    const netAsset = asset - liability;
    const floatRows = positions.filter((p) => p.cost > 0);
    const floatPnl = floatRows.reduce((sum, p) => sum + p.floatPnl, 0);
    const excluded = positions.length - floatRows.length;
    const winners = floatRows.filter((p) => p.floatPnl > 0).length;
    const losers = floatRows.filter((p) => p.floatPnl < 0).length;
    const top = positions[0];
    const top3Weight = positions.slice(0, 3).reduce((sum, p) => sum + p.weight, 0);
    const top1Weight = marketValue > 0 && top ? top.marketValue / marketValue : 0;
    return {
      marketValue,
      asset,
      liability,
      cash,
      dayPnl,
      dayPct,
      netAsset,
      floatPnl,
      excluded,
      winners,
      losers,
      top,
      top1Weight,
      top3Weight,
      leverage: netAsset > 0 ? liability / netAsset : null,
      cashPct: asset > 0 ? cash / asset : 0,
    };
  }, [data, positions, accountId, currentAccount]);

  if (error) {
    return (
      <div className={styles.wrap}>
        <div className={styles.head}>
          <div>
            <h1 className={styles.title}>持仓</h1>
            <p className={styles.sub}>同花顺记账本快照</p>
          </div>
        </div>
        <div className={styles.error}>
          持仓数据加载失败：{error}。数据文件由本地脚本 <code>scripts/fetch_holdings.py</code> 生成并随站点一起发布，
          若刚更改过数据请刷新重试。
        </div>
      </div>
    );
  }

  if (!data || !view) {
    return (
      <div className={styles.wrap}>
        <div className={styles.head}>
          <div>
            <h1 className={styles.title}>持仓</h1>
            <p className={styles.sub}>数据加载中…</p>
          </div>
        </div>
      </div>
    );
  }

  const lastSync = data.accounts
    .map((a) => a.lastSync)
    .filter((v): v is string => Boolean(v))
    .sort()
    .pop();
  const concentrationLevel = view.top1Weight >= 0.3 ? 'bad' : view.top1Weight >= 0.2 ? 'warn' : 'ok';
  const leverageLevel = view.leverage === null ? 'ok' : view.leverage >= 0.5 ? 'bad' : view.leverage >= 0.3 ? 'warn' : 'ok';
  const dayLevel = view.dayPnl === null ? 'ok' : view.dayPnl < 0 ? 'warn' : 'ok';

  return (
    <div className={styles.wrap}>
      <div className={styles.head}>
        <div>
          <h1 className={styles.title}>持仓</h1>
          <p className={styles.sub}>
            {data.source} · 数据日 {data.dataDate || '—'} · 同步 {lastSync || '—'} · 生成 {data.generatedAt}
          </p>
        </div>
        <div className={styles.tabs}>
          <button
            type="button"
            className={`${styles.tab} ${accountId === 'all' ? styles.tabActive : ''}`}
            onClick={() => setAccountId('all')}
          >
            全部
            <span className={styles.tabCount}>{data.positions.length}</span>
          </button>
          {data.accounts.map((account) => {
            const count = data.positions.filter((p) => p.accountId === account.id).length;
            return (
              <button
                key={account.id}
                type="button"
                className={`${styles.tab} ${accountId === account.id ? styles.tabActive : ''}`}
                onClick={() => setAccountId(account.id)}
              >
                {account.name}
                <span className={styles.tabCount}>{count}</span>
              </button>
            );
          })}
        </div>
      </div>

      <section className={styles.kpis}>
        <div className={styles.kpi}>
          <div className={styles.kpiLabel}>
            <span>总资产</span>
            <span className={styles.badge}>{accountId === 'all' ? '全部账户' : currentAccount?.name}</span>
          </div>
          <div className={styles.kpiValue}>{fmtMoney(view.asset)}</div>
          <div className={styles.kpiFoot}>净资产 {fmtMoney(view.netAsset)}</div>
        </div>
        <div className={styles.kpi}>
          <div className={styles.kpiLabel}>
            <span>持仓市值</span>
            <span className={styles.badge}>仓位 {fmtShare(view.asset > 0 ? view.marketValue / view.asset : null)}</span>
          </div>
          <div className={styles.kpiValue}>{fmtMoney(view.marketValue)}</div>
          <div className={styles.kpiFoot}>
            可用 {fmtMoney(view.cash)} · {positions.length} 只
          </div>
        </div>
        <div className={styles.kpi}>
          <div className={styles.kpiLabel}>
            <span>融资负债</span>
            <span className={styles.badge}>杠杆 {fmtShare(view.leverage)}</span>
          </div>
          <div className={styles.kpiValue}>{fmtMoney(view.liability)}</div>
          <div className={styles.kpiFoot}>净资产 {fmtMoney(view.netAsset)}</div>
        </div>
        <div className={styles.kpi}>
          <div className={styles.kpiLabel}>
            <span>当日盈亏</span>
            <span className={`${styles.badge} ${toneClass(view.dayPnl)}`}>{fmtPct(view.dayPct)}</span>
          </div>
          <div className={`${styles.kpiValue} ${toneClass(view.dayPnl)}`}>{fmtSignedMoney(view.dayPnl)}</div>
          <div className={styles.kpiFoot}>
            浮动盈亏 <span className={toneClass(view.floatPnl)}>{fmtSignedMoney(view.floatPnl)}</span>
            {view.excluded > 0 ? `（剔除 ${view.excluded} 只负成本）` : ''}
          </div>
        </div>
      </section>

      <section className={styles.panel}>
        <div className={styles.panelHead}>
          <h2 className={styles.panelTitle}>风险与结构</h2>
          <span className={styles.panelHint}>
            {accountId === 'all' ? '全部账户合计' : `${currentAccount?.name} · 同步 ${currentAccount?.lastSync || '—'}`}
          </span>
        </div>
        <div className={styles.flags}>
          <div className={styles.flag}>
            <div className={styles.flagTop}>
              <span>第一大持仓</span>
              <i className={dotClass(concentrationLevel)} />
            </div>
            <div className={styles.flagValue}>{fmtShare(view.top1Weight)}</div>
            <div className={styles.flagDetail}>
              {view.top ? `${view.top.name} ${view.top.code}` : '无持仓'}
            </div>
          </div>
          <div className={styles.flag}>
            <div className={styles.flagTop}>
              <span>前三大合计</span>
              <i className={dotClass(view.top3Weight >= 0.7 ? 'bad' : view.top3Weight >= 0.5 ? 'warn' : 'ok')} />
            </div>
            <div className={styles.flagValue}>{fmtShare(view.top3Weight)}</div>
            <div className={styles.flagDetail}>共 {positions.length} 只持仓</div>
          </div>
          <div className={styles.flag}>
            <div className={styles.flagTop}>
              <span>融资杠杆</span>
              <i className={dotClass(leverageLevel)} />
            </div>
            <div className={styles.flagValue}>{fmtShare(view.leverage)}</div>
            <div className={styles.flagDetail}>负债 / 净资产</div>
          </div>
          <div className={styles.flag}>
            <div className={styles.flagTop}>
              <span>盈亏只数</span>
              <i className={dotClass(view.losers > view.winners ? 'warn' : 'ok')} />
            </div>
            <div className={styles.flagValue}>
              <span className={view.winners > 0 ? styles.rise : styles.flat}>{view.winners}</span>
              <span className={styles.dim}> / </span>
              <span className={view.losers > 0 ? styles.fall : styles.flat}>{view.losers}</span>
            </div>
            <div className={styles.flagDetail}>盈利 / 亏损（剔除负成本）</div>
          </div>
          <div className={styles.flag}>
            <div className={styles.flagTop}>
              <span>现金占比</span>
              <i className={dotClass(view.asset <= 0 ? 'ok' : view.cashPct < 0.02 ? 'warn' : 'ok')} />
            </div>
            <div className={styles.flagValue}>{fmtShare(view.cashPct)}</div>
            <div className={styles.flagDetail}>可用资金 {fmtMoney(view.cash)}</div>
          </div>
          <div className={styles.flag}>
            <div className={styles.flagTop}>
              <span>当日盈亏</span>
              <i className={dotClass(dayLevel)} />
            </div>
            <div className={`${styles.flagValue} ${toneClass(view.dayPnl)}`}>{fmtSignedMoney(view.dayPnl)}</div>
            <div className={styles.flagDetail}>账本口径 · {fmtPct(view.dayPct)}</div>
          </div>
        </div>
      </section>

      <section className={styles.panel}>
        <div className={styles.panelHead}>
          <h2 className={styles.panelTitle}>净值与回撤</h2>
          <span className={styles.panelHint}>
            全部账户合并 · {fmtDate(data.netValue.start)} 至 {fmtDate(data.netValue.end)} · 起点 = 1000
          </span>
        </div>
        <div className={styles.chartRow}>
          <Sparkline points={data.netValue.points} />
          <div className={styles.netStats}>
            <div className={styles.netStatsRow}>
              <span>净值指数</span>
              <span className={styles.netStatsValue}>{data.netValue.index.toFixed(2)}</span>
            </div>
            <div className={styles.netStatsRow}>
              <span>区间收益</span>
              <span className={`${styles.netStatsValue} ${toneClass(data.netValue.returnRate)}`}>
                {fmtPct(data.netValue.returnRate)}
              </span>
            </div>
            <div className={styles.netStatsRow}>
              <span>区间盈亏</span>
              <span className={`${styles.netStatsValue} ${toneClass(data.netValue.profitLoss)}`}>
                {fmtSignedMoney(data.netValue.profitLoss)}
              </span>
            </div>
            <div className={styles.netStatsRow}>
              <span>最大回撤</span>
              <span className={`${styles.netStatsValue} ${styles.fall}`}>{fmtPct(data.netValue.maxDrawdownPct)}</span>
            </div>
            <div className={styles.netStatsRow}>
              <span>账本累计指数</span>
              <span className={styles.netStatsValue}>{data.netValue.totalIndex.toFixed(2)}</span>
            </div>
          </div>
        </div>
      </section>

      <section className={styles.panel}>
        <div className={styles.panelHead}>
          <h2 className={styles.panelTitle}>持仓明细</h2>
          <span className={styles.panelHint}>按市值降序 · 共 {positions.length} 只</span>
        </div>
        {positions.length === 0 ? (
          <p className={styles.note}>该账户当前无持仓。</p>
        ) : (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th className={styles.thLeft}>标的</th>
                  {accountId === 'all' && <th className={styles.thLeft}>账户</th>}
                  <th>数量</th>
                  <th>成本价</th>
                  <th>现价</th>
                  <th>市值</th>
                  <th>权重</th>
                  <th>浮动盈亏</th>
                  <th>浮动%</th>
                  <th>当日</th>
                </tr>
              </thead>
              <tbody>
                {positions.map((p) => (
                  <tr key={`${p.accountId}-${p.code}`}>
                    <td className={styles.tdLeft}>
                      <span className={styles.name}>{p.name}</span>
                      <span className={styles.code}>{p.code}</span>
                    </td>
                    {accountId === 'all' && <td className={styles.tdLeft}><span className={styles.accTag}>{p.accountName}</span></td>}
                    <td>{fmtQty(p.qty)}</td>
                    <td className={p.cost < 0 ? styles.flat : undefined}>{p.cost.toFixed(4)}</td>
                    <td>{p.price.toFixed(4)}</td>
                    <td>{fmtMoney(p.marketValue)}</td>
                    <td>{fmtShare(p.weight)}</td>
                    <td className={p.cost <= 0 ? styles.flat : toneClass(p.floatPnl)}>
                      {p.cost <= 0 ? (
                        <span title="成本为负（分红已覆盖本金）：浮动盈亏并入已实现收益，不计入合计">—</span>
                      ) : (
                        fmtSignedMoney(p.floatPnl)
                      )}
                    </td>
                    <td className={p.cost <= 0 ? styles.flat : toneClass(p.floatPct)}>
                      {p.floatPct === null ? <span title="成本为负（分红已覆盖本金），浮动比例无意义">—</span> : fmtPct(p.floatPct)}
                    </td>
                    <td className={toneClass(p.dayPct)}>{fmtPct(p.dayPct)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className={styles.panel}>
        <div className={styles.panelHead}>
          <h2 className={styles.panelTitle}>配置分布</h2>
          <span className={styles.panelHint}>权重按持仓市值计算</span>
        </div>
        <div className={styles.bars}>
          <div>
            <div className={styles.panelHint} style={{ marginBottom: '0.5rem' }}>按标的</div>
            <div className={styles.barList}>
              {positions.slice(0, 8).map((p) => (
                <div className={styles.barRow} key={`bar-${p.accountId}-${p.code}`}>
                  <span className={styles.barName}>{p.name}</span>
                  <div className={styles.barTrack}>
                    <div
                      className={styles.barFill}
                      style={{ width: `${Math.min(100, Math.max(1, (p.marketValue / (view.marketValue || 1)) * 100))}%` }}
                    />
                  </div>
                  <span className={styles.barValue}>{fmtShare(p.marketValue / (view.marketValue || 1))}</span>
                </div>
              ))}
            </div>
          </div>
          <div>
            <div className={styles.panelHint} style={{ marginBottom: '0.5rem' }}>按账户</div>
            <div className={styles.barList}>
              {data.accounts.map((account) => {
                const mv = data.positions
                  .filter((p) => p.accountId === account.id)
                  .reduce((sum, p) => sum + p.marketValue, 0);
                const total = data.totals.marketValue || 1;
                return (
                  <div className={styles.barRow} key={`bar-${account.id}`}>
                    <span className={styles.barName}>{account.name}</span>
                    <div className={styles.barTrack}>
                      <div className={styles.barFill} style={{ width: `${Math.min(100, (mv / total) * 100)}%` }} />
                    </div>
                    <span className={styles.barValue}>{fmtShare(mv / total)}</span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      <section className={styles.panel}>
        <h2 className={styles.panelTitle} style={{ marginBottom: '0.45rem' }}>口径说明</h2>
        <ul className={styles.noteList}>
          <li>
            数据源：{data.source}（同花顺记账本），持仓、成本、市值与账本一致；数据日 {data.dataDate || '—'}，
            账本最后同步 {lastSync || '—'}。收盘后 17:40 之前同步的快照可能仍是上一交易日的，页面不做时点纠偏。
          </li>
          <li>
            逐只「当日」为当日涨跌幅；逐只当日盈亏按涨跌幅折算，KPI 与旗标里的当日盈亏取账本口径，
            与逐只折算合计可能有小额差异（费用、融资利息、除权处理）。
          </li>
          <li>
            负成本标的（{view.excluded > 0 ? '当前 ' + view.excluded + ' 只' : '如分红已覆盖本金'}）浮动比例无意义，
            显示「—」，且不计入浮动盈亏合计。
          </li>
          <li>净值指数以区间起点为 1000 重算，最大回撤按该区间净值指数序列计算；账本累计指数为账本自身口径，两者不可直接比较。</li>
          <li>页面为静态快照，更新需在本地重跑取数脚本并重新发布；数据仅供参考，不构成投资建议。</li>
        </ul>
      </section>
    </div>
  );
}
