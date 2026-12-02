import { PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../src/anim/tween.js';
import {
  SEAT_RX,
  SEAT_RZ,
  betPosition,
  boardPosition,
  buttonPosition,
  cameraFor,
  dealerPosition,
  makeScene,
  muckPosition,
  potLabelAnchor,
  potLabelBelow,
  potPosition,
  potStackOffset,
  hudSizeFor,
  seatPosition,
} from '../src/table/layout.js';
import { cardPlacePosition } from '../src/table/sceneContext.js';

/** Centre-to-centre distance below which two things on the felt (cards ~0.45 wide, chip stacks ~0.4) touch. */
const MIN_GAP = 0.44;
const SEAT_COUNTS = [2, 3, 4, 5, 6, 7, 8, 9];
const viewers = (n: number): (number | null)[] => [null, ...Array.from({ length: n }, (_, i) => i)];
const dist = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const insideEllipse = ([x, , z]: Vec3): boolean => (x / SEAT_RX) ** 2 + (z / SEAT_RZ) ** 2 < 1;
const close = (a: number, b: number): boolean => Math.abs(a - b) < 1e-9;

describe('seatPosition', () => {
  it('gives distinct positions for every seat count 2..9', () => {
    for (const n of SEAT_COUNTS) {
      for (const me of viewers(n)) {
        const ps = Array.from({ length: n }, (_, s) => seatPosition(s, n, me));
        for (let i = 0; i < n; i++)
          for (let j = i + 1; j < n; j++) expect(dist(ps[i]!, ps[j]!)).toBeGreaterThan(1.2);
      }
    }
  });

  it('puts the viewer at bottom centre for every mySeat (seat 0 when null)', () => {
    for (const n of SEAT_COUNTS) {
      for (const me of viewers(n)) {
        const [x, , z] = seatPosition(me ?? 0, n, me);
        expect(x).toBe(0);
        expect(z).toBe(SEAT_RZ);
        for (let s = 0; s < n; s++) expect(seatPosition(s, n, me)[2]).toBeLessThanOrEqual(SEAT_RZ);
      }
    }
  });

  it('goes clockwise as the viewer sees it: the next seat is to the viewer’s left', () => {
    for (const n of SEAT_COUNTS) {
      for (const me of viewers(n)) {
        const next = ((me ?? 0) + 1) % n;
        if (n > 2) expect(seatPosition(next, n, me)[0]).toBeLessThan(0);
      }
    }
  });

  // Bets are not mirrored: their amount labels are drawn to the right of the stack, so right-hand seats need
  // their bets placed differently to keep the label off the seat's HUD (see the HUD test below).
  it('is left/right symmetric', () => {
    for (const n of SEAT_COUNTS) {
      for (const me of viewers(n)) {
        const v = me ?? 0;
        for (let k = 1; k < n; k++) {
          const a = seatPosition((v + k) % n, n, me);
          const b = seatPosition((v + n - k) % n, n, me);
          expect(close(a[0], -b[0])).toBe(true);
          expect(close(a[2], b[2])).toBe(true);
        }
      }
    }
  });

  it('lies on the ellipse', () => {
    for (const n of SEAT_COUNTS)
      for (let s = 0; s < n; s++) {
        const [x, , z] = seatPosition(s, n, null);
        expect((x / SEAT_RX) ** 2 + (z / SEAT_RZ) ** 2).toBeCloseTo(1, 6);
      }
  });
});

describe('bets, button, board, pots', () => {
  it('keeps bet and button positions inside the ellipse', () => {
    for (const n of SEAT_COUNTS)
      for (const me of viewers(n))
        for (let s = 0; s < n; s++) {
          expect(insideEllipse(betPosition(s, n, me))).toBe(true);
          expect(insideEllipse(buttonPosition(s, n, me))).toBe(true);
        }
  });

  it('puts the board in a centred row and pot 0 above it', () => {
    const xs = [0, 1, 2, 3, 4].map((i) => boardPosition(i)[0]);
    expect(xs[2]).toBe(0);
    expect(close(xs[0]!, -xs[4]!)).toBe(true);
    for (let i = 1; i < 5; i++) expect(xs[i]!).toBeGreaterThan(xs[i - 1]!);
    expect(potPosition(0)[0]).toBe(0);
    expect(potPosition(0)[2]).toBeLessThan(boardPosition(0)[2]);
    expect(potPosition(1)[0]).toBeLessThan(0);
    expect(potPosition(2)[0]).toBeGreaterThan(0);
    expect(potPosition(1)[2]).toBe(potPosition(0)[2]);
    // pots 3 and 4 sit under the board, labels below their chips
    for (const i of [3, 4]) {
      expect(potPosition(i)[2]).toBeGreaterThan(boardPosition(0)[2]);
      expect(potLabelBelow(i)).toBe(true);
    }
    for (const i of [0, 1, 2]) expect(potLabelBelow(i)).toBe(false);
    expect(dealerPosition[2]).toBeLessThan(potPosition(0)[2]);
    expect(muckPosition[0]).toBeLessThan(boardPosition(0)[0]);
  });

  it('lets nothing overlap for any seat count and viewer', () => {
    for (const n of SEAT_COUNTS) {
      for (const me of viewers(n)) {
        const scene = makeScene(n, me);
        const problems: string[] = [];
        const items: { name: string; p: Vec3; seat?: number }[] = [];
        for (let s = 0; s < n; s++) {
          items.push({ name: `bet${s}`, p: scene.betPosition(s), seat: s });
          items.push({ name: `button${s}`, p: scene.buttonPosition(s), seat: s });
          for (const index of [0, 1] as const)
            items.push({ name: `hole${s}.${index}`, p: cardPlacePosition(scene, { at: 'seat', seat: s, index }), seat: s });
        }
        for (let i = 0; i < 5; i++) items.push({ name: `board${i}`, p: scene.boardPosition(i) });
        for (let i = 0; i < n - 1; i++) items.push({ name: `pot${i}`, p: scene.potPosition(i) });
        items.push({ name: 'dealer', p: scene.dealerPosition });
        items.push({ name: 'muck', p: scene.muckPosition });
        for (let i = 0; i < items.length; i++)
          for (let j = i + 1; j < items.length; j++) {
            const a = items[i]!;
            const b = items[j]!;
            // A seat's two hole cards sit side by side by design, and only one seat holds the button at a time.
            if (a.name.startsWith('hole') && b.name.startsWith('hole') && a.seat === b.seat) continue;
            if (a.name.startsWith('button') && b.name.startsWith('button')) continue;
            const d = dist(a.p, b.p);
            if (d < MIN_GAP) problems.push(`n=${n} me=${me}: ${a.name} and ${b.name} are ${d.toFixed(2)} apart`);
          }
        expect(problems).toEqual([]);
      }
    }
  });

  it('makeScene binds the seat count and viewer', () => {
    const scene = makeScene(6, 3);
    expect(scene.maxSeats).toBe(6);
    expect(scene.mySeat).toBe(3);
    expect(scene.seatPosition(3)).toEqual(seatPosition(3, 6, 3));
    expect(scene.betPosition(1)).toEqual(betPosition(1, 6, 3));
    expect(scene.buttonPosition(5)).toEqual(buttonPosition(5, 6, 3));
  });
});

describe('cameraFor', () => {
  it('uses fov 40, looks at the table and tilts about 35°', () => {
    const c = cameraFor(1.6);
    expect(c.fov).toBe(40);
    // Looks at the table centre, nudged along z by a little so the table sits centred on screen.
    expect(c.lookAt[0]).toBe(0);
    expect(c.lookAt[1]).toBe(0);
    expect(Math.abs(c.lookAt[2])).toBeLessThan(0.8);
    const [x, y, z] = c.position;
    expect(x).toBe(0);
    const tiltDeg = (Math.atan2(z - c.lookAt[2], y) * 180) / Math.PI;
    expect(tiltDeg).toBeGreaterThan(30);
    expect(tiltDeg).toBeLessThan(40);
  });

  it('moves back as the aspect ratio narrows', () => {
    const len = (aspect: number): number => Math.hypot(...cameraFor(aspect).position);
    expect(len(390 / 700)).toBeGreaterThan(len(1));
    expect(len(1)).toBeGreaterThan(len(1280 / 800));
    expect(len(0.4)).toBeGreaterThan(len(390 / 700));
  });

  /** Projects with a real three.js camera built from `cameraFor`; returns CSS px in a w×h view. */
  const projector = (w: number, h: number, vp?: Parameters<typeof cameraFor>[1]) => {
    const c = cameraFor(w / h, vp);
    const camera = new PerspectiveCamera(c.fov, w / h, 0.1, 500);
    camera.position.set(...c.position);
    camera.lookAt(new Vector3(...c.lookAt));
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();
    return (p: Vec3) => {
      const v = new Vector3(...p).project(camera);
      expect(v.z).toBeLessThan(1);
      return { x: ((v.x + 1) / 2) * w, y: ((1 - v.y) / 2) * h, ndc: v };
    };
  };

  for (const [label, w, h] of [
    ['390×700 portrait', 390, 700],
    ['390×844 portrait', 390, 844],
    ['1280×800', 1280, 800],
    ['1920×1080', 1920, 1080],
  ] as const) {
    it(`keeps every seat of 9 in view at ${label} (aspect only)`, () => {
      const project = projector(w, h);
      for (const me of [null, 0, 4, 8])
        for (let s = 0; s < 9; s++) {
          const { ndc } = project(seatPosition(s, 9, me));
          expect(Math.abs(ndc.x)).toBeLessThan(0.97);
          expect(Math.abs(ndc.y)).toBeLessThan(0.97);
        }
    });
  }

  // Real stage sizes from the table page: desktop 1280×800 and phone 390×844, with the HUD sizes seatHud.css gives.
  for (const [label, w, h, hudW, hudH] of [
    ['desktop stage 912×576', 912, 576, 120, 62],
    ['phone stage 374×523', 374, 523, 70, 36],
    ['portrait 390×700', 390, 700, 70, 36],
    ['wide 1600×600', 1600, 600, 120, 62],
  ] as const) {
    it(`keeps every seat HUD of 9 inside the ${label} and frames the table tightly`, () => {
      const project = projector(w, h, { width: w, height: h, hudWidth: hudW, hudHeight: hudH });
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const n of [6, 8, 9])
        for (const me of [null, ...Array.from({ length: n }, (_, i) => i)])
          for (let s = 0; s < n; s++) {
            const { x, y } = project(seatPosition(s, n, me));
            minX = Math.min(minX, x - hudW / 2);
            maxX = Math.max(maxX, x + hudW / 2);
            minY = Math.min(minY, y - hudH / 2);
            maxY = Math.max(maxY, y + hudH / 2);
          }
      expect(minX).toBeGreaterThanOrEqual(0);
      expect(maxX).toBeLessThanOrEqual(w);
      expect(minY).toBeGreaterThanOrEqual(0);
      expect(maxY).toBeLessThanOrEqual(h);
      // Tight: the seats with their HUDs span nearly the full width or the full height of the view.
      const fill = Math.max((maxX - minX) / w, (maxY - minY) / h);
      expect(fill).toBeGreaterThan(0.85);
    });
  }

  // A pot is a cluster of at most 3×2 stacks (potStackOffset) with a two-line label (chips.css) centred above it
  // (below it for the row under the board). Largest label assumed: "Side pot" over "$12,345", about 80×36 px on the
  // desktop and 50×26 px on a phone (smaller fonts under 600 px).
  for (const [label, w, h, ww, lw, lh] of [
    ['desktop stage 912×513 (1280 px wide)', 912, 513, 1280, 80, 36],
    ['phone stage 374×523 (390 px wide)', 374, 523, 390, 50, 26],
  ] as const) {
    it(`keeps up to 5 pots and their labels apart, each label next to its own chips (${label})`, () => {
      const project = projector(w, h, { width: w, height: h, ...hudSizeFor(ww) });
      type Box = { l: number; r: number; t: number; b: number };
      const boxOf = (ps: { x: number; y: number }[]): Box => ({
        l: Math.min(...ps.map((p) => p.x)),
        r: Math.max(...ps.map((p) => p.x)),
        t: Math.min(...ps.map((p) => p.y)),
        b: Math.max(...ps.map((p) => p.y)),
      });
      const overlaps = (a: Box, b: Box): boolean => a.l < b.r && a.r > b.l && a.t < b.b && a.b > b.t;
      // the largest cluster: 6 stacks of 10 chips
      const n = 6;
      const offsets = Array.from({ length: n }, (_, i) => potStackOffset(i, n));
      expect(Math.max(...offsets.map(([x]) => Math.abs(x)))).toBeLessThanOrEqual(0.28 + 1e-9);
      const pots = [0, 1, 2, 3, 4].map((index) => {
        const c = potPosition(index);
        const pts: { x: number; y: number }[] = [];
        for (const [ox, oz] of offsets)
          for (const dx of [-0.13, 0.13]) for (const dz of [-0.13, 0.13]) for (const dy of [0, 0.26])
            pts.push(project([c[0] + ox + dx, c[1] + dy, c[2] + oz + dz]));
        const chips = boxOf(pts);
        const below = potLabelBelow(index);
        const a = potLabelAnchor(n, 10, below);
        const at = project([c[0] + a[0], c[1] + a[1], c[2] + a[2]]);
        const text: Box = below
          ? { l: at.x - lw / 2, r: at.x + lw / 2, t: at.y, b: at.y + lh }
          : { l: at.x - lw / 2, r: at.x + lw / 2, t: at.y - lh, b: at.y };
        return { index, chips, text, below };
      });
      const problems: string[] = [];
      for (const p of pots) {
        // beside its own chips: centred on them (perspective aside), touching (within 4 px) without covering them
        const mid = (p.chips.l + p.chips.r) / 2;
        const off = (p.text.l + p.text.r) / 2 - mid;
        if (Math.abs(off) > 4) problems.push(`pot ${p.index}: label ${off.toFixed(1)} px off the centre of its chips`);
        const gap = p.below ? p.text.t - p.chips.b : p.chips.t - p.text.b;
        if (gap < -2 || gap > 4) problems.push(`pot ${p.index}: label ${gap.toFixed(1)} px from its chips`);
        for (const q of pots) {
          if (q.index <= p.index) continue;
          for (const [na, a] of [['chips', p.chips], ['label', p.text]] as const)
            for (const [nb, b] of [['chips', q.chips], ['label', q.text]] as const)
              if (overlaps(a, b)) problems.push(`pot ${p.index} ${na} overlaps pot ${q.index} ${nb}`);
        }
      }
      expect(problems).toEqual([]);
    });
  }

  it('keeps every bet stack, its amount label and the dealer button clear of the seat’s HUD (desktop stage)', () => {
    // The desktop stage at 1280×800 is 912×513 CSS px. The camera frames for empty-seat HUDs (hudSizeFor), an
    // occupied HUD is up to ~127×146 px centred on the seat; a bet label is up to ~60×22 px, left edge just
    // right of the stacks (Chips.tsx: stacks up to ~0.28 wide either side, label anchored 0.05 past them).
    const W = 912;
    const H = 513;
    const HUD_W = 127;
    const HUD_H = 146;
    const project = projector(W, H, { width: W, height: H, ...hudSizeFor(1280) });
    type Box = { l: number; r: number; t: number; b: number };
    const box = (c: Vec3, hx: number, hz: number, hy: number): Box => {
      const ps: { x: number; y: number }[] = [];
      for (const dx of [-hx, hx]) for (const dz of [-hz, hz]) for (const dy of [0, hy]) ps.push(project([c[0] + dx, c[1] + dy, c[2] + dz]));
      return {
        l: Math.min(...ps.map((p) => p.x)),
        r: Math.max(...ps.map((p) => p.x)),
        t: Math.min(...ps.map((p) => p.y)),
        b: Math.max(...ps.map((p) => p.y)),
      };
    };
    const overlaps = (a: Box, b: Box): boolean => a.l < b.r && a.r > b.l && a.t < b.b && a.b > b.t;
    const problems: string[] = [];
    for (const n of SEAT_COUNTS)
      for (const me of viewers(n))
        for (let s = 0; s < n; s++) {
          const seat = project(seatPosition(s, n, me));
          const hud: Box = { l: seat.x - HUD_W / 2, r: seat.x + HUD_W / 2, t: seat.y - HUD_H / 2, b: seat.y + HUD_H / 2 };
          const bet = betPosition(s, n, me);
          const label = project([bet[0] + 0.33, 0.03, bet[2]]);
          const parts: [string, Box][] = [
            ['chips', box(bet, 0.28, 0.13, 0.12)],
            ['label', { l: label.x, r: label.x + 60, t: label.y - 11, b: label.y + 11 }],
            ['button', box(buttonPosition(s, n, me), 0.15, 0.15, 0.05)],
          ];
          for (const [name, b] of parts) if (overlaps(b, hud)) problems.push(`n=${n} me=${me} seat ${s}: ${name} under its HUD`);
        }
    expect(problems).toEqual([]);
  });

  it('keeps the dealer button next to its own seat, clear of that seat’s HUD on a phone (390 px wide)', () => {
    // The phone stage at 390×844 is 374×523 CSS px. A phone HUD (seatHud.css, max-width 480px) is a 72×32 px card
    // centred on the seat, with its status chips / equity badge row (up to ~110×14 px) hanging just below it.
    // The dealer button is 16 px across, centred on its point. Up to 6 seats it is nearer its own seat than any other
    // and never touches that seat's HUD; with 7–9 seats a phone has no such spot for some seats, and the button is
    // drawn above the HUDs instead (SeatHud.tsx), so it stays fully visible there too.
    const W = 374;
    const H = 523;
    const project = projector(W, H, { width: W, height: H, ...hudSizeFor(390) });
    type Box = { l: number; r: number; t: number; b: number };
    const overlaps = (a: Box, b: Box): boolean => a.l < b.r && a.r > b.l && a.t < b.b && a.b > b.t;
    const problems: string[] = [];
    for (const n of SEAT_COUNTS)
      for (const me of viewers(n))
        for (let s = 0; s < n; s++) {
          const p = buttonPosition(s, n, me);
          const b = project(p);
          const disc: Box = { l: b.x - 9, r: b.x + 9, t: b.y - 9, b: b.y + 9 };
          if (disc.l < 0 || disc.r > W || disc.t < 0 || disc.b > H) problems.push(`n=${n} me=${me} seat ${s}: button off the stage`);
          if (n > 6) continue;
          const own = dist(p, seatPosition(s, n, me));
          for (let o = 0; o < n; o++)
            if (o !== s && dist(p, seatPosition(o, n, me)) < own) problems.push(`n=${n} me=${me} seat ${s}: button nearer seat ${o}`);
          const c = project(seatPosition(s, n, me));
          const card: Box = { l: c.x - 36, r: c.x + 36, t: c.y - 16, b: c.y + 16 };
          const chipsRow: Box = { l: c.x - 55, r: c.x + 55, t: c.y + 16, b: c.y + 31 };
          if (overlaps(disc, card) || overlaps(disc, chipsRow)) problems.push(`n=${n} me=${me} seat ${s}: button under its HUD`);
        }
    expect(problems).toEqual([]);
  });
});

describe('cameraFor memoisation (CI-fix)', () => {
  it('returns equal, independent results for equal inputs, and the second call is cheap', () => {
    const vp = { width: 913, height: 517, hudWidth: 119, hudHeight: 101 };
    const t0 = performance.now();
    const a = cameraFor(913 / 517, vp);
    const first = performance.now() - t0;
    const t1 = performance.now();
    const b = cameraFor(913 / 517, { ...vp });
    const second = performance.now() - t1;
    expect(b).toEqual(a);
    expect(b.position).not.toBe(a.position);
    b.position[1] = 999; // a caller mutating its copy does not change later results
    expect(cameraFor(913 / 517, vp)).toEqual(a);
    expect(second).toBeLessThan(first);
    // a different viewport is fitted afresh
    expect(cameraFor(390 / 700, { width: 390, height: 700, hudWidth: 72, hudHeight: 30 })).not.toEqual(a);
  });
});
