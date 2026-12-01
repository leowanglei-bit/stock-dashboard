import type { Metadata } from 'next';
import HoldingsBoard from './HoldingsBoard';

export const metadata: Metadata = {
  title: '持仓 · 灵犀茶馆',
  description: '同花顺记账本持仓快照：账户总资产、持仓明细、浮动盈亏、集中度与净值回撤',
};

/**
 * 路由入口只负责 metadata：数据是服务器下发的静态数据集 public/data/holdings.json
 * （本地 scripts/fetch_holdings.py 生成），构建产物里不含持仓数据本身。
 */
export default function HoldingsPage() {
  return <HoldingsBoard />;
}
