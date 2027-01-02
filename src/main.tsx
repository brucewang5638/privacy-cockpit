import React from 'react';
import ReactDOM from 'react-dom/client';
import './utils/browserPreviewShim';
import { initSongsongAmbient } from './services/songsongAmbient';
import { reloadUiTimeDisplayPreference } from './stores/shell/useUiConfigStore';
import { installTauriEventCleanupGuard, subscribeTauriEvent } from './utils/tauriEventListener';
import {
  captureError,
  initErrorReporter,
  recordFrontendStage,
} from './utils/errorReporter';
import { setBootSplashStage } from './utils/bootSplash';
import { applyPlatformLayoutSnapshot, hydrateUiPreferences } from './utils/uiPreferences';
import { applyDurableUiSnapshot, hydrateDurableUiSettings } from './utils/durableUiSettings';
import { installAppScrollbars } from './utils/appScrollbars';

const isMascotPerch =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('mascotPerch') === '1';

if (isMascotPerch) {
  void (async () => {
    const { MascotPerchWindow } = await import('./components/mascot/MascotPerchWindow');
    const rootElement = document.getElementById('root');
    if (!rootElement) throw new Error('Root element not found');
    ReactDOM.createRoot(rootElement).render(
      <React.StrictMode>
        <MascotPerchWindow />
      </React.StrictMode>,
    );
  })().catch((error) => {
    console.error('[MascotPerch] mount failed:', error);
  });
} else {
  initSongsongAmbient();
  void import('./styles/scrollbars.css');
  void import('./components/remote-environment/RemoteEnvironment.css');
  initErrorReporter();
  recordFrontendStage('script_loaded');
  setBootSplashStage('script_loaded');
  void (async () => {
    const [{ initI18n }, { AppRuntimeGuard }, { FrontendMountMarker }, { default: App }] =
      await Promise.all([
        import('./i18n'),
        import('./components/AppRuntimeGuard'),
        import('./components/BootReadyMarker'),
        import('./App'),
      ]);
    void initI18n();

    const rootElement = document.getElementById('root');
    if (!rootElement) {
      throw new Error('Root element not found');
    }

    recordFrontendStage('react_mount_start');
    installTauriEventCleanupGuard();
    const disposeScrollbars = installAppScrollbars();
    import.meta.hot?.dispose(disposeScrollbars);
    ReactDOM.createRoot(rootElement).render(
      <React.StrictMode>
        <AppRuntimeGuard>
          <App />
          <FrontendMountMarker />
        </AppRuntimeGuard>
      </React.StrictMode>,
    );

    // Durable preferences hydrate in the background; never block the first render.
    void hydrateUiPreferences();
    subscribeTauriEvent<Parameters<typeof applyDurableUiSnapshot>[0]>('ui-preferences:updated', (event) => {
      applyDurableUiSnapshot(event.payload);
      applyPlatformLayoutSnapshot(event.payload);
    });
    window.addEventListener('agtools:ui-time-display-changed', reloadUiTimeDisplayPreference);
    void hydrateDurableUiSettings().catch((error) => console.warn('[UI preferences]', error));
  })().catch((error) => {
    window.dispatchEvent(new Event('cockpit:boot-failed'));
    captureError(error, { source: 'frontend_boot', phase: 'startup' });
  });
}
