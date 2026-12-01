# AGENTS.md — stock-dashboard

> 本文件供 AI agent 与协作者阅读。所有命令与基线均为**实测记录**，不是推测。
> 基线采集：2026-10-22，macOS 26.6.2（Vite 时代）；2026-11-16 迁移到 Next.js 后重测。
> **维护约定**：只在①门禁数字变 ②目录/路由结构变 ③约束或禁改区变 时更新本文件；
> 文案、样式、组件内部实现与踩坑过程一律不写这里（写代码注释）。文档改动单独用 `docs:` 提交。

## 1. 这是什么

股票看板。纯前端（浏览器端直连 Supabase ＋ 新浪/腾讯行情 API ＋ 服务器下发的静态数据集），静态导出后部署到 GitHub Pages。
**静态数据集（A 股清单、宽基估值）只放 `public/data/`，由服务器静态下发，不进 JS bundle。**
仓库里另有 `server/`（历史遗留的 Python 本地服务），前端构建与部署**不依赖**它。

## 2. 技术栈

- 框架：**Next.js 16 App Router ＋ React 19 ＋ TypeScript**，`output: 'export'`（纯静态，**没有** Node 运行时、没有 SSR/ISR/Server Actions）
- UI：**Ant Design 6**（cssinjs 运行时注入，主题由 `ConfigProvider` 控制）＋ **Tailwind CSS 3**（颜色全部映射到 `src/index.css` 的 CSS 变量）＋ 既有 CSS Modules
- 字体：`next/font/local` 自托管 Inter（`app/fonts/*.woff2`），构建与运行都不访问 Google Fonts
- 数据：`@supabase/supabase-js`、`src/data/sinaApi.ts`（新浪/腾讯行情）、
  `public/data/stocks.json`（A 股清单，`scripts/gen_stock_db.py` 生成）、
  `public/data/index-valuation.json`（宽基估值，`scripts/fetch_index_valuation.mjs`／`npm run refresh:valuation` 生成）。
  **两个数据集都是部署后由服务器下发的静态文件，页面运行时 fetch（`src/lib/dataSource.ts`），绝不 import 成模块**；
  换服务器只需 `NEXT_PUBLIC_DATA_BASE_URL` 指向对象存储/CDN 的公开目录（需同名文件）。
  页面不请求外网（除行情 API、Supabase、数据集）；中证2000 无蛋卷序列，PE 改走中证官方
  `perf/indexCsiDsPe`，口径不同故单独区块输出，**不要并进主表**
- 工具链：`eslint`（flat config）＋ `typescript-eslint`
- 部署：GitHub Actions → `next build` → 上传 `out/` → GitHub Pages（子路径 `/stock-dashboard/`）；
  `schedule` 每天 05:40 CST 先跑 `refresh:valuation` 再构建（push 构建不跑，避免外网接口挡住发布）
- **已移除（2026-11-16 Vite 清理，见 git 历史）**：`index.html`、`vite.config.ts`、`src/main.tsx`、
  `tsconfig.app.json`、`tsconfig.node.json`，以及 devDependencies 里的 `vite` / `@vitejs/plugin-react`
- `next-env.d.ts` 由 Next 自动生成：`next dev` 会把它改成 `.next/dev/types/...`、`next build` 又改回
  `.next/types/...` ⇒ 跑完 dev 后 `git status` 出现这一行改动是正常的，**不要手工编辑**，也不必提交

## 3. 目录

