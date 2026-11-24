import type { Metadata } from 'next';
import '@/styles/desktop.css';

export const metadata: Metadata = {
  title: 'Aha Hunter · 桌面工作台',
  description: 'Aha Hunter V3 桌面端画布视觉基线',
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="zh-CN"><body>{children}</body></html>;
}
