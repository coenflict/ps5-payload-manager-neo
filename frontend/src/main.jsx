import './polyfills.js'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { RepositoryProvider } from './contexts/RepositoryContext'
import ErrorBoundary from './components/ui/ErrorBoundary'
import './i18n'
import { UpdatesProvider } from './contexts/UpdatesContext'
import { trackInputMode } from './utils/inputMode'

trackInputMode()

// Setup global uncaught error display before anything else runs
if (typeof window !== 'undefined') {
  const escapeHtml = (str) => {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  };

  const showGlobalError = (title, err) => {
    try {
      let container = document.getElementById('ps5-global-error-overlay');
      if (!container) {
        container = document.createElement('div');
        container.id = 'ps5-global-error-overlay';
        container.style.cssText =
          'position:fixed;top:0;left:0;right:0;bottom:0;background:#0C1226;color:#F4F6FB;padding:48px 24px;font-family:"Sofia Sans",system-ui,sans-serif;font-size:20px;z-index:9999999;overflow:auto;line-height:1.5;box-sizing:border-box;';
        const target = document.body || document.documentElement;
        if (target) {
          target.appendChild(container);
        } else {
          window.addEventListener('DOMContentLoaded', () => {
            (document.body || document.documentElement).appendChild(container);
          });
        }
      }
      const rawMsg = err?.stack || err?.message || String(err || 'Unknown error');
      const safeTitle = escapeHtml(title);
      const safeMsg = escapeHtml(rawMsg);
      container.innerHTML = `
        <div style="max-width:900px;margin:0 auto;">
          <div style="font-size:36px;line-height:1.1;font-weight:700;color:#F4F6FB;margin-bottom:16px;">${safeTitle}</div>
          <div style="color:#A9B4D0;margin-bottom:20px;">Payloads that are running are not affected. Reload the page first. If the error comes back, clear the settings saved in this browser.</div>
          <div style="background:rgba(4,7,18,0.5);border:1px solid #2A3560;border-radius:10px;padding:16px;color:#FF7A7E;font:14px/1.5 monospace;white-space:pre-wrap;word-break:break-word;overflow:auto;max-height:300px;margin-bottom:24px;">${safeMsg}</div>
          <button onclick="window.location.reload()" style="background:#0070D1;color:#fff;border:0;padding:14px 22px;margin:0 12px 12px 0;border-radius:10px;font:600 18px inherit;font-family:inherit;cursor:pointer;">Reload page</button>
          <button onclick="try{localStorage.clear();sessionStorage.clear();}catch(e){}window.location.reload();" style="background:rgba(255,255,255,0.1);color:#F4F6FB;border:0;padding:14px 22px;border-radius:10px;font:600 18px inherit;font-family:inherit;cursor:pointer;">Clear saved settings and reload</button>
        </div>
      `;
    } catch (e) {
      console.error('Failed to show global error overlay:', e);
    }
  };

  window.addEventListener('error', (event) => {
    console.error('Global error caught:', event);
    showGlobalError(
      `Uncaught Error: ${event.message || 'Error'}`,
      event.error || `${event.filename || 'unknown'}:${event.lineno || 0}:${event.colno || 0}`
    );
  });

  window.addEventListener('unhandledrejection', (event) => {
    console.error('Unhandled rejection caught:', event);
    showGlobalError('Unhandled Promise Rejection', event.reason);
  });
}

createRoot(document.getElementById('root')).render(
  <ErrorBoundary>
    <StrictMode>
      <RepositoryProvider>
        <UpdatesProvider>
          <App />
        </UpdatesProvider>
      </RepositoryProvider>
    </StrictMode>
  </ErrorBoundary>,
)

if (typeof window !== 'undefined' && window.applicationCache) {
  try {
    window.applicationCache.addEventListener(
      'updateready',
      () => {
        try {
          if (window.applicationCache.status === window.applicationCache.UPDATEREADY) {
            window.applicationCache.swapCache();
            const lastReload = Number(sessionStorage.getItem('last_appcache_reload') || 0);
            if (Date.now() - lastReload > 8000) {
              sessionStorage.setItem('last_appcache_reload', String(Date.now()));
              window.location.reload();
            }
          }
        } catch (e) {
          console.warn('applicationCache swapCache failed:', e);
        }
      },
      false
    );
  } catch (e) {
    console.warn('applicationCache listener registration failed:', e);
  }
}