```
app/            layout.tsx（AppShell 外壳）/ page.tsx（/ 自选）/ settings/ / about/ / not-found.tsx
                holdings/（page.tsx 只管 metadata；HoldingsBoard.tsx 客户端：持仓表 + 风险旗标 + 净值回撤）
                broad/（page.tsx 只管 metadata；ValuationBoard.tsx 是客户端的表 + 运行时取数）
                funds/（page.tsx 只管 metadata；FundAppFrame.tsx 以同源 iframe 嵌入 real-time-fund）
                globals.css / fonts
src/            App.tsx（DashboardProvider：全部业务状态）
                store/context.ts（Context + useDashboard）
                components/（AppShell 外壳、SiteHeader 全局顶栏、BoardToolbar 自选页工具条、
                             SectionGroup、BoardCard、StockRow、AddStockForm、Modal、ToastContainer）
                hooks/ lib/（assets.ts、dataSource.ts、fundApp.ts、supabase.ts）types/ data/ index.css / App.module.css
server/         app.py ＋ data.db ＋ requirements.txt ＋ supabase.sql（历史遗留，未参与构建）
scripts/        构建与辅助脚本（fetch_index_valuation.mjs、gen_stock_db.py、fetch_holdings.py）
public/data/    服务器下发的静态数据集：stocks.json（A 股清单）、index-valuation.json（宽基估值）、
                holdings.json（同花顺记账本持仓快照，仅本地生成，CI 不刷新）
data/           boards.json（4 KB，小型兜底数据，git 忽略）
out/            静态导出产物（勿手改，git 忽略）
next.config.ts / tailwind.config.mjs / postcss.config.mjs / tsconfig.json / eslint.config.js
```

## 4. 门禁（改完必跑）

```bash
npm run build                 # = next build（静态导出到 out/）
npm run lint                  # = eslint .
```

取退出码不要接管道：`npm run build > /tmp/b.log 2>&1; echo EXIT=$?`

### 基线（2026-11-16 迁移后实测）

| 命令 | 结果 |
|---|---|
| `npm run build` | **EXIT=0** ✅（`output: 'export'`，产物在 `out/`；默认与 `NEXT_PUBLIC_BASE_PATH=/stock-dashboard` 两种模式均通过） |
| `npm run lint` | **EXIT=1**，**15 errors / 0 warnings**（迁移前基线 21；多路由改造后仍无新增，且因 `no-unused-vars` 改为忽略 `_` 前缀参数而下降） |

**所以 build 是绿的、lint 是红的（历史债务）。** 已知错误类型：
`@typescript-eslint/no-explicit-any`（集中在 `src/data/*` 与 `src/lib/supabase.ts`）、
`react-hooks/refs`（`src/hooks/useRealtimePrices.ts` 在 render 期写 ref）、`no-useless-assignment`。

**lint 的判据是「不新增错误」，不是「归零」。** 动手前先记下失败条数（当前 **15**）与失败规则名；
改完只允许这组数字变小或不变。顺手修掉的要同步下调基线，否则下次会漏判。

## 5. 本地起服务

```bash
npm run dev                                       # next dev，默认 http://localhost:3000
npm run build && npm run preview                  # 静态预览 out/：http://localhost:4173
NEXT_PUBLIC_BASE_PATH=/stock-dashboard npm run build   # 构建 Pages 子路径版
```

GitHub Pages 走子路径时资源前缀靠 `NEXT_PUBLIC_BASE_PATH` 注入 `basePath`/`assetPrefix`；
**本地 dev 不要设这个变量**，否则资源会 404。

## 6. 禁改区

| 路径 | 原因 |
|---|---|
| `out/**`、`.next/**` | 构建产物 |
| `data/boards.json` | 兜底数据，改动前先确认来源与影响面（只有 4 KB，可能是手工维护的清单） |
| Supabase 集成（`src/lib/supabase.ts`、`server/supabase.sql`） | **不得擅自移除或替换 Supabase**——用户明示：移除前必须先问 |
| `app/fonts/*.woff2` | 字体二进制，替换需同步 `app/layout.tsx` 的 `localFont` 声明 |

## 7. 已知约束

- 无单元测试（**没有** test 脚本），验收 = build（必过）＋ lint（不新增）＋ 目标页面手点一遍
- **业务状态只有一处**：`src/App.tsx` 的 `DashboardProvider`（板块、行情、Supabase 同步、主题）。
  页面只能通过 `useDashboard()` 读取与操作；**不要**在页面里另起 state 存板块数据，
  否则切路由会重建、行情轮询会重复。
