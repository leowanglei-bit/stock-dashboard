'use client';

/**
 * 宽基估值表：数据不打进 bundle，运行时从服务器取 data/index-valuation.json
 * （由 scripts/fetch_index_valuation.mjs 生成，CI 每天刷新）。
 * 本页是纯静态导出，没有 SSR，所以首帧必有 loading 态。
 *
 * 两个视图：
 *  - 综合分位：PB/PE/股债三因子分位加权（35/35/30）＋权重敏感性区间＋隐含 ROE 同比
 *  - PE·PB 明细：1/3/5/10 年多窗口原始分位（原有表）
 * 派生字段全部由数据推导，页面不维护任何人工口径数字（口径差文案除外，带日期）。
 */

import { useEffect, useMemo, useState } from 'react';
import styles from './page.module.css';
import { fetchDataset } from '@/src/lib/dataSource';

type Window = 'y1' | 'y3' | 'y5' | 'y10';
const WINDOWS: Window[] = ['y1', 'y3', 'y5', 'y10'];
const WINDOW_LABEL: Record<Window, string> = { y1: '1年', y3: '3年', y5: '5年', y10: '10年' };

type PctMap = Record<Window, number | null>;

interface ValuationRow {
  code: string;
  name: string;
  pe: number;
  pb: number;
  pePct: PctMap;
  pbPct: PctMap;
  erp: number | null;
  erpPct: PctMap;
  roe: number | null;
  roePrev: number | null;
  roeDelta: number | null;
  score: number | null;
  scoreRange: [number, number] | null;
  score10: number | null;
  startDate: string;
  points: number;
  lastDate: string;
}

interface SupplementRow {
  code: string;
  name: string;
  pe: number;
  pePct: PctMap;
  startDate: string;
  points: number;
  lastDate: string;
  source: string;
}

interface UncoveredRow {
  code: string;
  name: string;
  reason: string;
}

interface ValuationData {
  updatedAt: string;
  generatedAt: string;
  source: string;
  frequency: string;
  percentileNote: string;
  weights?: { pb: number; pe: number; erp: number; label: string; honesty: string };
  bond?: { label: string; value: number | null; date: string | null; points: number; source: string; error: string | null };
  items: ValuationRow[];
  supplement: SupplementRow[];
  uncovered: UncoveredRow[];
}

type View = 'score' | 'detail';

const pctValue = (row: ValuationRow) =>
  row.pePct.y10 ?? row.pePct.y5 ?? row.pePct.y3 ?? row.pePct.y1 ?? 999;

const toneOf = (value: number) => (value <= 30 ? styles.low : value >= 70 ? styles.high : styles.mid);

/** 百分位色块：低估绿、高估红。用固定色，不跟「涨绿跌红/涨红跌绿」的行情配色走
 *  invert=true 用于「越高越有吸引力」的指标（股债性价比）：高分位是绿，低分位是红 */
function Pct({ value, invert = false }: { value: number | null; invert?: boolean }) {
  if (value === null) {
    return (
      <span className={styles.na} title="该窗口历史不完整，不计算百分位">
        —
      </span>
    );
  }
  const tone = invert
    ? value <= 30
      ? styles.high
      : value >= 70
        ? styles.low
        : styles.mid
    : toneOf(value);
  return <span className={`${styles.pct} ${tone}`}>{Math.round(value)}%</span>;
}

/** 综合分位：数值 + 权重区间条。区间体现「权重是设定值，不是最优解」 */
function Score({ row }: { row: ValuationRow }) {
  if (row.score == null) {
    return <span className={styles.na}>—</span>;
  }
  const [lo, hi] = row.scoreRange ?? [row.score, row.score];
  const width = Math.max(2, hi - lo);
  const tone = row.score <= 30 ? '#10b981' : row.score >= 70 ? '#ef4444' : 'var(--text-muted)';
  const range = hi - lo < 1 ? `${lo.toFixed(1)}–${hi.toFixed(1)}` : `${lo.toFixed(0)}–${hi.toFixed(0)}`;
  return (
    <div className={styles.scoreCell}>
      <span className={`${styles.scoreNum} ${toneOf(row.score)}`}>{row.score.toFixed(1)}</span>
      <span
        className={styles.track}
        title={`权重区间 ${lo.toFixed(1)} ~ ${hi.toFixed(1)}（PB/PE 权重在 20/50 ↔ 50/20 摆动）；竖线＝当前 35/35/30`}
      >
        <span className={styles.trackFill} style={{ left: `${lo}%`, width: `${width}%`, background: tone }} />
        <span className={styles.trackDot} style={{ left: `${row.score}%`, background: tone }} />
      </span>
      <span className={styles.rangeText}>{range}</span>
    </div>
  );
}

