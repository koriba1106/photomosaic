import test from 'node:test';
import assert from 'node:assert/strict';
import * as g from '../src/geometry.js';

test('tilePlan: 全域を覆い、重なりがあり、端を超えない', () => {
  for (const [W, H, T] of [[4032, 3024, 1024], [4032, 3024, 640], [1000, 700, 640], [3000, 500, 1024], [5000, 5000, 640]]) {
    const tiles = g.tilePlan(W, H, T, 0.25);
    const cov = new Uint8Array(Math.ceil(W / 8) * Math.ceil(H / 8));
    for (const t of tiles) {
      assert.ok(t.x >= 0 && t.y >= 0 && t.x + t.w <= W && t.y + t.h <= H, 'inside');
      assert.ok(t.w <= T && t.h <= T);
    }
    for (let y = 0; y < H; y += 8) for (let x = 0; x < W; x += 8)
      assert.ok(tiles.some((t) => x >= t.x && x < t.x + t.w && y >= t.y && y < t.y + t.h), `covered ${x},${y} (${W}x${H},T${T})`);
  }
  assert.equal(g.tilePlan(500, 400, 1024).length, 1);
});

test('tilePlan: 顔が overlap 以下なら必ず1タイルに完全に収まる', () => {
  const W = 4032, H = 3024, T = 1024, ov = 0.25, face = 250;
  const tiles = g.tilePlan(W, H, T, ov);
  for (let y = 0; y <= H - face; y += 37) for (let x = 0; x <= W - face; x += 41)
    assert.ok(tiles.some((t) => x >= t.x && y >= t.y && x + face <= t.x + t.w && y + face <= t.y + t.h), `${x},${y}`);
});

