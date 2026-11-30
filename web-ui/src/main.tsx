import React from 'react';
import ReactDOM from 'react-dom/client';
import { ThemeProvider } from 'next-themes';

import App from './App';
import { TooltipProvider } from '@/components/ui/tooltip';
import { aparienciaActual, cargarConfiguracion } from './configuracion';
import './index.css';

/** Where each user's theme choice is remembered (also read by index.html). */
const CLAVE_TEMA = 'vectorizador:tema';

// Defaults and brand first (a short wait at most), so the page starts with the
// administrator's values, colour and default theme.
void cargarConfiguracion().finally(() => {
  ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
    <React.StrictMode>
      {/* Each user picks light, dark or "system"; `.dark` on <html> drives the tokens.
          Visitors who have not picked one get the theme set in the panel. */}
      <ThemeProvider attribute="class" defaultTheme={aparienciaActual().tema} enableSystem storageKey={CLAVE_TEMA} disableTransitionOnChange>
        <TooltipProvider>
          <App />
        </TooltipProvider>
      </ThemeProvider>
    </React.StrictMode>,
  );
});