/** 隐含 ROE 同比：只标方向（↑/↓），不做好坏染色——ROE 下滑可能是周期见底而非恶化 */
function RoeDelta({ row }: { row: ValuationRow }) {
  if (row.roe == null) return <span className={styles.na}>—</span>;
  const d = row.roeDelta;
  return (
    <div className={styles.roeCell}>
      <span className={styles.cur}>{row.roe.toFixed(2)}%</span>
      <span className={styles.delta} title="隐含 ROE = PB/PE 的同比变动；只标方向，不做归因">
        {d == null ? '—' : `${d > 0 ? '↑' : d < 0 ? '↓' : '='}${Math.abs(d).toFixed(2)}pt`}
      </span>
    </div>
  );
}

export default function ValuationBoard() {
  const [data, setData] = useState<ValuationData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>('score');

  useEffect(() => {
    let alive = true;
    fetchDataset<ValuationData>('index-valuation.json')
      .then((d) => alive && setData(d))
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, []);

  const scoreRows = useMemo(
    () =>
      data
        ? [...data.items].sort((a, b) => (a.score ?? 999) - (b.score ?? 999))
        : [],
    [data],
  );
  const detailRows = useMemo(
    () => (data ? [...data.items].sort((a, b) => pctValue(a) - pctValue(b)) : []),
    [data],
  );

  if (error) {
    return (
      <div className={styles.wrap}>
        <div className={styles.head}>
          <div>
            <h1 className={styles.title}>宽基指数估值</h1>
            <p className={styles.sub}>估值数据（服务器）加载失败：{error}</p>
          </div>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className={styles.wrap}>
        <div className={styles.head}>
          <div>
            <h1 className={styles.title}>宽基指数估值</h1>
            <p className={styles.sub}>数据加载中…</p>
          </div>
        </div>
      </div>
    );
  }

  const w = data.weights ?? { pb: 35, pe: 35, erp: 30 };

  return (
    <div className={styles.wrap}>
      <div className={styles.head}>
        <div>
          <h1 className={styles.title}>宽基指数估值</h1>
          <p className={styles.sub}>
            数据日 {data.updatedAt} · {data.frequency} · 共 {detailRows.length} 个指数
            {data.bond?.value != null && ` · 10年国债 ${data.bond.value.toFixed(2)}%（${data.bond.date}）`}
          </p>
        </div>
        <div className={styles.legend}>
          <span className={`${styles.pct} ${styles.low}`}>≤30% 低估</span>
          <span className={`${styles.pct} ${styles.mid}`}>30–70% 中性</span>
          <span className={`${styles.pct} ${styles.high}`}>≥70% 高估</span>
        </div>
      </div>

      <div className={styles.switch} role="tablist" aria-label="表格视图">
        <button
          type="button"
          role="tab"
          aria-selected={view === 'score'}
          className={`${styles.switchBtn} ${view === 'score' ? styles.switchOn : ''}`}
          onClick={() => setView('score')}
        >
          综合分位（三因子）
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === 'detail'}
          className={`${styles.switchBtn} ${view === 'detail' ? styles.switchOn : ''}`}
          onClick={() => setView('detail')}
        >
          PE·PB 明细（多窗口）
        </button>
      </div>

      {view === 'score' ? (
        <>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th rowSpan={2} className={styles.thIndex}>
                    指数
                  </th>
                  <th rowSpan={2} className={styles.thGroup}>
                    综合分位
                    <span className={styles.thHint}>五年 · 区间＝权重敏感性</span>
                  </th>
                  <th colSpan={2} className={styles.thGroup}>
                    分位因子（五年）
                  </th>
                  <th rowSpan={2} className={styles.thGroup}>
                    股债性价比
                    <span className={styles.thHint}>分位越高＝越有吸引力</span>
                  </th>
                  <th rowSpan={2} className={styles.thGroup}>
                    隐含 ROE
                    <span className={styles.thHint}>PB/PE · 同比</span>
                  </th>
                  <th rowSpan={2} className={styles.thGroup}>
                    十年对照
                    <span className={styles.thHint}>综合分位与窗口差</span>
                  </th>
                </tr>
                <tr>
                  <th className={styles.thNum}>PB</th>
                  <th className={styles.thNum}>PE</th>
                </tr>
              </thead>
              <tbody>
                {scoreRows.map((row) => {
                  const gap = row.score != null && row.score10 != null ? row.score - row.score10 : null;
                  return (
                    <tr key={row.code}>
                      <td className={styles.tdIndex}>
                        <span className={styles.name}>{row.name}</span>
                        <span className={styles.code}>{row.code}</span>
                      </td>
                      <td className={styles.tdNum}>
                        <Score row={row} />
                      </td>
                      <td className={styles.tdNum}>
                        <Pct value={row.pbPct.y5} />
                      </td>
                      <td className={styles.tdNum}>
                        <Pct value={row.pePct.y5} />
                      </td>
                      <td className={styles.tdNum}>
                        <div className={styles.erpCell}>
                          <span className={styles.cur}>{row.erp == null ? '—' : `${row.erp.toFixed(2)}%`}</span>
                          <Pct value={row.erpPct.y5} invert />
                        </div>
                      </td>
                      <td className={styles.tdNum}>
                        <RoeDelta row={row} />
                      </td>
                      <td className={styles.tdNum}>
                        <div className={styles.erpCell}>
                          <span className={styles.cur}>{row.score10 == null ? '—' : row.score10.toFixed(1)}</span>
                          {gap != null && (
                            <span
                              className={`${styles.delta} ${Math.abs(gap) >= 15 ? styles.warn : styles.na}`}
                              title="综合分位（5年）− 综合分位（10年）；|差| ≥ 15 说明结论被窗口主导"
                            >
                              {gap > 0 ? '+' : ''}
                              {gap.toFixed(1)}
                              {Math.abs(gap) >= 15 ? ' 窗口敏感' : ''}
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className={styles.note}>
            按综合分位（五年）从低到高排序。综合分位 = PB 分位×{w.pb}% + PE 分位×{w.pe}% + (100−股债分位)×{w.erp}%；
            分位越高越贵。<strong>权重是设定值，不是回测最优</strong>，故每行给出 PB/PE 权重在 20/50 ↔ 50/20 摆动时的区间。
          </p>
        </>
      ) : (
        <>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th rowSpan={2} className={styles.thIndex}>
                    指数
                  </th>
                  <th colSpan={5} className={styles.thGroup}>
                    PE-TTM
                  </th>
                  <th colSpan={5} className={styles.thGroup}>
                    PB
                  </th>
                </tr>
                <tr>
                  <th className={styles.thNum}>现值</th>
                  {WINDOWS.map((win) => (
                    <th key={`pe-${win}`} className={styles.thNum}>
                      {WINDOW_LABEL[win]}
                    </th>
                  ))}
                  <th className={styles.thNum}>现值</th>
                  {WINDOWS.map((win) => (
                    <th key={`pb-${win}`} className={styles.thNum}>
                      {WINDOW_LABEL[win]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {detailRows.map((row) => (
                  <tr key={row.code}>
                    <td className={styles.tdIndex}>
                      <span className={styles.name}>{row.name}</span>
                      <span className={styles.code}>{row.code}</span>
                    </td>
                    <td className={`${styles.tdNum} ${styles.cur}`}>{row.pe.toFixed(2)}</td>
                    {WINDOWS.map((win) => (
                      <td key={`pe-${row.code}-${win}`} className={styles.tdNum}>
                        <Pct value={row.pePct[win]} />
                      </td>
                    ))}
                    <td className={`${styles.tdNum} ${styles.cur}`}>{row.pb.toFixed(2)}</td>
                    {WINDOWS.map((win) => (
                      <td key={`pb-${row.code}-${win}`} className={styles.tdNum}>
                        <Pct value={row.pbPct[win]} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className={styles.note}>
            按 PE 10 年百分位从低到高排序（该窗口历史不足者顺延用 5 年 / 3 年）。
            同一指数各窗口得分差越大，说明「两年 / 五年 / 十年」正在讲不同的故事，别只挑有利的那个窗口看。
          </p>
        </>
      )}

      <section className={styles.faq}>
        <h2 className={styles.faqTitle}>口径说明</h2>
        <ul className={styles.faqList}>
          <li>
            数据源：{data.source}；{data.frequency}。
          </li>
          <li>{data.percentileNote}</li>
          <li>
            股债性价比 = 100/PE − {data.bond?.label ?? '10年国债收益率'}（现 {data.bond?.value?.toFixed(2) ?? '—'}%，
            数据日 {data.bond?.date ?? '—'}，来源 {data.bond?.source ?? '—'}）。它是三因子里唯一引入「另一类资产」的指标：
            股票自身再便宜，国债收益率高时相对吸引力也会下降，所以按「分位越高＝越有吸引力」读，与 PB/PE 方向相反。
          </li>
          <li>
            综合分位权重 {w.pb}/{w.pe}/{w.erp} 是<strong>设定值，不是回测最优</strong>——没有可审计的区间与样本外结果，
            就不该声称最优，因此每行给出权重敏感性区间：区间窄（如红利）说明结论稳，区间宽（如沪深300 44–56）说明权重会改结论。
          </li>
          <li>
            隐含 ROE = PB/PE，同比看方向。PE 分位高但 PB 分位低，多半是<strong>盈利在下滑</strong>而不是价格涨贵；
            反之创业板/科创50 的 ROE 抬升会让 PE 分位显得偏高而非偏贵。这里只标方向，不替你做归因。
          </li>
          <li>
            「窗口敏感」标记：综合分位（五年）与（十年）相差 ≥15pt 时出现，说明结论主要由窗口选择决定——
            2026-12 的中证红利就是 97.6 对 73.0，五年视角说极贵，十年视角只说偏贵。
          </li>
          <li>
            数值口径与中证指数官方「中证估值」不同（<strong>2026-12-09 同日实测</strong>：上证50 −0.6%、沪深300 +2.8%、
            中证500 +27.5%、中证1000 +48.1%、科创50 +63.8%）：大盘指数两者接近，中小盘差异可达六成，
            <strong>跨来源的绝对值不可直接比较</strong>；百分位请在同一序列内看趋势。
          </li>
          <li>
            百分位越低＝该指标处在自身历史的越低位，不代表绝对便宜；<strong>本站不给仓位指令</strong>——
            分位到仓位的映射是推导值，且实测在 11 年里来回切换一百多次，噪音大于信号。不构成投资建议。
          </li>
        </ul>
      </section>

      {/* 中证2000：主数据源未覆盖，只有中证官方 PE 序列，单独成块，绝不并进主表 */}
      {data.supplement.map((row) => (
        <section key={row.code} className={styles.faq}>
          <h2 className={styles.faqTitle}>
            补充：{row.name}（{row.code}）<span className={styles.tag}>官方口径 · 仅 PE</span>
          </h2>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th className={styles.thIndex}>指标</th>
                  <th className={styles.thNum}>现值</th>
                  {WINDOWS.map((win) => (
                    <th key={`sup-${win}`} className={styles.thNum}>
                      {WINDOW_LABEL[win]}
                    </th>
                  ))}
                  <th className={styles.thNum}>数据起</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className={styles.tdIndex}>
                    <span className={styles.name}>PE-TTM</span>
                  </td>
                  <td className={`${styles.tdNum} ${styles.cur}`}>{row.pe.toFixed(2)}</td>
                  {WINDOWS.map((win) => (
                    <td key={`sup-${row.code}-${win}`} className={styles.tdNum}>
                      <Pct value={row.pePct[win]} />
                    </td>
                  ))}
                  <td className={styles.tdNum}>{row.startDate}</td>
                </tr>
                <tr>
                  <td className={styles.tdIndex}>
                    <span className={styles.name}>PB</span>
                  </td>
                  <td className={`${styles.tdNum} ${styles.na}`}>—</td>
                  {WINDOWS.map((win) => (
                    <td key={`sup-pb-${win}`} className={`${styles.tdNum} ${styles.na}`}>
                      —
                    </td>
                  ))}
                  <td className={`${styles.tdNum} ${styles.na}`}>—</td>
                </tr>
              </tbody>
            </table>
          </div>
          <ul className={`${styles.faqList} ${styles.faqAfterTable}`}>
            <li>
              来源：{row.source}。<strong>不可与上表横向比较</strong>（同上，2026-12-09 实测中证1000 差 48%）。
            </li>
            <li>该指数无公开 PB 历史序列（中证官方无 PB 接口），PB 行留空，不推算；因此也算不出综合分位。</li>
            <li>
              历史自 {row.startDate} 起（{row.points} 个交易日），故 5 年 / 10 年窗口不足，标「—」。
            </li>
          </ul>
        </section>
      ))}

      <section className={styles.faq}>
        <h2 className={styles.faqTitle}>暂未覆盖的宽基</h2>
        <ul className={styles.faqList}>
          {data.uncovered.map((u) => (
            <li key={u.code}>
              {u.name}（{u.code}）：{u.reason}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
