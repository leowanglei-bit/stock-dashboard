'use client';

/**
 * 场外基金页面：把 real-time-fund（独立仓库、部署在 /real-time-fund/）以 iframe 嵌进本站外壳。
 *
 * 为什么用 iframe 而不是复制代码：基金站有 80+ 组件、自己的取数与 PWA，复制过来就是两套要同步维护的代码；
 * 同源嵌入后 localStorage 天然共享（基金自选/持仓两边都读得到），升级只需重新部署 real-time-fund。
 */
import { useState } from 'react';
import { FUND_APP_URL } from '@/src/lib/fundApp';
import styles from './FundAppFrame.module.css';

export default function FundAppFrame() {
  const [loaded, setLoaded] = useState(false);

  return (
    <div className={styles.page}>
      <div className={styles.bar}>
        <span className={styles.hint}>场外基金 · 盘中估值 / 持仓收益 / 重仓追踪</span>
        <a className={styles.link} href={FUND_APP_URL} target="_blank" rel="noreferrer">
          新窗口打开 ↗
        </a>
      </div>

      <div className={styles.frameWrap}>
        {!loaded && <div className={styles.loading}>正在加载场外基金…</div>}
        <iframe
          className={styles.frame}
          src={FUND_APP_URL}
          title="场外基金实时估值与持仓收益"
          onLoad={() => setLoaded(true)}
        />
      </div>
    </div>
  );
}
