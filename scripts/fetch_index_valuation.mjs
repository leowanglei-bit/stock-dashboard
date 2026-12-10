/**
 * 宽基指数估值（PE-TTM / PB / 股债性价比 + 1/3/5/10 年历史百分位 + 综合分位）取数脚本
 *
 * 用法：npm run refresh:valuation
 * 产物：public/data/index-valuation.json（部署为静态资源，页面运行时从服务器取；不进 JS bundle）
 *
 * 数据源（全部为 JSON 接口，非页面抓取）：
 *   - 蛋卷基金 index_eva：pe_history / pb_history 全量周频序列（2016-11 起）
 *     百分位口径：窗口内「历史值 ≤ 当前值」的比例，与蛋卷自身 pe_percentile 一致
 *     （000300 实测：脚本 64% vs 蛋卷 65.4%，其余指数差 ≤1pp）
 *   - 东方财富 datacenter RPTA_WEB_TREASURYYIELD：国债到期收益率 10 年（日频，
 *     字段 EMM00166466；同一报表内 1/5/10/30 年分别为 EMM00588704/EMM00166462/EMM00166466/EMM00166469，
 *     已用 2024-12-31 实际值 1.14/1.42/1.68/1.91 校准）
 *   - 中证指数官方 indexCsiDsPe：只有 PE，口径与蛋卷不同，单独成块
 *
 * 派生指标（都由上面三条序列推导，不引入人工维护字段）：
 *   - 股债性价比 ERP = 100/PE − 10年国债收益率（按周频点做 as-of 对齐，取该点当日或之前最近的收益率）
 *   - 隐含 ROE = PB/PE；同比变动 = 现值 − 一年前的点
 *   - 综合分位 = PB 分位×35% + PE 分位×35% + (100−ERP 分位)×30%（权重是设定值，不是回测最优）
 *   - 综合分位区间 = 把 PB/PE 权重在 20/50 ↔ 50/20 之间取极值算出的上下界（股债固定 30%）
 *
 * 注意：蛋卷接口对 Origin 头敏感，脚本只发 UA + Referer，不要加 Origin。
 */

import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const OUT = resolve(process.cwd(), 'public/data/index-valuation.json');
const API = 'https://danjuanfunds.com/djapi/index_eva';
const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
  Referer: 'https://danjuanfunds.com/',
};

/** 宽基清单（与界面顺序一致） */
const INDICES = [
  { code: '000300', name: '沪深300', dj: 'SH000300' },
  { code: '000905', name: '中证500', dj: 'SH000905' },
  { code: '000852', name: '中证1000', dj: 'SH000852' },
  { code: '000016', name: '上证50', dj: 'SH000016' },
  { code: '399006', name: '创业板指', dj: 'SZ399006' },
  { code: '000922', name: '中证红利', dj: 'SH000922' },
  { code: '000688', name: '科创50', dj: 'SH000688' },
];

/** 用户清单里有、但主数据源没覆盖的指数：如实标注，不编数 */
const UNCOVERED = [
  { code: '000906', name: '中证800', reason: '数据源无该指数序列' },
  { code: '000985', name: '中证全指', reason: '数据源无该指数序列（官方仅 PE，无 PB/股债序列，凑不出综合分位）' },
  { code: '930050', name: '中证A50', reason: '数据源无该指数序列（2024 年发布，历史亦不足）' },
];

/**
 * 蛋卷没覆盖、但中证指数官方有「中证估值」PE 日频序列的指数。
 * 官方严格只给 PE（无 PB 接口，indexCsiDsPb 返回 404），且口径与蛋卷不同
 * （实测 000300 差 2.6%，中证500 差 21%，中证1000 差 33%，科创50 差 39%），
 * 因此单独成块输出，绝不并进主表。
 */
const OFFICIAL_PE = [{ code: '932000', name: '中证2000' }];
const CSINDEX_PE = 'https://www.csindex.com.cn/csindex-home/perf/indexCsiDsPe';