test('touchesInnerEdge: 内側境界のみ判定、画像端は除外', () => {
  const t = { x: 1000, y: 0, w: 1024, h: 1024 };
  assert.equal(g.touchesInnerEdge({ x: 1001, y: 100, w: 50, h: 50 }, t, 4000, 3000), true);
  assert.equal(g.touchesInnerEdge({ x: 1500, y: 0, w: 50, h: 50 }, t, 4000, 3000), false); // 上端は画像端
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

test('carryOverrides: 近い顔にだけ手動設定を引き継ぐ', () => {
  const old = [{ x: 0, y: 0, w: 100, h: 100, override: 'keep' }, { x: 500, y: 0, w: 100, h: 100, override: 'mosaic' }];
  const nu = [{ x: 4, y: 3, w: 98, h: 99, override: null }, { x: 900, y: 0, w: 100, h: 100, override: null }];
  g.carryOverrides(old, nu);
  assert.equal(nu[0].override, 'keep'); assert.equal(nu[1].override, null);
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
  assert.equal(g.normalizeRect({ x: 300, y: 300 }, { x: 400, y: 400 }, 200, 100), null);        // 写真の外
  assert.equal(g.normalizeRect({ x: 10, y: 10 }, { x: 15, y: 40 }, 200, 100), null);            // 小さすぎる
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
  assert.equal(g.hitRect(rects, { x: 100, y: 100 }, view), 1);        // 入れ子は小さい方
  assert.equal(g.hitRect(rects, { x: 10, y: 10 }, view), 0);
  assert.equal(g.hitRect(rects, { x: 402, y: 402 }, view), 2);
  assert.equal(g.hitRect(rects, { x: 420, y: 420 }, view), 2);        // 4px 枠でも 44px 四方で当たる
  assert.equal(g.hitRect(rects, { x: 600, y: 600 }, view), -1);
  assert.equal(g.hitRect([], { x: 1, y: 1 }, view), -1);
  assert.equal(g.hitRect(rects, { x: NaN, y: 1 }, view), -1);
  const zoomed = { s: 4, tx: -300, ty: -300 };                         // 拡大・移動後の画面座標でも正しい
  assert.equal(g.hitRect(rects, { x: 100 * 4 - 300, y: 100 * 4 - 300 }, zoomed), 1);
});

test('MAX_MANUAL は妥当な正の整数', () => {
  assert.ok(Number.isInteger(g.MAX_MANUAL) && g.MAX_MANUAL >= 50 && g.MAX_MANUAL <= 1000);
});

// テスト用の合成画像生成ヘルパー（車体＋ナンバープレート文字描画）
function makeTestImage(W, H, bgRGB = [55, 62, 72]) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    data[i * 4] = bgRGB[0];
    data[i * 4 + 1] = bgRGB[1];
    data[i * 4 + 2] = bgRGB[2];
    data[i * 4 + 3] = 255;
  }
  const fillRect = (x0, y0, rw, rh, rgb) => {
    const xEnd = Math.min(W, Math.round(x0 + rw)), yEnd = Math.min(H, Math.round(y0 + rh));
    for (let y = Math.max(0, Math.round(y0)); y < yEnd; y++) {
      for (let x = Math.max(0, Math.round(x0)); x < xEnd; x++) {
        const p = (y * W + x) * 4;
        data[p] = rgb[0]; data[p + 1] = rgb[1]; data[p + 2] = rgb[2];
      }
    }
  };
  // ナンバープレート（上段：分類番号、下段：4桁ナンバー＋ハイフン）を描画
  const drawPlate = (px, py, pw, ph, plateRGB = [245, 248, 245], charRGB = [18, 65, 35]) => {
    fillRect(px, py, pw, ph, plateRGB);
    // 上段の小文字群（地域名・分類番号）
    const topY = py + ph * 0.16, topH = Math.max(2, ph * 0.20);
    for (const rx of [0.22, 0.33, 0.48, 0.57, 0.66]) {
      fillRect(px + pw * rx, topY, Math.max(2, pw * 0.055), topH, charRGB);
    }
    // 下段の4桁数字（2本の縦ストローク＋横バーを持つ数字パターン）とハイフン
    const botY = py + ph * 0.45, botH = Math.max(4, ph * 0.42);
    const sw = Math.max(1.5, pw * 0.032), dw = Math.max(4, pw * 0.13);
    const digitsX = [0.10, 0.22, 0.40, 0.63, 0.80]; // ひらがな + 4桁
    digitsX.forEach((dx, idx) => {
      const x = px + pw * dx;
      if (idx === 0) {
        fillRect(x, botY + botH * 0.2, sw * 1.4, botH * 0.6, charRGB);
      } else {
        // 数字の左右の縦画と上・中・下の横画
        fillRect(x, botY, sw, botH, charRGB);
        fillRect(x + dw - sw, botY, sw, botH, charRGB);
        fillRect(x, botY, dw, Math.max(1, botH * 0.18), charRGB);
        fillRect(x, botY + botH * 0.42, dw, Math.max(1, botH * 0.18), charRGB);
        fillRect(x, botY + botH * 0.82, dw, Math.max(1, botH * 0.18), charRGB);
      }
    });
    // ハイフン
    fillRect(px + pw * 0.55, botY + botH * 0.42, Math.max(2, pw * 0.05), Math.max(1.5, botH * 0.18), charRGB);
  };
  return { data, width: W, height: H, fillRect, drawPlate };
}

