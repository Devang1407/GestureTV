import {useEffect, useLayoutEffect, useRef, useSyncExternalStore} from 'react';
import {App} from '@wearables-ui-toolkit/mrbd';
import {ReactRouterNavigationProvider, ReactRouterPageTransition} from '@wearables-ui-toolkit/mrbd/react-router';
import {BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate} from 'react-router-dom';
import {dragModeEnabled, installDragBack} from './dragBack';
import {detectWristSensor, installInput} from './input';
import {startRelay} from './relay';
import {ControlsScreen} from './screens/ControlsScreen';
import {DirectScreen} from './screens/DirectScreen';
import {PairScreen} from './screens/PairScreen';
import {RemoteScreen} from './screens/RemoteScreen';
import {type Screen, store} from './store';

// One route per screen.
const PATHS: Record<Screen, string> = {remote: '/', direct: '/direct', controls: '/controls', pair: '/pair'};
const screenForPath = (pathname: string): Screen =>
  (Object.keys(PATHS) as Screen[]).find(s => PATHS[s] === pathname) ?? 'remote';

// Keeps the store's screen (used by Direct nav key capture) in step with the URL.
function ScreenSync() {
  const {pathname} = useLocation();
  useLayoutEffect(() => store.setScreen(screenForPath(pathname)), [pathname]);
  return null;
}

function DirectRoute() {
  const state = useSyncExternalStore(store.subscribe, store.get);
  const surface = useRef<HTMLDivElement>(null);
  // The capture surface must hold focus so arrows and Enter reach it.
  useEffect(() => {
    const id = requestAnimationFrame(() => surface.current?.focus({preventScroll: true}));
    return () => cancelAnimationFrame(id);
  }, []);
  return <DirectScreen state={state} surfaceRef={surface} dragMode={dragModeEnabled()} />;
}

function RemoteRoute() {
  const state = useSyncExternalStore(store.subscribe, store.get);
  const navigate = useNavigate();
  return (
    <RemoteScreen
      state={state}
      onDirect={() => navigate(PATHS.direct)}
      onControls={() => navigate(PATHS.controls)}
      onPair={() => navigate(PATHS.pair)}
      onReset={store.reset}
    />
  );
}

function ControlsRoute() {
  const state = useSyncExternalStore(store.subscribe, store.get);
  return <ControlsScreen state={state} onCommand={c => store.dispatch(c)} />;
}

export default function GestureTvApp() {
  useEffect(() => {
    const removeInput = installInput();
    const stopDetect = detectWristSensor();
    const stopRelay = startRelay();
    const stopDrag = dragModeEnabled() ? installDragBack() : () => {};
    return () => {
      stopDrag();
      removeInput();
      stopDetect();
      stopRelay();
    };
  }, []);

  return (
    <BrowserRouter>
      <ReactRouterNavigationProvider>
        <App>
          <ScreenSync />
          <ReactRouterPageTransition>
            {({location}) => (
              <Routes location={location}>
                <Route path={PATHS.remote} element={<RemoteRoute />} />
                <Route path={PATHS.direct} element={<DirectRoute />} />
                <Route path={PATHS.controls} element={<ControlsRoute />} />
                <Route path={PATHS.pair} element={<PairScreen />} />
                <Route path="*" element={<Navigate to={PATHS.remote} replace />} />
              </Routes>
            )}
          </ReactRouterPageTransition>
        </App>
      </ReactRouterNavigationProvider>
    </BrowserRouter>
  );
}
