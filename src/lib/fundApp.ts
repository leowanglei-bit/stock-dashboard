/**
 * 场外基金应用地址（real-time-fund 独立仓库，部署在 GitHub Pages 的 /real-time-fund/）。
 *
 * 默认走**同源相对路径**：本站与它同域不同目录，同源意味着两边 localStorage 互通，
 * 基金自选/持仓在站内嵌页里读到的就是同一份数据（键名不冲突：本站 stock_*，
 * 基金站 funds / holdings / theme / customSettings）。
 *
 * NEXT_PUBLIC_FUND_APP_URL 可覆盖（本地预览时指向线上地址，避免 404）。
 */
export const FUND_APP_URL = process.env.NEXT_PUBLIC_FUND_APP_URL ?? '/real-time-fund/';

export type ThemeMode = 'dark' | 'light';

/**
 * 嵌页地址：带上 embed=1（基金站据此隐藏自身品牌/页脚）与外壳当前主题，
 * 让内嵌页首帧就用同一套亮暗色，而不是各存各的 theme。
 */
export function fundAppUrl(theme: ThemeMode): string {
  const url = new URL(FUND_APP_URL, 'http://localhost');
  url.searchParams.set('embed', '1');
  url.searchParams.set('theme', theme);
  return `${url.pathname}${url.search}${url.hash}`;
}
