import * as G from './geometry.js';

/* =====================================================================
   プライバシー保護（モザイク・ぼかし・塗りつぶし）の統一描画エンジン
   - プレビューと書き出しで完全に同一の描画データを使用し、見たままの結果を保証
   - ぼかしはブラウザ依存の ctx.filter を使わず、縮小＋3パス分離ボックスブラーで
     iOS Safari を含む全ブラウザで一貫した不可逆ぼかしを生成する
   ===================================================================== */

const scratch = document.createElement('canvas');
const scratchCtx = scratch.getContext('2d', { willReadFrequently: true });

export const EFFECT_TYPES = ['mosaic', 'blur', 'fill'];
export const SHAPE_TYPES = ['rounded', 'rect', 'ellipse'];
export const FILL_TONES = ['auto', 'dark', 'silver'];

/** 対象の種別（顔・ナンバー・手動）に応じた安全なクリップ形状を決定 */
export function resolveShape(target, shape) {
  // ナンバープレートや手動枠は四隅の文字が露出しないよう、楕円指定でも控えめな角丸または四角にする
  if (target.kind === 'plate') return shape === 'rect' ? 'rect' : 'plate-rounded';
  if (target.manual) return shape === 'ellipse' ? 'ellipse' : shape === 'rect' ? 'rect' : 'manual-rounded';
  return shape === 'rect' ? 'rect' : shape === 'ellipse' ? 'ellipse' : 'rounded';
}

/** クリップパスを構築（呼び出し側で save/restore する） */
function clipShapePath(c, x, y, w, h, shapeMode) {
  if (shapeMode === 'rect' || w < 6 || h < 6) return false;
  c.beginPath();
  if (shapeMode === 'ellipse') {
    c.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
  } else {
    const ratio = shapeMode === 'plate-rounded' ? 0.1 : shapeMode === 'manual-rounded' ? 0.12 : 0.22;
    const rad = Math.max(2, Math.min(w, h) * ratio);
    if (typeof c.roundRect === 'function') {
      c.roundRect(x, y, w, h, rad);
    } else {
      const r = Math.min(rad, w / 2, h / 2);
      c.moveTo(x + r, y);
      c.lineTo(x + w - r, y);
      c.quadraticCurveTo(x + w, y, x + w, y + r);
      c.lineTo(x + w, y + h - r);
      c.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      c.lineTo(x + r, y + h);
      c.quadraticCurveTo(x, y + h, x, y + h - r);
      c.lineTo(x, y + r);
      c.quadraticCurveTo(x, y, x + r, y);
      c.closePath();
    }
  }
  c.clip();
  return true;
}

