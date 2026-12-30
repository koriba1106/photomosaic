// 純粋な幾何・顔検出後処理・保護エフェクト計算ロジック（DOM非依存。Node でテスト可能）

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** 画像 W×H を一辺 T の正方タイルで overlap(0-1) 重ねて覆う配置。T>=長辺なら全体1枚。 */
export function tilePlan(W, H, T, overlap = 0.25) {
  if (T >= Math.max(W, H)) return [{ x: 0, y: 0, w: W, h: H }];
  const tw = Math.min(T, W), th = Math.min(T, H);
  const step = T * (1 - overlap);
  const nx = W <= T ? 1 : Math.ceil((W - tw) / step) + 1;
  const ny = H <= T ? 1 : Math.ceil((H - th) / step) + 1;
  const out = [];
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      out.push({
        x: nx > 1 ? Math.round(i * (W - tw) / (nx - 1)) : 0,
        y: ny > 1 ? Math.round(j * (H - th) / (ny - 1)) : 0,
        w: tw,
        h: th
      });
    }
  }
  return out;
}

/** 検出枠がタイルの「内側の境界」に接していれば true（顔が途中で切れている可能性）。画像端への接触は除外。 */
export function touchesInnerEdge(b, t, W, H, eps = 2) {
  return (t.x > 0 && b.x - t.x <= eps) ||
         (t.y > 0 && b.y - t.y <= eps) ||
         (t.x + t.w < W && t.x + t.w - (b.x + b.w) <= eps) ||
         (t.y + t.h < H && t.y + t.h - (b.y + b.h) <= eps);
}

export function interArea(a, b) {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return ix * iy;
}

export function iou(a, b) {
  const i = interArea(a, b);
  return i / (a.w * a.h + b.w * b.h - i || 1);
}

/** 小さい方の枠のうち、重なっている割合 */
export function containment(a, b) {
  return interArea(a, b) / (Math.min(a.w * a.h, b.w * b.h) || 1);
}

/** スコア優先の貪欲マージ。同一の顔を複数スケールで検出した重複を1つに統合する。 */
export function mergeBoxes(boxes, { iouThr = 0.4, containThr = 0.65 } = {}) {
  const sorted = boxes.slice().sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || b.w * b.h - a.w * a.h);
  const kept = [];
  for (const b of sorted) {
    if (!kept.some((k) => iou(b, k) > iouThr || containment(b, k) > containThr)) kept.push(b);
  }
  return kept.sort((a, b) => a.y - b.y || a.x - b.x);
}

/** 顔検出枠を、髪・耳・あご周りまで隠せるよう拡張した矩形（画像内にクリップ、整数化）。手動枠はそのまま維持。 */
export function expandFace(f, factor, W, H) {
  if (f.manual) return clipRect(f.x, f.y, f.w, f.h, W, H);
  const w = f.w * factor;
  const h = f.h * factor * 1.1;
  const cx = f.x + f.w / 2;
  const cy = f.y + f.h / 2 - f.h * 0.08;
  return clipRect(cx - w / 2, cy - h / 2, w, h, W, H);
}

export function clipRect(x, y, w, h, W, H) {
  const x0 = clamp(Math.floor(x), 0, W);
  const y0 = clamp(Math.floor(y), 0, H);
  const x1 = clamp(Math.ceil(x + w), 0, W);
  const y1 = clamp(Math.ceil(y + h), 0, H);
  return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}

/** モザイクの格子数。顔が小さくても最低限は粗くし、極小領域では格子を減らす。 */
export function cellGrid(w, h, cellsAcross) {
  const nx = clamp(Math.min(cellsAcross, Math.floor(w / 3)), 2, 64);
  const ny = clamp(Math.round(nx * h / w), 2, 96);
  return { nx, ny };
}

/** 巻き数法による多角形内外判定 */
export function pointInPolygon(x, y, poly) {
  let wn = 0;
  for (let i = 0, n = poly.length; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n];
    if (a.y <= y) {
      if (b.y > y && (b.x - a.x) * (y - a.y) - (x - a.x) * (b.y - a.y) > 0) wn++;
    } else if (b.y <= y && (b.x - a.x) * (y - a.y) - (x - a.x) * (b.y - a.y) < 0) wn--;
  }
  return wn !== 0;
}