test('detectPlates: 白ナンバー・黄色ナンバー（軽）・緑ナンバー・大きいプレートを自動検出し、無関係な背景は誤検出しない', () => {
  // 1) 白ナンバー（普通車）
  const img1 = makeTestImage(320, 220, [50, 58, 70]);
  img1.drawPlate(110, 120, 80, 40, [245, 247, 245], [16, 62, 34]);
  const res1 = g.detectPlates(img1);
  assert.ok(res1.length >= 1, '白ナンバーを検出');
  assert.equal(res1[0].kind, 'plate');
  assert.ok(g.iou(res1[0], { x: 110, y: 120, w: 80, h: 40 }) > 0.35, `白ナンバーの位置が一致: ${JSON.stringify(res1[0])}`);

  // 2) 黄色ナンバー（軽自動車）
  const img2 = makeTestImage(320, 220, [40, 45, 52]);
  img2.drawPlate(90, 100, 92, 46, [242, 205, 30], [20, 20, 20]);
  const res2 = g.detectPlates(img2);
  assert.ok(res2.length >= 1, '黄色ナンバーを検出');
  assert.ok(g.iou(res2[0], { x: 90, y: 100, w: 92, h: 46 }) > 0.35, `黄色ナンバーの位置が一致: ${JSON.stringify(res2[0])}`);

  // 3) 緑ナンバー（事業用）
  const img3 = makeTestImage(320, 220, [180, 185, 190]);
  img3.drawPlate(100, 110, 88, 44, [20, 82, 48], [242, 246, 242]);
  const res3 = g.detectPlates(img3);
  assert.ok(res3.length >= 1, '緑ナンバーを検出');
  assert.ok(g.iou(res3[0], { x: 100, y: 110, w: 88, h: 44 }) > 0.35, `緑ナンバーの位置が一致: ${JSON.stringify(res3[0])}`);

  // 4) アップの大きなナンバープレート（ピラミッド縮小で検出）
  const img4 = makeTestImage(480, 320, [60, 65, 75]);
  img4.drawPlate(140, 110, 180, 90, [246, 248, 246], [15, 58, 30]);
  const res4 = g.detectPlates(img4);
  assert.ok(res4.length >= 1, '大きいナンバーも検出');
  assert.ok(g.iou(res4[0], { x: 140, y: 110, w: 180, h: 90 }) > 0.35, `大きいナンバーの位置が一致: ${JSON.stringify(res4[0])}`);

  // 5) ナンバーのない単色・グラデーション・赤ランプ・肌色領域では誤検出しない
  const blank = makeTestImage(320, 220, [70, 80, 95]);
  blank.fillRect(40, 60, 80, 40, [220, 30, 30]);   // 赤いテールランプ
  blank.fillRect(160, 60, 80, 80, [215, 160, 125]); // 肌色領域
  assert.equal(g.detectPlates(blank).length, 0, 'テールランプや肌色は誤検出しない');
});

test('expandFace: ナンバープレート枠（kind=plate）は縦横とも適度に拡張される', () => {
  const p = { x: 100, y: 100, w: 80, h: 40, kind: 'plate' };
  const r = g.expandFace(p, 1.6, 400, 300);
  assert.ok(r.w > 80 && r.w < 110 && r.h > 40 && r.h < 60, `適度な拡張: ${JSON.stringify(r)}`);
});

test('detectPlates: 斜め角度で見かけの横幅が狭いプレートも感度を上げると検出できる', () => {
  const img = makeTestImage(320, 220, [52, 58, 66]);
  // 幅64 x 高さ44 (縦横比 約1.45:1 の斜め風ナンバー)
  img.drawPlate(120, 96, 64, 44, [242, 245, 242], [18, 62, 34]);
  const res = g.detectPlates(img, { minScore: g.RAW_MIN_PLATE_SCORE, maxScaleLevels: 3 });
  assert.ok(res.length >= 1, '斜め比率のナンバーも下限スコアで検出');
  assert.ok(g.iou(res[0], { x: 120, y: 96, w: 64, h: 44 }) > 0.3);
});