/** 指定ターゲットの保護データ（モザイク格子／ぼかしパッチ／塗りつぶし色）を生成・キャッシュ */
export function getRedaction(f, img, params) {
  const { W, H, source } = img;
  const effect = params.effect || 'mosaic';
  const shape = resolveShape(f, params.shape || 'rounded');
  const cells = params.cells ?? 7;
  const blurLevel = params.blur ?? 6;
  const fillTone = params.fillTone || 'auto';
  const margin = params.margin ?? 1.6;

  const key = `${f.kind || 'f'}|${f.x}|${f.y}|${f.w}|${f.h}|${margin}|${effect}|${shape}|${cells}|${blurLevel}|${fillTone}`;
  if (f._ck === key) return f._effect;

  // 楕円形状は検出顔全体を100%内包するためわずかに広めに確保
  const effectiveMargin = (!f.manual && f.kind !== 'plate' && shape === 'ellipse')
    ? Math.min(2.35, margin * 1.08)
    : margin;
  const r = G.expandFace(f, effectiveMargin, W, H);
  if (r.w < 2 || r.h < 2) {
    f._ck = key;
    f._effect = null;
    return null;
  }

  let data = null;

  if (effect === 'mosaic') {
    const { nx, ny } = G.cellGrid(r.w, r.h, cells);
    scratch.width = r.w;
    scratch.height = r.h;
    scratchCtx.drawImage(source, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
    const px = scratchCtx.getImageData(0, 0, r.w, r.h).data;
    const col = new Uint16Array(r.w), row = new Uint16Array(r.h);
    for (let x = 0; x < r.w; x++) col[x] = Math.min(nx - 1, Math.floor(x * nx / r.w));
    for (let y = 0; y < r.h; y++) row[y] = Math.min(ny - 1, Math.floor(y * ny / r.h));
    const sum = new Float64Array(nx * ny * 3), cnt = new Uint32Array(nx * ny);
    for (let y = 0; y < r.h; y++) {
      const rb = row[y] * nx;
      for (let x = 0; x < r.w; x++) {
        const ci = rb + col[x], p = (y * r.w + x) * 4;
        sum[ci * 3] += px[p]; sum[ci * 3 + 1] += px[p + 1]; sum[ci * 3 + 2] += px[p + 2]; cnt[ci]++;
      }
    }
    const colors = new Array(nx * ny);
    for (let i = 0; i < nx * ny; i++) {
      const n = cnt[i] || 1;
      colors[i] = `rgb(${Math.round(sum[i * 3] / n)},${Math.round(sum[i * 3 + 1] / n)},${Math.round(sum[i * 3 + 2] / n)})`;
    }
    scratch.width = scratch.height = 1;
    data = { effect: 'mosaic', shape, r, nx, ny, colors };
  } else if (effect === 'blur') {
    // 縮小作業グリッドへ描画 → 3パス分離ボックスブラー → オフスクリーン canvas にキャッシュ
    const maxWork = 96;
    const scale = Math.min(1, maxWork / Math.max(r.w, r.h));
    const bw = Math.max(4, Math.round(r.w * scale));
    const bh = Math.max(4, Math.round(r.h * scale));
    scratch.width = bw;
    scratch.height = bh;
    scratchCtx.imageSmoothingEnabled = true;
    scratchCtx.imageSmoothingQuality = 'high';
    scratchCtx.drawImage(source, r.x, r.y, r.w, r.h, 0, 0, bw, bh);
    const imgData = scratchCtx.getImageData(0, 0, bw, bh);
    const minSide = Math.min(bw, bh);
    const radius = G.clamp(Math.round(minSide * (0.06 + blurLevel * 0.028)), 2, Math.max(2, Math.floor(minSide * 0.45)));
    const blurred = G.boxBlurRGBA(imgData.data, bw, bh, radius, 3);
    const patch = document.createElement('canvas');
    patch.width = bw;
    patch.height = bh;
    const pctx = patch.getContext('2d');
    if (!pctx) throw new Error('blur canvas');
    pctx.putImageData(new ImageData(blurred, bw, bh), 0, 0);
    scratch.width = scratch.height = 1;
    data = { effect: 'blur', shape, r, patch };
  } else {
    // 塗りつぶし：自動平均色／ダークグレー／ライトシルバー
    let color = '#2c323b';
    if (fillTone === 'silver') {
      color = '#cfd4dc';
    } else if (fillTone === 'auto') {
      const sw = Math.min(32, r.w), sh = Math.min(32, r.h);
      scratch.width = sw;
      scratch.height = sh;
      scratchCtx.drawImage(source, r.x, r.y, r.w, r.h, 0, 0, sw, sh);
      const px = scratchCtx.getImageData(0, 0, sw, sh).data;
      let sr = 0, sg = 0, sb = 0;
      const n = sw * sh;
      for (let i = 0; i < n; i++) {
        sr += px[i * 4]; sg += px[i * 4 + 1]; sb += px[i * 4 + 2];
      }
      scratch.width = scratch.height = 1;
      color = `rgb(${Math.round(sr / n)},${Math.round(sg / n)},${Math.round(sb / n)})`;
    }
    data = { effect: 'fill', shape, r, color };
  }

  f._effect = data;
  f._ck = key;
  return data;
}

/** 保護データを任意のスケール・オフセットでキャンバスに描画（プレビュー・書き出し共通） */
export function drawRedaction(c, data, s, tx, ty) {
  const { effect, shape, r } = data;
  const rx = r.x * s + tx;
  const ry = r.y * s + ty;
  const rw = r.w * s;
  const rh = r.h * s;

  c.save();
  clipShapePath(c, rx, ry, rw, rh, shape);

  if (effect === 'mosaic') {
    const { nx, ny, colors } = data;
    for (let j = 0; j < ny; j++) {
      const y0 = Math.floor((r.y + j * r.h / ny) * s + ty);
      const y1 = Math.ceil((r.y + (j + 1) * r.h / ny) * s + ty);
      for (let i = 0; i < nx; i++) {
        const x0 = Math.floor((r.x + i * r.w / nx) * s + tx);
        const x1 = Math.ceil((r.x + (i + 1) * r.w / nx) * s + tx);
        c.fillStyle = colors[j * nx + i];
        c.fillRect(x0, y0, x1 - x0, y1 - y0);
      }
    }
  } else if (effect === 'blur') {
    c.imageSmoothingEnabled = true;
    c.imageSmoothingQuality = 'high';
    c.drawImage(data.patch, rx, ry, rw, rh);
  } else {
    c.fillStyle = data.color;
    c.fillRect(Math.floor(rx), Math.floor(ry), Math.ceil(rw) + 1, Math.ceil(rh) + 1);
  }

  c.restore();
}
