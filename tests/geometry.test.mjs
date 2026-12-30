import test from 'node:test';
import assert from 'node:assert/strict';
import * as g from '../src/geometry.js';

test('tilePlan: 全域を覆い、重なりがあり、端を超えない', () => {
  for (const [W, H, T] of [[4032, 3024, 1024], [4032, 3024, 640], [1000, 700, 640], [3000, 500, 1024], [5000, 5000, 640]]) {
    const tiles = g.tilePlan(W, H, T, 0.25);
    for (const t of tiles) {
      assert.ok(t.x >= 0 && t.y >= 0 && t.x + t.w <= W && t.y + t.h <= H, 'inside');
      assert.ok(t.w <= T && t.h <= T);
    }
    for (let y = 0; y < H; y += 8) for (let x = 0; x < W; x += 8) {
      assert.ok(tiles.some((t) => x >= t.x && x < t.x + t.w && y >= t.y && y < t.y + t.h), `covered ${x},${y} (${W}x${H},T${T})`);
    }
  }
  assert.equal(g.tilePlan(500, 400, 1024).length, 1);
});

test('tilePlan: 顔が overlap 以下なら必ず1タイルに完全に収まる', () => {
  const W = 4032, H = 3024, T = 1024, ov = 0.25, face = 250;
  const tiles = g.tilePlan(W, H, T, ov);
  for (let y = 0; y <= H - face; y += 37) for (let x = 0; x <= W - face; x += 41) {
    assert.ok(tiles.some((t) => x >= t.x && y >= t.y && x + face <= t.x + t.w && y + face <= t.y + t.h), `${x},${y}`);
  }
});

test('touchesInnerEdge: 内側境界のみ判定、画像端は除外', () => {
  const t = { x: 1000, y: 0, w: 1024, h: 1024 };
  assert.equal(g.touchesInnerEdge({ x: 1001, y: 100, w: 50, h: 50 }, t, 4000, 3000), true);
  assert.equal(g.touchesInnerEdge({ x: 1500, y: 0, w: 50, h: 50 }, t, 4000, 3000), false);
  assert.equal(g.touchesInnerEdge({ x: 1500, y: 500, w: 50, h: 50 }, t, 4000, 3000), false);
  assert.equal(g.touchesInnerEdge({ x: 1500, y: 980, w: 44, h: 44 }, t, 4000, 3000), true);
});

test('mergeBoxes: 重複は統合、隣接する別人は残す', () => {
  const a = { x: 100, y: 100, w: 100, h: 100, score: 0.9 };
  const dup = { x: 105, y: 102, w: 96, h: 98, score: 0.7 };
  const inner = { x: 120, y: 120, w: 50, h: 50, score: 0.6 };
  const neighbor = { x: 190, y: 100, w: 100, h: 100, score: 0.8 };
  const far = { x: 600, y: 600, w: 40, h: 40, score: 0.5 };
  const m = g.mergeBoxes([dup, a, inner, neighbor, far]);
  assert.equal(m.length, 3);
  assert.ok(m.includes(a) && m.includes(neighbor) && m.includes(far));
});

test('expandFace: 画像内に収まり、手動枠は拡張しない', () => {
  const f = { x: 10, y: 10, w: 100, h: 100 };
  const r = g.expandFace(f, 1.5, 200, 200);
  assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= 200 && r.y + r.h <= 200);
  assert.ok(r.w > 100);
  const m = g.expandFace({ x: 5.2, y: 6.7, w: 40, h: 30, manual: true }, 2, 100, 100);
  assert.deepEqual(m, { x: 5, y: 6, w: 41, h: 31 });
});

test('pointInPolygon: 凸・凹・右回り左回り', () => {
  const sq = g.rectPoly({ x: 0, y: 0 }, { x: 10, y: 10 });
  const sqRev = sq.slice().reverse();
  const concave = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 5, y: 4 }, { x: 0, y: 10 }];
  for (const p of [sq, sqRev]) {
    assert.ok(g.pointInPolygon(5, 5, p));
    assert.ok(!g.pointInPolygon(11, 5, p));
    assert.ok(!g.pointInPolygon(-1, 5, p));
  }
  assert.ok(g.pointInPolygon(5, 2, concave));
  assert.ok(!g.pointInPolygon(5, 8, concave));
});