/** 矩形のうち、いずれかの多角形に含まれる割合（格子サンプリング。0〜1） */
export function coverage(rect, polys, n = 16) {
  if (!polys.length || rect.w <= 0 || rect.h <= 0) return 0;
  let hit = 0;
  for (let j = 0; j < n; j++) {
    const y = rect.y + (j + 0.5) / n * rect.h;
    for (let i = 0; i < n; i++) {
      const x = rect.x + (i + 0.5) / n * rect.w;
      if (polys.some((p) => pointInPolygon(x, y, p))) hit++;
    }
  }
  return hit / (n * n);
}

export const rectPoly = (a, b) => [
  { x: a.x, y: a.y }, { x: b.x, y: a.y }, { x: b.x, y: b.y }, { x: a.x, y: b.y }
];

export function bboxOf(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) {
    x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** 画面座標 ⇄ 画像座標。view = { s, tx, ty } */
export const toImage = (v, px, py) => ({ x: (px - v.tx) / v.s, y: (py - v.ty) / v.s });
export const toScreen = (v, x, y) => ({ x: x * v.s + v.tx, y: y * v.s + v.ty });

export function fitView(W, H, cw, ch, pad = 8) {
  const s = Math.min((cw - pad * 2) / W, (ch - pad * 2) / H);
  return { s, tx: (cw - W * s) / 2, ty: (ch - H * s) / 2 };
}

export function zoomAt(v, factor, cx, cy, minS, maxS) {
  const s = clamp(v.s * factor, minS, maxS), k = s / v.s;
  return { s, tx: cx - (cx - v.tx) * k, ty: cy - (cy - v.ty) * k };
}

/** 画像が画面外へ消えないよう、少なくとも keep px は見える位置に収める */
export function clampView(v, W, H, cw, ch, keep = 64) {
  const iw = W * v.s, ih = H * v.s;
  return {
    s: v.s,
    tx: clamp(v.tx, keep - iw, cw - keep),
    ty: clamp(v.ty, keep - ih, ch - keep)
  };
}

/** 再検出時に、ユーザーが付けた「残す/モザイク」の手動切替設定を引き継ぐ */
export function carryOverrides(oldFaces, newFaces, thr = 0.5) {
  for (const nf of newFaces) {
    let best = null, bi = thr;
    for (const of of oldFaces) {
      const v = iou(nf, of);
      if (v > bi) { bi = v; best = of; }
    }
    if (best) nf.override = best.override ?? null;
  }
  return newFaces;
}

/** target と最も重なりが大きい顔の添字を返す（閾値未満なら -1） */
export function findMatchingBoxIndex(list, target, thr = 0.5) {
  if (!Array.isArray(list) || !target) return -1;
  let bestIdx = -1, bestIou = thr;
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (!item) continue;
    const v = iou(target, item);
    if (v > bestIou) { bestIou = v; bestIdx = i; }
  }
  return bestIdx;
}

/** 長辺・総画素数の上限に収まる縮小後サイズ */
export function limitSize(w, h, maxPixels, maxSide) {
  const k = Math.min(1, Math.sqrt(maxPixels / (w * h)), maxSide / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)), scaled: k < 1 };
}

/* ---------- 顔認識感度の変換・フィルタリング ---------- */
export const DEFAULT_SENSITIVITY = 50;
export const RAW_MIN_FACE_SCORE = 0.22;

const FACE_SENS_BOUNDS = { strict: 0.84, standard: 0.45, wide: RAW_MIN_FACE_SCORE };

/** 感度入力を 0〜100 の整数へ正規化（不正値は fallback を返す） */
export function normalizeSensitivity(v, fallback = DEFAULT_SENSITIVITY) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return clamp(Math.round(n), 0, 100);
}

/** 顔認識感度 (0=OFF, 1..100) を最小信頼度スコア (Infinity または 0..1) へ変換 */
export function sensitivityToMinScore(sensitivity) {
  const s = normalizeSensitivity(sensitivity, DEFAULT_SENSITIVITY);
  if (s <= 0) return Infinity;
  const b = FACE_SENS_BOUNDS;
  if (s <= 50) return b.strict - (s / 50) * (b.strict - b.standard);
  return b.standard - ((s - 50) / 50) * (b.standard - b.wide);
}