test('normalizeSensitivity / sensitivityToMinScore / sensitivityLabel: 境界・不正値に堅牢', () => {
  assert.equal(g.normalizeSensitivity(50), 50);
  assert.equal(g.normalizeSensitivity(-10), 0);
  assert.equal(g.normalizeSensitivity(150), 100);
  assert.equal(g.normalizeSensitivity(42.6), 43);
  for (const bad of [null, undefined, '', NaN, Infinity, -Infinity, true, false, 'abc']) {
    assert.equal(g.normalizeSensitivity(bad, 50), 50, `不正値フォールバック: ${String(bad)}`);
  }

  assert.equal(g.sensitivityToMinScore('face', 0), Infinity);
  assert.equal(g.sensitivityToMinScore('plate', 0), Infinity);
  assert.ok(Math.abs(g.sensitivityToMinScore('face', 50) - 0.45) < 1e-9);
  assert.ok(Math.abs(g.sensitivityToMinScore('plate', 50) - 0.53) < 1e-9);
  assert.ok(Math.abs(g.sensitivityToMinScore('face', 100) - g.RAW_MIN_FACE_SCORE) < 1e-9);
  assert.ok(Math.abs(g.sensitivityToMinScore('plate', 100) - g.RAW_MIN_PLATE_SCORE) < 1e-9);

  for (const kind of ['face', 'plate']) {
    let prev = Infinity;
    for (let s = 5; s <= 100; s += 5) {
      const cur = g.sensitivityToMinScore(kind, s);
      assert.ok(cur < prev, `${kind} sensitivity ${s} should lower threshold`);
      prev = cur;
    }
  }

  assert.equal(g.sensitivityLabel(0), 'OFF');
  assert.match(g.sensitivityLabel(50), /標準/);
  assert.match(g.sensitivityLabel(70), /広め/);
  assert.match(g.sensitivityLabel(95), /最大/);
});

test('filterRawDetections: 顔とナンバーの感度が独立して動作し、OFFで対象のみ0件になる', () => {
  const raw = [
    { x: 10, y: 10, w: 50, h: 50, score: 0.72, kind: 'face' },
    { x: 80, y: 10, w: 40, h: 40, score: 0.35, kind: 'face' },
    { x: 150, y: 100, w: 80, h: 40, score: 0.65, kind: 'plate' },
    { x: 240, y: 120, w: 70, h: 35, score: 0.44, kind: 'plate' }
  ];

  // 標準 (50, 50): 顔0.45以上(1件), ナンバー0.53以上(1件)
  const std = g.filterRawDetections(raw, { faceSensitivity: 50, plateSensitivity: 50 });
  assert.equal(std.faces.length, 1);
  assert.equal(std.plates.length, 1);

  // 顔のみ広め(85)、ナンバーは厳しめ(20): 独立性確認
  const fWide = g.filterRawDetections(raw, { faceSensitivity: 85, plateSensitivity: 20 });
  assert.equal(fWide.faces.length, 2);
  assert.equal(fWide.plates.length, 0);

  // 顔OFF(0)、ナンバー最大(100)
  const fOff = g.filterRawDetections(raw, { faceSensitivity: 0, plateSensitivity: 100 });
  assert.equal(fOff.faces.length, 0);
  assert.equal(fOff.plates.length, 2);

  // 不正入力
  assert.deepEqual(g.filterRawDetections(null), { faces: [], plates: [] });
  assert.deepEqual(g.filterRawDetections([null, undefined, { x: 0, y: 0, w: 20, h: 20, kind: 'face' }], { faceSensitivity: 50 }).faces.length, 1);
});

test('findMatchingBoxIndex: 種別一致かつ IoU 最大の要素を返し、他種別とは一致しない', () => {
  const list = [
    { x: 10, y: 10, w: 100, h: 100, kind: 'face' },
    { x: 10, y: 10, w: 100, h: 50, kind: 'plate' }
  ];
  assert.equal(g.findMatchingBoxIndex(list, { x: 12, y: 12, w: 98, h: 98, kind: 'face' }), 0);
  assert.equal(g.findMatchingBoxIndex(list, { x: 12, y: 12, w: 98, h: 48, kind: 'plate' }), 1);
  assert.equal(g.findMatchingBoxIndex(list, { x: 10, y: 10, w: 100, h: 100, kind: 'plate' }), 1);
  assert.equal(g.findMatchingBoxIndex(list, { x: 500, y: 500, w: 50, h: 50, kind: 'face' }), -1);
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

  // 左半分=黒(0)、右半分=白(255) のエッジをぼかすと境界が滑らかになる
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
