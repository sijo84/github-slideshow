/**
 * DomAnchor (W8 shared; W9-fix): one React root per anchor for its whole life.
 *
 * Regression (checkpoint 9, tournament e2e: a seat showed "$0" instead of "$1,500"): r3f connects its pointer
 * events to the Canvas wrapper after the first commit, which changes DomAnchor's mount target. DomAnchor used to
 * make a fresh root for the new target and unmount the old one a task later (setTimeout 0). In that gap both roots
 * rendered a `SeatHudView` for the same seat, so a `table:seats` update landing then started the tween
 * `stack:<seat>` twice. The discarded root started it last, which replaced the visible HUD's tween (`tween()`
 * replaces a running tween with the same id), then unmounted: the visible stack kept its old value until the
 * stack changed again.
 *
 * The scene is rendered with r3f's own `createRoot`, its DOM pointer events and a stand-in renderer (jsdom has no
 * WebGL), the way <Canvas> sets them up.
 */
import '@testing-library/jest-dom/vitest';
import { _roots, createRoot as createR3fRoot, events as pointerEvents, extend, type ReconcilerRoot } from '@react-three/fiber';
import type { SeatView } from '@poker/protocol';
import { StrictMode, act, useEffect, type ReactNode } from 'react';
import { Group } from 'three';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { __resetForTests, __setRafForTests } from '../src/anim/tween.js';
import { DomAnchor } from '../src/table/DomAnchor.js';
import { SeatHudView } from '../src/table/SeatHud.js';
import { createBareTableStore, TableStoreProvider } from '../src/table/storeContext.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// <Canvas> registers the THREE namespace; a bare r3f root needs the elements it renders.
extend({ Group });

let time = 0;
const pending = new Map<number, (t: number) => void>();
let nextHandle = 1;

/** Runs `n` frames of the shared tween clock. */
function frames(n: number, ms = 50): void {
  act(() => {
    for (let i = 0; i < n; i++) {
      time += ms;
      const cbs = [...pending.values()];
      pending.clear();
      for (const cb of cbs) cb(time);
    }
  });
}

/** Lets the anchors' deferred root unmounts (setTimeout 0) run. */
async function settleTimers(): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 5));
  });
}

function seat0(stack: number): SeatView {
  return {
    seat: 0,
    playerId: '00000000-0000-4000-8000-000000000000',
    name: 'Ana',
    avatarUrl: null,
    stack,
    bet: 0,
    folded: false,
    allIn: false,
    sittingOut: false,
    connected: true,
    cardsVisible: null,
    hasCards: false,
  };
}

/** A stand-in for WebGLRenderer: r3f only needs these members when nothing is drawn. */
function fakeRenderer(canvas: HTMLCanvasElement) {
  return {
    domElement: canvas,
    render() {},
    setSize() {},
    setPixelRatio() {},
    getPixelRatio: () => 1,
    dispose() {},
    forceContextLoss() {},
    shadowMap: { enabled: false, type: 0, needsUpdate: false },
    xr: {
      enabled: false,
      isPresenting: false,
      addEventListener() {},
      removeEventListener() {},
      setAnimationLoop() {},
    },
  };
}

let host: HTMLDivElement;
let root: ReconcilerRoot<HTMLCanvasElement> | null = null;

beforeEach(() => {
  time = 1000;
  pending.clear();
  __setRafForTests(
    (cb) => {
      const h = nextHandle++;
      pending.set(h, cb);
      return h;
    },
    (h) => {
      pending.delete(h);
    },
    () => time,
  );
  host = document.createElement('div');
  document.body.appendChild(host);
});

afterEach(async () => {
  if (root) {
    const r = root;
    root = null;
    await act(async () => {
      r.unmount();
    });
  }
  await settleTimers();
  host.remove();
  __resetForTests();
});

/** Renders `children` in an r3f root on a canvas inside `host`, like <Canvas>: the canvas sits in an inner
 *  wrapper, and the pointer events are connected to `host` after the first commit. */
async function mountScene(children: ReactNode): Promise<void> {
  const wrapper = document.createElement('div');
  host.appendChild(wrapper);
  const canvas = document.createElement('canvas');
  wrapper.appendChild(canvas);
  const r = createR3fRoot(canvas);
  root = r;
  await act(async () => {
    await r.configure({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a stand-in renderer, not a WebGLRenderer
      gl: fakeRenderer(canvas) as any,
      size: { width: 800, height: 600, top: 0, left: 0 },
      frameloop: 'never',
      events: pointerEvents,
    });
  });
  // Synchronous acts: React commits, but no timer task (the anchors' deferred work) runs in between.
  act(() => {
    r.render(<StrictMode>{children}</StrictMode>);
  });
  act(() => {
    _roots.get(canvas)?.store.getState().events.connect?.(host);
  });
}

/** Counts its own mounted instances. */
let liveProbes = 0;
function Probe() {
  useEffect(() => {
    liveProbes += 1;
    return () => {
      liveProbes -= 1;
    };
  }, []);
  return <span data-testid="probe" />;
}

describe('DomAnchor', () => {
  it('never has two copies of its children mounted, not even until a timer task runs', async () => {
    liveProbes = 0;
    await mountScene(
      <group>
        <DomAnchor bridge={false}>
          <Probe />
        </DomAnchor>
      </group>,
    );
    // r3f has connected its events (a new mount target) and no timer has run.
    expect(liveProbes).toBe(1);
    expect(host.querySelectorAll('[data-testid="probe"]')).toHaveLength(1);
    await settleTimers();
    expect(liveProbes).toBe(1);
    const r = root!;
    root = null;
    await act(async () => {
      r.unmount();
    });
    await settleTimers();
    expect(liveProbes).toBe(0);
    expect(host.querySelector('[data-testid="probe"]')).toBeNull();
  });

  it('keeps one live root when its target changes: a stack change right after mount reaches the visible HUD', async () => {
    const store = createBareTableStore({ seats: [seat0(0)], mySeat: null, status: 'waiting' });
    await mountScene(
      <TableStoreProvider store={store}>
        <group>
          <DomAnchor>
            <SeatHudView seat={0} />
          </DomAnchor>
        </group>
      </TableStoreProvider>,
    );
    expect(host.querySelectorAll('[data-testid="stack-0"]')).toHaveLength(1);
    expect(host.querySelector('[data-testid="stack-0"]')).toHaveTextContent('$0');

    // The buy-in lands before any timer task has run (the window the tournament e2e hit).
    act(() => {
      store.setState({ seats: [seat0(1500)] });
    });
    frames(20);
    await settleTimers();
    frames(5);

    const stacks = host.querySelectorAll('[data-testid="stack-0"]');
    expect(stacks).toHaveLength(1);
    expect(stacks[0]).toHaveTextContent('$1,500');
  });

  it('renders its children once, in the connected element, and removes them on unmount', async () => {
    const store = createBareTableStore({ seats: [seat0(700)], mySeat: null, status: 'waiting' });
    await mountScene(
      <TableStoreProvider store={store}>
        <group>
          <DomAnchor zIndex={20}>
            <SeatHudView seat={0} />
          </DomAnchor>
        </group>
      </TableStoreProvider>,
    );
    await settleTimers();
    expect(host.querySelectorAll('[data-testid="stack-0"]')).toHaveLength(1);
    expect(host.querySelector('[data-testid="stack-0"]')).toHaveTextContent('$700');
    const r = root!;
    root = null;
    await act(async () => {
      r.unmount();
    });
    await settleTimers();
    expect(host.querySelector('[data-testid="stack-0"]')).toBeNull();
  });
});