test('coverage: 割合が正しい／複数領域の和集合', () => {
  const r = { x: 0, y: 0, w: 100, h: 100 };
  const half = g.rectPoly({ x: 0, y: 0 }, { x: 50, y: 100 });
  assert.ok(Math.abs(g.coverage(r, [half]) - 0.5) < 0.04);
  assert.equal(g.coverage(r, []), 0);
  assert.equal(g.coverage(r, [g.rectPoly({ x: -10, y: -10 }, { x: 200, y: 200 })]), 1);
  const other = g.rectPoly({ x: 50, y: 0 }, { x: 100, y: 100 });
  assert.ok(g.coverage(r, [half, other]) > 0.97);
  assert.equal(g.coverage(r, [g.rectPoly({ x: 300, y: 300 }, { x: 400, y: 400 })]), 0);
});

test('cellGrid: 下限・上限・縦横比', () => {
  assert.deepEqual(g.cellGrid(300, 330, 8), { nx: 8, ny: 9 });
  assert.equal(g.cellGrid(6, 6, 8).nx, 2);
  assert.ok(g.cellGrid(1000, 100, 8).ny >= 2);
});

test('view: zoomAt はカーソル下の点を固定、fit は中央、clamp は画像を見失わない', () => {
  const v = g.fitView(4000, 3000, 400, 700, 0);
  assert.ok(Math.abs(v.s - 0.1) < 1e-9);
  assert.ok(Math.abs(v.tx) < 1e-9 && Math.abs(v.ty - (700 - 300) / 2) < 1e-9);
  const p = { x: 123, y: 321 };
  const before = g.toImage(v, p.x, p.y);
  const z = g.zoomAt(v, 3, p.x, p.y, 0.01, 8);
  const after = g.toImage(z, p.x, p.y);
  assert.ok(Math.abs(before.x - after.x) < 1e-6 && Math.abs(before.y - after.y) < 1e-6);
  assert.equal(g.zoomAt(v, 1e6, 0, 0, 0.01, 8).s, 8);
  const c = g.clampView({ s: 1, tx: -99999, ty: 99999 }, 1000, 1000, 400, 700, 64);
  assert.equal(c.tx, 64 - 1000); assert.equal(c.ty, 700 - 64);
});

test('carryOverrides / findMatchingBoxIndex: 近い顔にだけ手動設定を引き継ぐ', () => {
  const old = [{ x: 0, y: 0, w: 100, h: 100, override: 'keep' }, { x: 500, y: 0, w: 100, h: 100, override: 'mosaic' }];
  const nu = [{ x: 4, y: 3, w: 98, h: 99, override: null }, { x: 900, y: 0, w: 100, h: 100, override: null }];
  g.carryOverrides(old, nu);
  assert.equal(nu[0].override, 'keep');
  assert.equal(nu[1].override, null);
  assert.equal(g.findMatchingBoxIndex(old, { x: 2, y: 2, w: 98, h: 98 }), 0);
  assert.equal(g.findMatchingBoxIndex(old, { x: 800, y: 800, w: 50, h: 50 }), -1);
});

test('limitSize: 総画素・長辺の上限', () => {
  const a = g.limitSize(8000, 6000, 16e6, 8192);
  assert.ok(a.w * a.h <= 16e6 * 1.001 && a.scaled);
  const b = g.limitSize(4032, 3024, 16e6, 8192);
  assert.deepEqual(b, { w: 4032, h: 3024, scaled: false });
});