- **新增页面＝两处**：建 `app/<name>/page.tsx`，并在 `src/components/AppShell.tsx` 的 `NAV` 里加一项
  （图标 + `href` + 文案）；侧栏高亮按 `usePathname()` 精确匹配 `href`。
- **「场外」（`/funds`）是 iframe 嵌入，不是本站代码**：real-time-fund 是独立仓库、独立部署在同域
  `/real-time-fund/`，本仓库只负责外壳与入口。地址唯一来源是 `src/lib/fundApp.ts` 的 `FUND_APP_URL`
  （默认同源相对路径，`NEXT_PUBLIC_FUND_APP_URL` 可覆盖），嵌页地址由 `fundAppUrl(theme)` 生成
  `?embed=1&theme=light|dark`；被嵌入方据此隐藏自身品牌/页脚并跟随主题。**不要把基金代码复制进本仓库**——
  两套代码必然分叉，升级只需重部署 real-time-fund。同源意味着两边 localStorage 互通，键名必须不冲突
  （本站 `stock_*`；基金站 `funds`/`holdings`/`theme`）。
  窄屏保留基金站自己的精简顶栏（其「添加」按钮本就宽 0 不可见），不要试图整块隐掉——会留一条空白玻璃带。
- **UI 归属**：`SiteHeader`＝全局顶栏（汉堡 / 品牌 / 消息 / 个人中心，全路由一致，只放站点级入口）；
  `BoardToolbar`＝「自选」页工具条（行情 / 刷新类按钮），只由 `app/page.tsx` 渲染，别加进 SiteHeader。
- **布局与侧栏**：外壳纵向——顶栏是第一行、横贯整宽，`.body` 才是「侧栏 + 内容」的横向容器；
  折叠侧栏＝不渲染 `<aside>`，别用 CSS 压宽度（品牌在顶栏，侧栏没有 logo 行）。
- **静态资源**：`public/Icon-60@3x.png` 是站点图标与顶栏 logo 的唯一来源，路径走
  `src/lib/assets.ts` 的 `SITE_ICON`/`asset()`（裸 `<img>` 不带 `basePath`，子路径部署会 404）。
- **持仓快照**：`public/data/holdings.json` 只由 `scripts/fetch_holdings.py` 生成（读 Hermes 的
  TZZB OAuth 令牌，调 MCP 的 `promptAccountSelection`/`queryStockPosition`/`queryPnlSummary`），
  **CI 不生成、前端不直连账本、任何令牌都不许进前端**；要更新就本地重跑并提交，页面显示快照的
  数据日与生成时间。逐只当日盈亏按涨跌幅折算，KPI 当日盈亏取账本口径（两者允许小额差异）；
  负成本标的（江阴银行）浮动盈亏/比例显示「—」且不计入合计，别在页面上「修正」成数字。
- **数据集**：A 股清单与宽基估值只经 `src/lib/dataSource.ts` 的 `fetchDataset()` 从服务器取
  （`DATA_BASE` 默认同源 `/data`，`basePath` 已含）；**不要再 import 成模块、塞回 `src/data/` 或内联进 bundle**——
  迁走它们就是为了不让数据撑大首屏 JS（实测 1600→1259 KB）。取数失败必须落到界面提示，不许静默空列表。
- 业务状态读 localStorage（板块、主题、刷新间隔），必须**水合后**再渲染：`AppShell` 用
  `useSyncExternalStore` 判断客户端，首屏只吐一个 loading 占位。别把 provider 挪到预渲染路径上，
  否则静态导出会因 `localStorage` 未定义而失败。
- antd 样式是 cssinjs 运行时注入，**外部 CSS 覆盖 `.ant-*` 常常失效**（优先级/注入顺序），
  要改组件外观优先用组件 props（如 `Modal` 的 `styles.container`）
- 主题色只有一处真源：`src/index.css` 的 CSS 变量；Tailwind 与 antd token 都映射到它，别另起一套色板
- 前端与 `server/` 是两个独立进程，改动跨端时两端都要起一遍，别只验前端

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