/** 10 年期国债收益率（东方财富 datacenter） */
const BOND = {
  url: 'https://datacenter-web.eastmoney.com/api/data/v1/get',
  report: 'RPTA_WEB_TREASURYYIELD',
  field: 'EMM00166466',
  label: '国债到期收益率:10年',
  source: '东方财富 datacenter（RPTA_WEB_TREASURYYIELD）',
};

/** 综合分位权重：设定值。诚实标注——没有可审计的回测证明它是最优。 */
const WEIGHTS = { pb: 35, pe: 35, erp: 30 };
/** 权重敏感性：PB/PE 在 20/50 ↔ 50/20 之间摆动，股债固定 30% */
const WEIGHT_VARIANTS = [
  { pb: 20, pe: 50, erp: 30 },
  { pb: 35, pe: 35, erp: 30 },
  { pb: 50, pe: 20, erp: 30 },
];

const WINDOWS = [1, 3, 5, 10];
const YEAR_MS = 365.25 * 24 * 3600 * 1000;
const MIN_SAMPLES = 30;

async function getJson(url, extraHeaders = {}) {
  const res = await fetch(url, { headers: { ...HEADERS, ...extraHeaders } });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} ← ${url}`);
  return res.json();
}

function percentile(series, current, years, lastTs) {
  const cutoff = lastTs - years * YEAR_MS;
  // 历史必须覆盖整个窗口，否则标「历史不足」，不用残缺样本硬算
  if (series[0].ts > cutoff + 7 * 24 * 3600 * 1000) return null;
  const win = series.filter((p) => p.ts >= cutoff);
  if (win.length < MIN_SAMPLES) return null;
  const below = win.filter((p) => p.value <= current).length;
  return Math.round((below / win.length) * 1000) / 10;
}

const fmtDate = (ts) => new Date(ts).toISOString().slice(0, 10);
const round = (v, d = 2) => (v == null ? null : Math.round(v * 10 ** d) / 10 ** d);
const parseDate = (s) => Date.parse(`${s}T00:00:00+08:00`);

/** 国债 10 年收益率（日频，2015 起），失败不阻塞主表但要在产物里如实记 null */
async function fetchBondY10() {
  const rows = [];
  let page = 1;
  let pages = 1;
  do {
    const query = [
      `reportName=${BOND.report}`,
      `columns=SOLAR_DATE,${BOND.field}`,
      'pageSize=500',
      `pageNumber=${page}`,
      'sortColumns=SOLAR_DATE',
      'sortTypes=-1',
      `filter=${encodeURIComponent("(SOLAR_DATE>='2015-01-01')")}`,
    ].join('&');
    const j = await getJson(`${BOND.url}?${query}`);
    const data = j?.result?.data ?? [];
    pages = j?.result?.pages ?? 1;
    for (const d of data) {
      const day = String(d.SOLAR_DATE ?? '').slice(0, 10);
      const value = d[BOND.field];
      if (day && Number.isFinite(value) && value > 0) rows.push({ ts: parseDate(day), value });
    }
    page += 1;
  } while (page <= pages && page <= 20);

  rows.sort((a, b) => a.ts - b.ts);
  if (rows.length === 0) throw new Error('10 年期国债收益率序列为空');
  return rows;
}

/** 周频点 ↔ 日频收益率 as-of 对齐：取该点当日或之前最近的一个收益率 */
function alignBond(peSeries, bond) {
  const out = [];
  let j = 0;
  let last = null;
  for (const p of peSeries) {
    while (j < bond.length && bond[j].ts <= p.ts) {
      last = bond[j];
      j += 1;
    }
    if (last) out.push({ ts: p.ts, value: last.value, y10: last.value });
  }
  return out;
}

const compositeScore = (pbPct, pePct, erpPct, w) => {
  if (pbPct == null || pePct == null || erpPct == null) return null;
  return Math.round(((w.pb * pbPct + w.pe * pePct + w.erp * (100 - erpPct)) / 100) * 10) / 10;
};

async function one(idx, bond) {
  const [peRaw, pbRaw] = await Promise.all([
    getJson(`${API}/pe_history/${idx.dj}?day=all`),
    getJson(`${API}/pb_history/${idx.dj}?day=all`),
  ]);

  // 数据源缺该指数时返回空数组，直接报错退出，避免写出半张表
  const pe = (peRaw?.data?.index_eva_pe_growths ?? []).map((d) => ({ ts: d.ts, value: d.pe }));
  const pb = (pbRaw?.data?.index_eva_pb_growths ?? []).map((d) => ({ ts: d.ts, value: d.pb }));
  if (pe.length === 0 || pb.length === 0) throw new Error(`${idx.name}(${idx.dj}) 历史序列为空`);

  const lastTs = pe[pe.length - 1].ts;
  const current = { pe: pe[pe.length - 1].value, pb: pb[pb.length - 1].value };
  const pct = (series, cur) =>
    Object.fromEntries(WINDOWS.map((y) => [`y${y}`, percentile(series, cur, y, lastTs)]));

  const pePct = pct(pe, current.pe);
  const pbPct = pct(pb, current.pb);

  // 股债性价比：ERP = 100/PE − 10年国债
  const bondDaily = alignBond(pe, bond);
  const erpSeries = pe
    .map((p, i) => (bondDaily[i] ? { ts: p.ts, value: 100 / p.value - bondDaily[i].y10 } : null))
    .filter(Boolean);
  let erp = null;
  let erpPct = Object.fromEntries(WINDOWS.map((y) => [`y${y}`, null]));
  if (erpSeries.length > 0) {
    erp = round(erpSeries[erpSeries.length - 1].value, 2);
    erpPct = pct(erpSeries, erpSeries[erpSeries.length - 1].value);
  }

  // 隐含 ROE = PB/PE，以及一年前的点
  const pbByTs = new Map(pb.map((p) => [p.ts, p.value]));
  const roeSeries = pe
    .filter((p) => pbByTs.has(p.ts) && p.value > 0)
    .map((p) => ({ ts: p.ts, value: (pbByTs.get(p.ts) / p.value) * 100 }));
  const roe = roeSeries.length > 0 ? round(roeSeries[roeSeries.length - 1].value, 2) : null;
  const target = lastTs - YEAR_MS;
  const prevPoint = [...roeSeries].reverse().find((p) => p.ts <= target) ?? null;
  const roePrev = prevPoint ? round(prevPoint.value, 2) : null;
  const roeDelta = roe != null && roePrev != null ? round(roe - roePrev, 2) : null;

  // 综合分位（五年基准）+ 权重敏感性区间 + 十年基准对照
  const score = compositeScore(pbPct.y5, pePct.y5, erpPct.y5, WEIGHTS);
  const variants = WEIGHT_VARIANTS.map((w) => compositeScore(pbPct.y5, pePct.y5, erpPct.y5, w)).filter(
    (v) => v != null,
  );
  const scoreRange =
    variants.length > 1 ? [Math.min(...variants), Math.max(...variants)] : null;
  const score10 = compositeScore(pbPct.y10, pePct.y10, erpPct.y10, WEIGHTS);

  return {
    code: idx.code,
    name: idx.name,
    pe: round(current.pe),
    pb: round(current.pb),
    pePct,
    pbPct,
    erp,
    erpPct,
    roe,
    roePrev,
    roeDelta,
    score,
    scoreRange,
    score10,
    startDate: fmtDate(pe[0].ts),
    points: pe.length,
    lastDate: fmtDate(lastTs),
  };
}

/** 官方 PE 序列（日频）：结构与百分位算法与主表一致，只是数据源不同 */
async function officialPe(idx) {
  const url = `${CSINDEX_PE}?indexCode=${idx.code}&startDate=20160101&endDate=20991231`;
  const raw = await getJson(url, { Referer: 'https://www.csindex.com.cn/' });
  const rows = (raw?.data ?? [])
    .map((d) => ({
      ts: Date.parse(`${d.tradeDate.slice(0, 4)}-${d.tradeDate.slice(4, 6)}-${d.tradeDate.slice(6, 8)}T00:00:00Z`),
      value: d.peg,
    }))
    .filter((p) => Number.isFinite(p.ts) && Number.isFinite(p.value) && p.value > 0);
  if (rows.length === 0) throw new Error(`${idx.name}(${idx.code}) 官方 PE 序列为空`);

  // 该接口会把「基准日」当成第一个点塞进来（932000 给 2016-01-01，与下一行相隔 7 年），
  // 不剔掉会让 5/10 年窗口误判为「历史充足」，算出假百分位
  while (rows.length > 1 && rows[1].ts - rows[0].ts > 60 * 24 * 3600 * 1000) rows.shift();

  const lastTs = rows[rows.length - 1].ts;
  const current = rows[rows.length - 1].value;
  return {
    code: idx.code,
    name: idx.name,
    pe: round(current),
    pePct: Object.fromEntries(WINDOWS.map((y) => [`y${y}`, percentile(rows, current, y, lastTs)])),
    startDate: fmtDate(rows[0].ts),
    points: rows.length,
    lastDate: fmtDate(lastTs),
    source: '中证指数官方「中证估值」PE（indexCsiDsPe），与主表口径不同',
  };
}

// 国债序列取不到时：主表照常输出（ERP/综合分位为 null），并在产物里写明原因，页面显示「—」
let bond = [];
let bondError = null;
try {
  bond = await fetchBondY10();
  console.log(`[国债] 10 年期收益率 ${bond.length} 个交易日，最后 ${fmtDate(bond.at(-1).ts)} = ${bond.at(-1).value}%`);
} catch (e) {
  bondError = e.message;
  console.warn(`[国债] 取数失败，ERP / 综合分位将留空：${bondError}`);
}

const items = [];
for (const idx of INDICES) {
  const row = await one(idx, bond);
  console.log(
    `${row.name.padEnd(8)} PE ${String(row.pe).padStart(7)} 综合 ${String(row.score).padStart(5)}` +
      ` [${row.scoreRange ? row.scoreRange.join(' ~ ') : '—'}] | PB ${String(row.pb).padStart(5)} PB ${row.pbPct.y5}%` +
      ` | ERP ${row.erp}% (${row.erpPct.y5}%) | ROE ${row.roe}% (${row.roeDelta >= 0 ? '+' : ''}${row.roeDelta}pt)`,
  );
  items.push(row);
}

const supplement = [];
for (const idx of OFFICIAL_PE) {
  const row = await officialPe(idx);
  console.log(
    `[补充] ${row.name.padEnd(8)} PE ${String(row.pe).padStart(6)} / ${JSON.stringify(row.pePct)}  (${row.startDate} 起, ${row.points} 点)`,
  );
  supplement.push(row);
}

const lastDate = [...items, ...supplement].map((i) => i.lastDate).sort().at(-1);
const payload = {
  updatedAt: lastDate,
  generatedAt: new Date().toISOString(),
  source: '蛋卷基金 指数估值接口（danjuanfunds.com）+ 东方财富国债收益率（RPTA_WEB_TREASURYYIELD）',
  frequency: '周频采样（每周 1 个点），PE 为 PE-TTM',
  percentileNote: '百分位 = 窗口内「历史估值 ≤ 当前估值」的比例；窗口历史不完整则记为 null（界面显示「—」）',
  weights: {
    ...WEIGHTS,
    label: 'PB 35% + PE 35% + 股债性价比 30%（反向）',
    honesty: '权重是设定值，没有可审计的回测证明它最优；区间列给出 PB/PE 在 20/50 ↔ 50/20 摆动时的上下界',
  },
  bond: bond.length
    ? {
        label: BOND.label,
        value: bond.at(-1).value,
        date: fmtDate(bond.at(-1).ts),
        points: bond.length,
        source: BOND.source,
        error: null,
      }
    : { label: BOND.label, value: null, date: null, points: 0, source: BOND.source, error: bondError },
  items,
  supplement,
  uncovered: UNCOVERED,
};

await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
console.log(`\n写入 ${OUT}（数据日 ${lastDate}，${items.length} 个指数）`);