test('normalizeRect: 順不同・はみ出しは画像内に収め、不正値/小さすぎ/写真の外は null', () => {
  assert.deepEqual(g.normalizeRect({ x: 50, y: 60 }, { x: 10, y: 20 }, 200, 100), { x: 10, y: 20, w: 40, h: 40 });
  assert.deepEqual(g.normalizeRect({ x: -30, y: -30 }, { x: 40, y: 50 }, 200, 100), { x: 0, y: 0, w: 40, h: 50 });
  assert.deepEqual(g.normalizeRect({ x: 150, y: 50 }, { x: 400, y: 400 }, 200, 100), { x: 150, y: 50, w: 50, h: 50 });
  assert.equal(g.normalizeRect({ x: 300, y: 300 }, { x: 400, y: 400 }, 200, 100), null);
  assert.equal(g.normalizeRect({ x: 10, y: 10 }, { x: 15, y: 40 }, 200, 100), null);
  assert.equal(g.normalizeRect({ x: NaN, y: 0 }, { x: 40, y: 50 }, 200, 100), null);
  assert.equal(g.normalizeRect({ x: 0, y: 0 }, { x: Infinity, y: 50 }, 200, 100), null);
  assert.equal(g.normalizeRect(null, { x: 1, y: 1 }, 200, 100), null);
  assert.equal(g.normalizeRect({ x: 0, y: 0 }, { x: 50, y: 50 }, 0, 100), null);
  const r = g.normalizeRect({ x: 10.4, y: 10.6 }, { x: 60.2, y: 70.9 }, 200, 100);
  assert.ok(Number.isInteger(r.x) && Number.isInteger(r.y) && Number.isInteger(r.w) && Number.isInteger(r.h));
});

test('hitRect: 最小面積優先・小さい枠にも最低限の当たり判定・外れは -1', () => {
  const view = { s: 1, tx: 0, ty: 0 };
  const rects = [{ x: 0, y: 0, w: 200, h: 200 }, { x: 80, y: 80, w: 40, h: 40 }, { x: 400, y: 400, w: 4, h: 4 }];
  assert.equal(g.hitRect(rects, { x: 100, y: 100 }, view), 1);
  assert.equal(g.hitRect(rects, { x: 10, y: 10 }, view), 0);
  assert.equal(g.hitRect(rects, { x: 402, y: 402 }, view), 2);
  assert.equal(g.hitRect(rects, { x: 420, y: 420 }, view), 2);
  assert.equal(g.hitRect(rects, { x: 600, y: 600 }, view), -1);
  assert.equal(g.hitRect([], { x: 1, y: 1 }, view), -1);
  assert.equal(g.hitRect(rects, { x: NaN, y: 1 }, view), -1);
  const zoomed = { s: 4, tx: -300, ty: -300 };
  assert.equal(g.hitRect(rects, { x: 100 * 4 - 300, y: 100 * 4 - 300 }, zoomed), 1);
});

test('MAX_MANUAL は妥当な正の整数', () => {
  assert.ok(Number.isInteger(g.MAX_MANUAL) && g.MAX_MANUAL >= 50 && g.MAX_MANUAL <= 1000);
});

test('normalizeSensitivity / sensitivityToMinScore / sensitivityLabel / filterRawFaces: 顔認識感度の境界と絞り込み', () => {
  assert.equal(g.normalizeSensitivity(50), 50);
  assert.equal(g.normalizeSensitivity(-10), 0);
  assert.equal(g.normalizeSensitivity(150), 100);
  assert.equal(g.normalizeSensitivity(42.6), 43);
  for (const bad of [null, undefined, '', NaN, Infinity, -Infinity, true, false, 'abc']) {
    assert.equal(g.normalizeSensitivity(bad, 50), 50, `不正値フォールバック: ${String(bad)}`);
  }

  assert.equal(g.sensitivityToMinScore(0), Infinity);
  assert.ok(Math.abs(g.sensitivityToMinScore(50) - 0.45) < 1e-9);
  assert.ok(Math.abs(g.sensitivityToMinScore(100) - g.RAW_MIN_FACE_SCORE) < 1e-9);

  let prev = Infinity;
  for (let s = 5; s <= 100; s += 5) {
    const cur = g.sensitivityToMinScore(s);
    assert.ok(cur < prev, `sensitivity ${s} should lower threshold`);
    prev = cur;
  }

  assert.equal(g.sensitivityLabel(0), 'OFF');
  assert.match(g.sensitivityLabel(50), /標準/);
  assert.match(g.sensitivityLabel(70), /広め/);
  assert.match(g.sensitivityLabel(95), /最大/);

  const raw = [
    { x: 10, y: 10, w: 50, h: 50, score: 0.72 },
    { x: 80, y: 10, w: 40, h: 40, score: 0.35 }
  ];
  assert.equal(g.filterRawFaces(raw, 50).length, 1);
  assert.equal(g.filterRawFaces(raw, 85).length, 2);
  assert.equal(g.filterRawFaces(raw, 0).length, 0);
  assert.deepEqual(g.filterRawFaces(null, 50), []);
});

