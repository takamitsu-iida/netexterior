import { Box } from 'lucide-react';

export function AppHeader({ app }: { app: 'rack' | 'ports' }) {
  return (
    <header className="app-header">
      <div className="brand-mark"><Box size={20} aria-hidden="true" /></div>
      <div className="brand-copy"><strong>NetExterior</strong><span>{app === 'rack' ? 'ラック配置の検証' : 'ポート案内の検証'}</span></div>
      <nav className="app-nav" aria-label="アプリ一覧">
        <a href={import.meta.env.BASE_URL} aria-current={app === 'rack' ? 'page' : undefined}>ラック配置</a>
        <a href={`${import.meta.env.BASE_URL}ports/`} aria-current={app === 'ports' ? 'page' : undefined}>ポート案内</a>
      </nav>
      <div className="header-note"><span className="header-dot" /> CATALYST MVP <span className="header-divider">|</span> 保存なし・概略表示</div>
    </header>
  );
}
