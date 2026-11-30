import type { Metadata } from 'next';
import FundAppFrame from './FundAppFrame';

export const metadata: Metadata = {
  title: '场外基金 · 灵犀茶馆',
  description: '场外基金盘中估值、持仓收益与前十大重仓股追踪',
};

/**
 * 路由只负责 metadata：真正的应用是 real-time-fund（独立仓库、独立部署），
 * 这里以 iframe 嵌入外壳，不复制代码、不重复维护。
 */
export default function FundsPage() {
  return <FundAppFrame />;
}