/** 感度の説明ラベル（バッジ・読み上げ用） */
export function sensitivityLabel(sensitivity) {
  const s = normalizeSensitivity(sensitivity, DEFAULT_SENSITIVITY);
  if (s === 0) return 'OFF';
  if (s <= 25) return `かなり厳しめ (${s})`;
  if (s <= 44) return `厳しめ (${s})`;
  if (s <= 55) return `標準 (${s})`;
  if (s <= 75) return `広め (${s})`;
  return `最大 (${s})`;
}

/** 生の顔検出候補配列を、顔認識感度閾値で絞り込む */
export function filterRawFaces(raw, sensitivity = DEFAULT_SENSITIVITY) {
  if (!Array.isArray(raw)) return [];
  const minScore = sensitivityToMinScore(sensitivity);
  if (!Number.isFinite(minScore)) return [];
  const faces = [];
  for (const b of raw) {
    if (!b || typeof b !== 'object') continue;
    const score = Number.isFinite(b.score) ? b.score : 1;
    if (score >= minScore) faces.push(b);
  }
  return faces;
}

/* ---------- 手動モザイク枠の検証・移動・リサイズ ---------- */
export const MAX_MANUAL = 300;   // 手動で追加できる枠の上限（暴走・メモリ枯渇の防止）

/** ドラッグした2点（画像座標）→ 画像内に収めた整数矩形。不正値・小さすぎる・写真の外は null */
export function normalizeRect(a, b, W, H, minSize = 8) {
  if (!a || !b || ![a.x, a.y, b.x, b.y, W, H].every(Number.isFinite) || W <= 0 || H <= 0) return null;
  const r = clipRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(a.x - b.x), Math.abs(a.y - b.y), W, H);
  return r.w >= minSize && r.h >= minSize ? r : null;
}

/** 画面座標 p が当たる矩形の添字（重なる場合は面積が小さい方）。小さい枠も最低 minHalf*2 px の当たり判定にする。なければ -1 */
export function hitRect(rects, p, view, minHalf = 22) {
  if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return -1;
  let best = -1, bestArea = Infinity;
  rects.forEach((r, i) => {
    const cx = (r.x + r.w / 2) * view.s + view.tx;
    const cy = (r.y + r.h / 2) * view.s + view.ty;
    const hw = Math.max(r.w * view.s / 2, minHalf);
    const hh = Math.max(r.h * view.s / 2, minHalf);
    if (Math.abs(p.x - cx) <= hw && Math.abs(p.y - cy) <= hh && r.w * r.h < bestArea) {
      best = i;
      bestArea = r.w * r.h;
    }
  });
  return best;
}

