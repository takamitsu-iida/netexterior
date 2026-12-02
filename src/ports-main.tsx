import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AppHeader } from './AppHeader.tsx';
import { PortGuide } from './PortGuide.tsx';
import './styles.css';

const root = document.getElementById('root');
if (!root) throw new Error('Application root not found.');

createRoot(root).render(
  <StrictMode>
    <div className="app-shell">
      <AppHeader app="ports" />
      <PortGuide />
    </div>
  </StrictMode>,
);
