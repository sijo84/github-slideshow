/**
 * The 3D table (W5). Provides the scene (layout helpers for the store's seat count and viewer) to both the
 * r3f <Canvas> and the DOM `overlay` above it.
 *
 * - React context does not cross the Canvas boundary, so `ContextBridge` re-provides SceneContext,
 *   TableStoreContext and SeatActionsContext inside it.
 * - frameloop "demand" while idle; while a tween that can move something in the scene runs, the loop switches
 *   to "always", and one last frame is drawn when they stop. Timers and DOM-only tweens (`tweenDrawsScene`) do
 *   not count: the turn ring's endless glow pulse used to keep every table canvas redrawing the whole WebGL scene
 *   on every frame of every turn, which on a slow machine starved the page (clicks took seconds, turns timed out).
 *   Every motion in the scene is React state (`useTween`/`useTweenedPosition`), and r3f invalidates on those prop
 *   changes even in "demand", so this only decides whether to draw frames nobody asked for.
 * - The camera follows `cameraFor(aspect)` on every resize.
 * - Without WebGL (jsdom, very old browsers) the canvas is left out and only the overlay renders.
 */
import { Canvas, useThree } from '@react-three/fiber';
import { useContext, useLayoutEffect, useMemo, useEffect, useState, type ReactNode } from 'react';
import { PerspectiveCamera } from 'three';
import { activeTweenCount, onTweenActivity } from '../anim/tween.js';
import { Felt } from './Felt.js';
import { cameraFor, hudSizeFor, makeScene } from './layout.js';
import { SceneContext, SeatActionsContext, useSeatActions, type Scene, type SeatActions } from './sceneContext.js';
import { TableStoreContext, useTable } from './storeContext.js';
import type { StoreApi } from 'zustand';
import type { TableState } from './types.js';
import './table3d.css';

let webglSupport: boolean | null = null;

function hasWebGL(): boolean {
  if (webglSupport !== null) return webglSupport;
  try {
    // jsdom has no canvas backend: getContext is "not implemented" and returns null (logging to the console).
    if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)) return (webglSupport = false);
    const c = document.createElement('canvas');
    webglSupport = !!(c.getContext('webgl2') ?? c.getContext('webgl'));
  } catch {
    webglSupport = false;
  }
  return webglSupport;
}

function ContextBridge({
  scene,
  store,
  seatActions,
  children,
}: {
  scene: Scene;
  store: StoreApi<TableState> | null;
  seatActions: SeatActions;
  children?: ReactNode;
}) {
  return (
    <TableStoreContext.Provider value={store}>
      <SceneContext.Provider value={scene}>
        <SeatActionsContext.Provider value={seatActions}>{children}</SeatActionsContext.Provider>
      </SceneContext.Provider>
    </TableStoreContext.Provider>
  );
}

/** Points the camera with `cameraFor` whenever the canvas size changes. */
function CameraRig() {
  const camera = useThree((s) => s.camera);
  const width = useThree((s) => s.size.width);
  const height = useThree((s) => s.size.height);
  const invalidate = useThree((s) => s.invalidate);
  useLayoutEffect(() => {
    if (width <= 0 || height <= 0) return;
    const hud = hudSizeFor(typeof window === 'undefined' ? width : window.innerWidth);
    const c = cameraFor(width / height, { width, height, ...hud });
    camera.position.set(...c.position);
    camera.lookAt(...c.lookAt);
    if (camera instanceof PerspectiveCamera) {
      camera.fov = c.fov;
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    }
    invalidate();
  }, [camera, width, height, invalidate]);
  return null;
}

/** Tween ids that never move anything in the 3D scene: the director's and the replayer's step timers
 *  (`step:<id>`, `replay:<uid>:gap`, `replay:<uid>:step:<id>`, no-op updates) and the turn ring's glow pulse
 *  (`turn-pulse:<seat>`, an SVG opacity in the DOM). */
export function tweenDrawsScene(id: string): boolean {
  return !(id.startsWith('step:') || id.startsWith('turn-pulse:') || /^replay:[^:]*:(gap$|step:)/.test(id));
}

/** Calls `draw(true)` now and whenever the running tweens change while any of them moves the scene, `draw(false)`
 *  when none does (pure tween-module logic, unit-tested without a Canvas). Returns an unsubscribe function. */
export function watchSceneTweens(draw: (always: boolean) => void): () => void {
  const apply = () => draw(activeTweenCount(tweenDrawsScene) > 0);
  apply();
  return onTweenActivity(apply);
}

/** Keeps the canvas drawing while tweens that move the scene run. */
function TweenFrameloop() {
  const setFrameloop = useThree((s) => s.setFrameloop);
  const invalidate = useThree((s) => s.invalidate);
  useEffect(
    () =>
      watchSceneTweens((always) => {
        if (always) {
          setFrameloop('always');
        } else {
          setFrameloop('demand');
          invalidate(); // draw the final resting frame
        }
      }),
    [setFrameloop, invalidate],
  );
  return null;
}

function Lights() {
  return (
    <>
      <hemisphereLight args={['#eef5f0', '#1a1f1c', 1.1]} />
      <ambientLight intensity={0.35} />
      <directionalLight
        position={[2.5, 9, 4]}
        intensity={2.4}
        castShadow
        shadow-mapSize-width={1024}
        shadow-mapSize-height={1024}
        shadow-camera-left={-6}
        shadow-camera-right={6}
        shadow-camera-top={4}
        shadow-camera-bottom={-4}
        shadow-camera-near={1}
        shadow-camera-far={20}
        shadow-bias={-0.0005}
      />
      {/* A soft warm pool of light over the centre of the felt. */}
      <spotLight position={[0, 7, 0]} angle={0.7} penumbra={1} intensity={40} decay={2} color="#fff3dc" />
    </>
  );
}

export function Table3D({ children, overlay }: { children?: ReactNode; overlay?: ReactNode }) {
  const maxSeats = useTable((s) => s.settings?.maxSeats ?? 9);
  const mySeat = useTable((s) => s.mySeat);
  const store = useContext(TableStoreContext);
  const seatActions = useSeatActions();
  const scene = useMemo(() => makeScene(maxSeats, mySeat), [maxSeats, mySeat]);
  const [webgl] = useState(hasWebGL);
  const initial = useMemo(() => cameraFor(16 / 10), []);

  return (
    <SceneContext.Provider value={scene}>
      <div className="table3d" data-testid="table-3d" data-webgl={webgl ? 'true' : 'false'}>
        {webgl && (
          <Canvas
            className="table3d-canvas"
            frameloop="demand"
            shadows="percentage"
            dpr={[1, 2]}
            gl={{ antialias: true, alpha: true }}
            camera={{ fov: initial.fov, position: initial.position, near: 0.1, far: 200 }}
          >
            <ContextBridge scene={scene} store={store} seatActions={seatActions}>
              <CameraRig />
              <TweenFrameloop />
              <Lights />
              <Felt />
              {children}
            </ContextBridge>
          </Canvas>
        )}
        {overlay !== undefined && overlay !== null && <div className="table3d-overlay">{overlay}</div>}
      </div>
    </SceneContext.Provider>
  );
}