test('hitManualHandle / moveRect / resizeRect: 手動枠の移動・リサイズ・削除ハンドル判定', () => {
  const box = { x: 100, y: 100, w: 100, h: 80 };
  const view = { s: 1, tx: 0, ty: 0 };
  assert.equal(g.hitManualHandle(box, { x: 218, y: 82 }, view), 'delete');
  assert.equal(g.hitManualHandle(box, { x: 100, y: 100 }, view), 'nw');
  assert.equal(g.hitManualHandle(box, { x: 200, y: 100 }, view), 'ne');
  assert.equal(g.hitManualHandle(box, { x: 100, y: 180 }, view), 'sw');
  assert.equal(g.hitManualHandle(box, { x: 200, y: 180 }, view), 'se');
  assert.equal(g.hitManualHandle(box, { x: 150, y: 140 }, view), 'move');
  assert.equal(g.hitManualHandle(box, { x: 400, y: 400 }, view), null);

  assert.deepEqual(g.moveRect(box, 30, -20, 400, 300), { x: 130, y: 80, w: 100, h: 80 });
  assert.deepEqual(g.moveRect(box, 999, 999, 400, 300), { x: 300, y: 220, w: 100, h: 80 });
  assert.deepEqual(g.moveRect(box, -999, -999, 400, 300), { x: 0, y: 0, w: 100, h: 80 });

  const resized = g.resizeRect(box, 'se', { x: 260, y: 240 }, 400, 300, 12);
  assert.deepEqual(resized, { x: 100, y: 100, w: 160, h: 140 });
  const minClamped = g.resizeRect(box, 'se', { x: 50, y: 50 }, 400, 300, 12);
  assert.deepEqual(minClamped, { x: 100, y: 100, w: 12, h: 12 });
});

test('boxBlurRGBA: 3パス分離ボックスブラーが単色を保持しつつ急峻なコントラストを平滑化する', () => {
  const w = 16, h = 16;
  const solid = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    solid[i * 4] = 120; solid[i * 4 + 1] = 140; solid[i * 4 + 2] = 160; solid[i * 4 + 3] = 255;
  }
  const solidOut = g.boxBlurRGBA(solid, w, h, 3, 3);
  assert.equal(solidOut[0], 120);
  assert.equal(solidOut[1], 140);
  assert.equal(solidOut[2], 160);

  const split = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      const v = x < 8 ? 0 : 255;
      split[p] = v; split[p + 1] = v; split[p + 2] = v; split[p + 3] = 255;
    }
  }
  const blurred = g.boxBlurRGBA(split, w, h, 3, 3);
  const leftEdge = blurred[(8 * w + 7) * 4];
  const rightEdge = blurred[(8 * w + 8) * 4];
  assert.ok(leftEdge > 30 && leftEdge < 200, `左境界が平滑化される: ${leftEdge}`);
  assert.ok(rightEdge > 55 && rightEdge < 225, `右境界が平滑化される: ${rightEdge}`);
  assert.ok(leftEdge < rightEdge);
});
