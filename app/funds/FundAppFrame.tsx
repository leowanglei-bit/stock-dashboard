'use client';

/**
 * 场外基金页面：把 real-time-fund（独立仓库、部署在 /real-time-fund/）以 iframe 嵌进本站外壳。
 *
 * 为什么用 iframe 而不是复制代码：基金站有 80+ 组件、自己的取数与 PWA，复制过来就是两套要同步维护的代码；
 * 同源嵌入后 localStorage 天然共享（基金自选/持仓两边都读得到），升级只需重新部署 real-time-fund。
 *
 * 加载态不能只靠 onLoad：iframe 可能在 React 挂载前就 load 完，onLoad 就永远不会来
 * （线上实测过——遮罩一直盖在已渲染的内容上）。所以挂载时先查 readyState，再短轮询兜底；
 * 跨域读不到 contentDocument 时交回 onLoad。CSS 里遮罩还压在 iframe 下层做最后保险。
 */
import { useEffect, useRef, useState } from 'react';
import { FUND_APP_URL, fundAppUrl, type ThemeMode } from '@/src/lib/fundApp';
import styles from './FundAppFrame.module.css';

export default function FundAppFrame() {
  const [loaded, setLoaded] = useState(false);
  const [theme, setTheme] = useState<ThemeMode>('dark');
  const frameRef = useRef<HTMLIFrameElement>(null);

  // 主题跟随外壳：外壳切主题时只改 body 的 theme-light 类，这里观察它
  useEffect(() => {
    const read = () =>
      setTheme(document.body.classList.contains('theme-light') ? 'light' : 'dark');
    read();
    const observer = new MutationObserver(read);
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const el = frameRef.current;
    if (!el) return;

    const isReady = () => {
      try {
        return el.contentDocument?.readyState === 'complete';
      } catch {
        // 跨域：读不到 document，交给 onLoad
        return true;
      }
    };

    if (isReady()) {
      setLoaded(true);
      return;
    }

    const timer = setInterval(() => {
      if (isReady()) {
        setLoaded(true);
        clearInterval(timer);
      }
    }, 400);
    // 兜底：最迟 12s 撤遮罩，宁可少个提示也不挡内容
    const failsafe = setTimeout(() => setLoaded(true), 12000);

    return () => {
      clearInterval(timer);
      clearTimeout(failsafe);
    };
  }, []);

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
          ref={frameRef}
          className={styles.frame}
          src={fundAppUrl(theme)}
          title="场外基金实时估值与持仓收益"
          onLoad={() => setLoaded(true)}
        />
      </div>
    </div>
  );
}
