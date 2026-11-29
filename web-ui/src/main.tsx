import React from 'react';
import ReactDOM from 'react-dom/client';
import { ThemeProvider } from 'next-themes';

import App from './App';
import { TooltipProvider } from '@/components/ui/tooltip';
import './index.css';

/** Where each user's theme choice is remembered (also read by index.html). */
const CLAVE_TEMA = 'vectorizador:tema';

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    {/* Each user picks light, dark or "system"; `.dark` on <html> drives the tokens. */}
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem storageKey={CLAVE_TEMA} disableTransitionOnChange>
      <TooltipProvider>
        <App />
      </TooltipProvider>
    </ThemeProvider>
  </React.StrictMode>,
);