/** 選択中の手動枠に対して、画面座標 p がどの操作ハンドル（'delete'|'nw'|'ne'|'sw'|'se'|'move'|null）に当たるかを返す */
export function hitManualHandle(box, p, view, hitR = 18) {
  if (!box || !p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
  const x0 = box.x * view.s + view.tx;
  const y0 = box.y * view.s + view.ty;
  const x1 = (box.x + box.w) * view.s + view.tx;
  const y1 = (box.y + box.h) * view.s + view.ty;
  const dist = (ax, ay) => Math.hypot(p.x - ax, p.y - ay);

  // 4隅のリサイズハンドルと右上外側の削除ボタンを最近傍で判定（誤削除を防止）
  const delX = x1 + 18, delY = y0 - 18;
  const targets = [
    ['nw', x0, y0, hitR],
    ['ne', x1, y0, hitR],
    ['sw', x0, y1, hitR],
    ['se', x1, y1, hitR],
    ['delete', delX, delY, Math.max(hitR, 18)]
  ];
  let bestId = null, bestD = Infinity;
  for (const [id, cx, cy, maxR] of targets) {
    const d = dist(cx, cy);
    if (d <= maxR && d < bestD) { bestD = d; bestId = id; }
  }
  if (bestId) return bestId;

  const padX = Math.max(0, 14 - (x1 - x0) / 2);
  const padY = Math.max(0, 14 - (y1 - y0) / 2);
  if (p.x >= x0 - padX && p.x <= x1 + padX && p.y >= y0 - padY && p.y <= y1 + padY) return 'move';
  return null;
}

/** 矩形を (dx, dy) だけ画像内に収めて平行移動（整数） */
export function moveRect(box, dx, dy, W, H) {
  if (!box || ![dx, dy, W, H].every(Number.isFinite) || W <= 0 || H <= 0) return null;
  const w = clamp(Math.round(box.w), 1, W);
  const h = clamp(Math.round(box.h), 1, H);
  const x = clamp(Math.round(box.x + dx), 0, Math.max(0, W - w));
  const y = clamp(Math.round(box.y + dy), 0, Math.max(0, H - h));
  return { x, y, w, h };
}

/** 矩形の指定コーナー ('nw'|'ne'|'sw'|'se') を pt へドラッグした結果を正規化して返す */
export function resizeRect(box, corner, pt, W, H, minSize = 12) {
  if (!box || !pt || ![pt.x, pt.y, W, H].every(Number.isFinite) || W <= 0 || H <= 0) return null;
  const bx0 = box.x, by0 = box.y, bx1 = box.x + box.w, by1 = box.y + box.h;
  const px = clamp(pt.x, 0, W), py = clamp(pt.y, 0, H);
  let x0 = bx0, y0 = by0, x1 = bx1, y1 = by1;
  if (corner === 'nw' || corner === 'sw') x0 = Math.min(px, bx1 - minSize);
  if (corner === 'ne' || corner === 'se') x1 = Math.max(px, bx0 + minSize);
  if (corner === 'nw' || corner === 'ne') y0 = Math.min(py, by1 - minSize);
  if (corner === 'sw' || corner === 'se') y1 = Math.max(py, by0 + minSize);
  return clipRect(x0, y0, x1 - x0, y1 - y0, W, H);
}

/** 3パス分離ボックスブラー（純粋計算・ガウスぼかし近似。クロスブラウザで完全に同一結果を保証） */
export function boxBlurRGBA(src, w, h, radius, passes = 3) {
  if (!src || w <= 0 || h <= 0 || radius <= 0) return new Uint8ClampedArray(src || 0);
  const r = clamp(Math.round(radius), 1, Math.max(1, Math.min(w, h) - 1));
  const len = w * h * 4;
  let cur = new Uint8ClampedArray(src);
  let tmp = new Uint8ClampedArray(len);
  const win = r * 2 + 1;

  for (let pass = 0; pass < passes; pass++) {
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let sr = 0, sg = 0, sb = 0, sa = 0;
      for (let i = -r; i <= r; i++) {
        const p = (row + clamp(i, 0, w - 1)) * 4;
        sr += cur[p]; sg += cur[p + 1]; sb += cur[p + 2]; sa += cur[p + 3];
      }
      for (let x = 0; x < w; x++) {
        const dst = (row + x) * 4;
        tmp[dst] = Math.round(sr / win);
        tmp[dst + 1] = Math.round(sg / win);
        tmp[dst + 2] = Math.round(sb / win);
        tmp[dst + 3] = Math.round(sa / win);
        const addP = (row + clamp(x + r + 1, 0, w - 1)) * 4;
        const subP = (row + clamp(x - r, 0, w - 1)) * 4;
        sr += cur[addP] - cur[subP];
        sg += cur[addP + 1] - cur[subP + 1];
        sb += cur[addP + 2] - cur[subP + 2];
        sa += cur[addP + 3] - cur[subP + 3];
      }
    }
    for (let x = 0; x < w; x++) {
      let sr = 0, sg = 0, sb = 0, sa = 0;
      for (let i = -r; i <= r; i++) {
        const p = (clamp(i, 0, h - 1) * w + x) * 4;
        sr += tmp[p]; sg += tmp[p + 1]; sb += tmp[p + 2]; sa += tmp[p + 3];
      }
      for (let y = 0; y < h; y++) {
        const dst = (y * w + x) * 4;
        cur[dst] = Math.round(sr / win);
        cur[dst + 1] = Math.round(sg / win);
        cur[dst + 2] = Math.round(sb / win);
        cur[dst + 3] = Math.round(sa / win);
        const addP = (clamp(y + r + 1, 0, h - 1) * w + x) * 4;
        const subP = (clamp(y - r, 0, h - 1) * w + x) * 4;
        sr += tmp[addP] - tmp[subP];
        sg += tmp[addP + 1] - tmp[subP + 1];
        sb += tmp[addP + 2] - tmp[subP + 2];
        sa += tmp[addP + 3] - tmp[subP + 3];
      }
    }
  }
  return cur;
}
