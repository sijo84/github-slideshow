/**
 * CI-fix: which running tweens keep the table canvas drawing every frame (`Table3D`'s frameloop). The turn ring's
 * endless glow pulse and the director's step timers move nothing in the 3D scene, so they must not.
 */
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { __resetForTests, __setRafForTests, activeTweenCount, tween, useTweenedPosition } from '../src/anim/tween.js';
import { createBareTableStore, TableStoreProvider } from '../src/table/storeContext.js';
import { tweenDrawsScene } from '../src/table/Table3D.js';
import { TurnRing } from '../src/table/TurnRing.js';

let time = 0;
let nextHandle = 1;
const pending = new Map<number, (t: number) => void>();
function frames(n: number, ms = 16.7): void {
  act(() => {
    for (let i = 0; i < n; i++) {
      time += ms;
      const cbs = [...pending.values()];
      pending.clear();
      for (const cb of cbs) cb(time);
    }
  });
}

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
});

afterEach(() => {
  cleanup();
  __resetForTests();
});

describe('tweenDrawsScene', () => {
  it('timers and the turn pulse do not draw the scene; positions, flips, fades and counters do', () => {
    for (const id of ['step:12', 'turn-pulse:3', 'replay:4:gap', 'replay:4:step:9']) expect(tweenDrawsScene(id), id).toBe(false);
    for (const id of ['pos:chips:bet:5', 'pos:card:h:2:0', 'flip:card:h:2:0', 'fade:card:h:2:0', 'amount:chips:pot:0', 'stack:2', 'seat-scale:2']) {
      expect(tweenDrawsScene(id), id).toBe(true);
    }
  });

  it('activeTweenCount(filter) counts only the matching tweens', () => {
    tween({ id: 'step:1', from: 0, to: 1, durationMs: 300, onUpdate: () => {} });
    tween({ id: 'pos:x', from: 0, to: 1, durationMs: 100, onUpdate: () => {} });
    expect(activeTweenCount()).toBe(2);
    expect(activeTweenCount(tweenDrawsScene)).toBe(1);
    frames(8); // pos:x is done, the step timer still runs
    expect(activeTweenCount()).toBe(1);
    expect(activeTweenCount(tweenDrawsScene)).toBe(0);
  });

  it('a seat on its turn (pulsing ring) keeps a tween running, but none that needs the canvas', () => {
    const store = createBareTableStore({ deadline: time + 5000, toAct: 2 });
    function Seat() {
      useTweenedPosition('seat:2', [1, 0, 1]); // a resting object in the scene
      return <TurnRing seat={2} />;
    }
    render(
      <TableStoreProvider store={store}>
        <Seat />
      </TableStoreProvider>,
    );
    frames(100); // 1.7 s: several pulse half-cycles
    expect(activeTweenCount()).toBe(1); // the pulse, forever
    expect(activeTweenCount(tweenDrawsScene)).toBe(0);
  });
});
