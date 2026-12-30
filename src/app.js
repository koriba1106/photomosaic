import * as G from './geometry.js';
import * as M from './mosaic.js';
import { sniffImage } from './imageinfo.js';
import {
  FACE_API_SCRIPT,
  FACE_API_MODEL_DIR,
  FACE_MODEL_MANIFEST,
  FACE_MODEL_WEIGHTS,
  SCRIPT_SRI,
  verifyAsset,
  refreshFile,
  IntegrityError
} from './integrity.js';

/* =====================================================================
   写り込み顔モザイク — ローカル写真プライバシー編集スタジオ
   - 画像は端末内でのみ処理（外部送信なし。CSP でも通信を遮断）
   - 顔検出: face-api (SSD MobileNet v1) を同梱し、全体＋タイル分割で小さい顔まで検出
   - ナンバープレート検出: 白・黄（軽）・緑（事業用）等をマルチスケール自動検出
   - 保護スタイル: モザイク / ぼかし / 塗りつぶし × 角丸 / 四角 / 楕円（プレビュー・書き出し完全一致）
   - 安全側（fail-closed）設計: 適用できなかった場合はモザイクなし画像を書き出さず中断
   ===================================================================== */

// 他サイトの iframe 内では起動しない（src/guard.js が案内を表示する）
let framed = false;
try { framed = window.top !== window.self; } catch { framed = true; }
if (framed) throw new Error('framed');

const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);
const APP_VERSION = '2.0.0';                // package.json・sw.js・CHANGELOG と一致させる
const MAX_FILE_BYTES = 100 * 1024 * 1024;   // 入力ファイルの上限
const MAX_SOURCE_PIXELS = 120e6;            // デコード前に弾く上限（画像爆弾対策）
const MAX_PIXELS = 16e6;                    // 処理用に縮小する上限（iOS Safari の canvas 上限対策）
const MAX_SIDE = 8192;
const KEEP_THRESHOLD = 0.5;
const PREVIEW_SIDE = 1600;
const PARAMS = new URLSearchParams(location.search);
const LOCAL = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) || location.protocol === 'file:';
const DEBUG = PARAMS.has('debug') && LOCAL;

const EXPORT_FORMATS = {
  'jpeg-high': { mime: 'image/jpeg', quality: 0.93, ext: 'jpg', label: 'JPEG (高画質)' },
  'jpeg-light': { mime: 'image/jpeg', quality: 0.82, ext: 'jpg', label: 'JPEG (軽量)' },
  png: { mime: 'image/png', quality: undefined, ext: 'png', label: 'PNG (無劣化)' }
};

const TOOL_HINTS = {
  toggle: '枠をタップで保護の ON/OFF 切替・手動枠をタップで位置やサイズ調整。ドラッグで画面移動できます。',
  manual: '隠したい場所をドラッグで囲んで手動枠を追加します。既存の枠をタップすると選択・調整できます。'
};
const TOOL_HINTS_SP = {
  toggle: '枠タップで切替・ドラッグで移動／2本指で拡大',
  manual: '隠したい場所をドラッグで囲んで手動枠を追加'
};
const HINT_ORIGINAL = '元の画像を表示中です（ドラッグで移動）。保存時は常に保護が適用されます。';
const HINT_ORIGINAL_SP = '元画像を表示中（保存時は保護が適用されます）';

const el = {
  app: $('#app'),
  layout: $('#layout'),
  stage: $('#stage'),
  cv: $('#cv'),
  file: $('#file'),
  fileZone: $('#file-zone'),
  boot: $('#boot-error'),
  chip: $('#chip'),
  chipText: $('#chip-text'),
  chipProgress: $('#chip-progress'),
  legend: $('#legend'),
  selectionBar: $('#selection-bar'),
  btnDeleteSelected: $('#btn-delete-selected'),
  btnDeselect: $('#btn-deselect'),
  canvasHud: $('#canvas-hud'),
  zIn: $('#z-in'),
  zOut: $('#z-out'),
  zFit: $('#z-fit'),
  toast: $('#toast'),
  busy: $('#busy'),
  busyText: $('#busy-text'),
  hintPc: $('#hint-pc'),
  hintSp: $('#hint-sp'),
  infoPc: $('#info-pc'),
  info: $('#info'),
  ver: $('#ver'),
  // ヘッダー・操作
  btnOpen: $('#btn-open'),
  btnOpenMobile: $('#btn-open-mobile'),
  undo: $('#undo'),
  redo: $('#redo'),
  save: $('#save'),
  btnOverlay: $('#btn-overlay'),
  btnOverlayMobile: $('#btn-overlay-mobile'),
  btnOriginal: $('#btn-original'),
  btnOriginalMobile: $('#btn-original-mobile'),
  // モバイルドック・ボトムシート
  btnDockStyle: $('#btn-dock-style'),
  btnDockDetect: $('#btn-dock-detect'),
  settings: $('#settings'),
  settingsCloseBtn: $('#btn-settings-close'),
  paneStyle: $('#pane-style'),
  paneDetect: $('#pane-detect'),
  // スタイル設定
  fieldCells: $('#field-cells'),
  fieldBlur: $('#field-blur'),
  fieldFill: $('#field-fill'),
  rCells: $('#r-cells'),
  oCells: $('#o-cells'),
  rBlur: $('#r-blur'),
  oBlur: $('#o-blur'),
  rMargin: $('#r-margin'),
  oMargin: $('#o-margin'),
  // 検出・統計
  oTotal: $('#o-total'),
  statFace: $('#stat-face'),
  statPlate: $('#stat-plate'),
  oManual: $('#o-manual'),
  reset: $('#btn-reset'),
  keepAll: $('#btn-keep-all'),
  clearManual: $('#btn-clear-manual'),
  redetect: $('#btn-redetect'),
  faceSens: $('#r-face-sens'),
  oFaceSens: $('#o-face-sens'),
  faceDec: $('#btn-face-dec'),
  faceInc: $('#btn-face-inc'),
  faceReset: $('#btn-face-reset'),
  plateSens: $('#r-plate-sens'),
  oPlateSens: $('#o-plate-sens'),
  plateDec: $('#btn-plate-dec'),
  plateInc: $('#btn-plate-inc'),
  plateReset: $('#btn-plate-reset'),
  // 確認モーダル
  modal: $('#modal'),
  mImg: $('#m-img'),
  mCompare: $('#m-compare'),
  mNote: $('#m-note'),
  mMeta: $('#m-meta'),
  mShare: $('#m-share'),
  mDownload: $('#m-download'),
  mCopy: $('#m-copy'),
  mOpen: $('#m-open'),
  mClose: $('#m-close'),
  mCloseX: $('#m-close-x')
};

const ctx = el.cv.getContext('2d');

const S = {
  img: null,               // { source, preview, W, H, name, scaled, origW, origH }
  view: { s: 1, tx: 0, ty: 0 },
  fitted: true,
  fitScale: 1,
  minS: 0.05,
  maxS: 16,
  regions: [],
  faces: [],
  raw: [],
  history: [],             // [{ undo, redo }]
  redoStack: [],           // [{ undo, redo }]
  overrideHistory: [],
  manual: [],              // 手動追加枠 { x, y, w, h, manual:true, auto:'mosaic' }
  selectedManual: null,    // 選択中の手動枠オブジェクト参照
  exporting: false,
  settingsOpen: false,
  activeTab: 'style',      // 'style' | 'detect'
  tool: 'toggle',          // 'toggle' | 'manual'
  showOriginal: false,
  showOverlay: true,
  exportFormat: 'jpeg-high',
  params: {
    effect: 'mosaic',      // 'mosaic' | 'blur' | 'fill'
    shape: 'rounded',      // 'rounded' | 'rect' | 'ellipse'
    cells: 7,
    blur: 6,
    fillTone: 'auto',      // 'auto' | 'dark' | 'silver'
    margin: 1.6,
    detail: 'standard',
    faceSens: G.DEFAULT_SENSITIVITY,
    plateSens: G.DEFAULT_SENSITIVITY
  },
  detect: { state: 'idle', progress: 0, run: 0, faceFetched: false, plateFetched: false },
  cssW: 0,
  cssH: 0,
  dpr: 1,
  loadSeq: 0,
  pointers: new Map(),
  gesture: null,
  drawing: null,
  spaceDown: false,
  dirty: false,
  resultUrl: null,
  resultBlob: null,
  resultApplied: 0,
  compareOrigUrl: null,
  modalShowingOrig: false,
  seenZoomTip: false,
  seenDetailTip: false
};

/* ---------- ユーティリティ ---------- */
const tick = () => new Promise((r) => setTimeout(r, 0));
let toastTimer;
function toast(msg, ms = 2600) {
  el.toast.textContent = msg;
  el.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.toast.hidden = true; }, ms);
}

function setBusy(on, text = '処理中…') {
  el.busy.hidden = !on;
  el.busyText.textContent = text;
  if ('inert' in el.layout) el.layout.inert = on;
}

function formatBytes(n) {
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

const isMosaic = (f) => f.auto === 'mosaic';
const mosaicFaces = () => S.faces.filter(isMosaic);
const mosaicTargets = () => [...mosaicFaces(), ...S.manual];
const getCells = (f) => (S.img ? M.getRedaction(f, S.img, S.params) : null);

let lastErrToast = 0;
function reportUnexpected(e) {
  console.error(e);
  if (Date.now() - lastErrToast < 4000) return;
  lastErrToast = Date.now();
  toast('予期しないエラーが発生しました。もう一度お試しください。', 4000);
}
window.addEventListener('error', (e) => reportUnexpected(e.error || e.message));
window.addEventListener('unhandledrejection', (e) => reportUnexpected(e.reason));

if (!window.isSecureContext && !LOCAL) {
  el.boot.textContent = '安全でない接続（http）で開かれています。第三者に改ざんされる恐れがあるため、HTTPS のアドレスで利用してください。';
  el.boot.hidden = false;
}

/* ---------- 履歴（Undo / Redo） ---------- */
function pushHistory(undoFn, redoFn) {
  S.history.push({ undo: undoFn, redo: redoFn });
  if (S.history.length > 200) S.history.shift();
  S.redoStack = [];
}

function undo() {
  const item = S.history.pop();
  if (!item) return;
  S.selectedManual = null;
  item.undo();
  if (item.redo) S.redoStack.push(item);
  updateUI();
  requestRender();
}

function redo() {
  const item = S.redoStack.pop();
  if (!item || !item.redo) return;
  S.selectedManual = null;
  item.redo();
  S.history.push(item);
  updateUI();
  requestRender();
}

/* ---------- 画像の読み込み（入力を信用せず先頭バイトと画素数を検査） ---------- */
async function decodeImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const im = new Image();
    im.decoding = 'async';
    im.src = url;
    await im.decode();
    return im;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function loadFile(file) {
  if (!file) return;
  const seq = ++S.loadSeq;
  if (file.size > MAX_FILE_BYTES) {
    toast('ファイルが大きすぎます（100MBまで）。', 5000);
    return;
  }
  setBusy(true, '写真を読み込み中…');
  try {
    const info = sniffImage(new Uint8Array(await file.slice(0, 1 << 20).arrayBuffer()));
    if (seq !== S.loadSeq) return;
    if (!info) {
      toast('対応していない形式です。JPEG・PNG・WebP・GIF・BMP の写真を選んでください。', 5000);
      return;
    }
    if (info.width * info.height > MAX_SOURCE_PIXELS) {
      toast(`画像が大きすぎます（${info.width}×${info.height}）。1億2千万画素以下の写真を選んでください。`, 6000);
      return;
    }
    const im = await decodeImage(file);
    if (seq !== S.loadSeq) return;
    const nw = im.naturalWidth, nh = im.naturalHeight;
    if (!nw || !nh || nw * nh > MAX_SOURCE_PIXELS) throw new Error('size');
    const { w, h, scaled } = G.limitSize(nw, nh, MAX_PIXELS, MAX_SIDE);
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const cx = c.getContext('2d');
    if (!cx) throw new Error('canvas');
    cx.imageSmoothingQuality = 'high';
    cx.drawImage(im, 0, 0, w, h);
    let source = c;
    try { source = await createImageBitmap(c); c.width = c.height = 0; } catch { /* canvas を維持 */ }

    const k = Math.min(1, PREVIEW_SIDE / Math.max(w, h));
    const preview = document.createElement('canvas');
    preview.width = Math.max(1, Math.round(w * k));
    preview.height = Math.max(1, Math.round(h * k));
    const pc = preview.getContext('2d');
    pc.imageSmoothingQuality = 'high';
    pc.drawImage(source, 0, 0, preview.width, preview.height);
    if (seq !== S.loadSeq) return;

    cancelDetection();
    if (S.img && S.img.source.close) S.img.source.close();
    const base = (file.name || 'photo')
      .replace(/\.[^.]+$/, '')
      .replace(/[^\w\u3040-\u30ff\u3400-\u9fff-]+/g, '_')
      .replace(/^[._-]+/, '')
      .slice(0, 60) || 'photo';

    S.img = { source, preview, W: w, H: h, name: base, scaled, origW: nw, origH: nh };
    S.regions = [];
    S.faces = [];
    S.manual = [];
    S.selectedManual = null;
    S.raw = [];
    S.history = [];
    S.redoStack = [];
    S.overrideHistory = [];
    S.detect.faceFetched = false;
    S.detect.plateFetched = false;
    S.drawing = null;
    S.gesture = null;
    S.pointers.clear();
    setSettingsOpen(false);
    el.app.classList.add('has-image');
    el.stage.classList.add('has-image');
    el.canvasHud.hidden = false;
    closeResult();
    resizeCanvas();
    fitToScreen();
    S.tool = 'toggle';
    syncToolbar(false);
    const metaText = `${nw} × ${nh} px` + (scaled ? ` → ${w} × ${h} px に最適化` : '');
    el.info.textContent = metaText;
    el.infoPc.textContent = metaText;
    updateUI();
    if (!S.seenZoomTip) {
      S.seenZoomTip = true;
      toast('枠をタップして ON/OFF 切替・ドラッグで移動できます', 3600);
    }
    runDetection();
  } catch (e) {
    console.error(e);
    if (seq === S.loadSeq) {
      toast('この画像は読み込めませんでした。別の写真でお試しください（HEIC は JPEG への変換が必要な場合があります）。', 5000);
    }
  } finally {
    if (seq === S.loadSeq) setBusy(false);
  }
}

/* ---------- 顔検出エンジン ---------- */
const engine = { ready: false, loading: null, backend: '' };

function loadScript(src, integrity) {
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src;
    s.integrity = integrity;
    s.onload = res;
    s.onerror = () => { s.remove(); rej(new Error('load ' + src)); };
    document.head.appendChild(s);
  });
}

async function ensureEngine() {
  if (engine.ready) return;
  if (!engine.loading) {
    engine.loading = (async () => {
      await verifyAsset(FACE_MODEL_MANIFEST);
      await verifyAsset(FACE_MODEL_WEIGHTS);
      if (!window.faceapi) {
        try {
          await loadScript(FACE_API_SCRIPT, SCRIPT_SRI[FACE_API_SCRIPT]);
        } catch {
          await refreshFile(FACE_API_SCRIPT);
          await loadScript(FACE_API_SCRIPT, SCRIPT_SRI[FACE_API_SCRIPT]);
        }
      }
      const tf = window.faceapi.tf;
      const q = PARAMS.get('backend');
      const order = q === 'cpu' ? ['cpu'] : q === 'webgl' ? ['webgl'] : ['webgl', 'cpu'];
      for (const b of order) {
        try {
          if (await tf.setBackend(b)) { await tf.ready(); engine.backend = b; break; }
        } catch { /* 次へ */ }
      }
      if (!engine.backend) throw new Error('no backend');
      await window.faceapi.nets.ssdMobilenetv1.loadFromUri(FACE_API_MODEL_DIR);
      engine.ready = true;
    })().catch((e) => { engine.loading = null; throw e; });
  }
  return engine.loading;
}

async function detectCanvas(canvas) {
  const toBoxes = (r) => r.map((d) => ({ x: d.box.x, y: d.box.y, w: d.box.width, h: d.box.height, score: d.score }));
  const opt = new window.faceapi.SsdMobilenetv1Options({ minConfidence: G.RAW_MIN_FACE_SCORE, maxResults: 100 });
  try {
    return toBoxes(await window.faceapi.detectAllFaces(canvas, opt));
  } catch (e) {
    if (engine.backend === 'webgl') {
      console.warn('webgl failed, falling back to cpu', e);
      await window.faceapi.tf.setBackend('cpu');
      await window.faceapi.tf.ready();
      engine.backend = 'cpu';
      return toBoxes(await window.faceapi.detectAllFaces(canvas, opt));
    }
    throw e;
  }
}

function detectionLevels(W, H, detail) {
  const max = Math.max(W, H);
  const levels = [{ kind: 'whole' }];
  for (const T of detail === 'high' ? [1024, 640] : [1024]) {
    if (T <= max * 0.6) levels.push({ kind: 'tiles', T, tiles: G.tilePlan(W, H, T, 0.25) });
  }
  return levels;
}

function cancelDetection() {
  S.detect.run++;
  if (S.detect.state === 'running' || S.detect.state === 'loading') S.detect.state = 'idle';
}

function detectPlatesFromImage(img, work, wctx, detail) {
  const maxSide = detail === 'high' ? 1800 : 1280;
  const pk = Math.min(1, maxSide / Math.max(img.W, img.H));
  const pw = Math.max(1, Math.round(img.W * pk)), ph = Math.max(1, Math.round(img.H * pk));
  work.width = pw;
  work.height = ph;
  wctx.imageSmoothingQuality = 'high';
  wctx.drawImage(img.source, 0, 0, img.W, img.H, 0, 0, pw, ph);
  const found = G.detectPlates(wctx.getImageData(0, 0, pw, ph), {
    minScore: G.RAW_MIN_PLATE_SCORE,
    maxScaleLevels: detail === 'high' ? 4 : 3
  });
  return found.map((p) => ({
    x: Math.round(p.x / pk),
    y: Math.round(p.y / pk),
    w: Math.round(p.w / pk),
    h: Math.round(p.h / pk),
    score: p.score,
    kind: 'plate'
  }));
}

async function runDetection({ resetRaw = true } = {}) {
  const img = S.img;
  if (!img) return;
  const run = ++S.detect.run;
  const alive = () => run === S.detect.run && S.img === img;
  const prevFaces = S.faces.slice();
  if (resetRaw) {
    S.raw = [];
    S.detect.faceFetched = false;
    S.detect.plateFetched = false;
  }

  const wantPlate = S.params.plateSens > 0 && (resetRaw || !S.detect.plateFetched);
  const wantFace = S.params.faceSens > 0 && (resetRaw || !S.detect.faceFetched);

  if (!wantPlate && !wantFace) {
    S.detect.state = 'done';
    S.detect.progress = 1;
    applyDetections(prevFaces);
    return;
  }

  S.detect.state = wantFace ? 'loading' : 'running';
  S.detect.progress = 0;
  updateUI();

  const work = document.createElement('canvas');
  const wctx = work.getContext('2d', { willReadFrequently: true });

  if (wantPlate) {
    try {
      S.raw = S.raw.filter((b) => b.kind !== 'plate');
      for (const p of detectPlatesFromImage(img, work, wctx, S.params.detail)) S.raw.push(p);
      S.detect.plateFetched = true;
      applyDetections(prevFaces);
    } catch (e) { console.warn('plate detect failed', e); }
    await tick();
    if (!alive()) return;
  }

  if (!wantFace) {
    S.detect.state = 'done';
    S.detect.progress = 1;
    updateUI();
    return;
  }

  try {
    await ensureEngine();
  } catch (e) {
    console.error(e);
    if (!alive()) return;
    S.detect.state = 'error';
    updateUI();
    toast(
      e instanceof IntegrityError
        ? '検出に使うファイルが壊れているか、差し替えられています。ページを再読み込みしてください。'
        : '顔検出エンジンを読み込めませんでした。通信状況を確認し、「再検出」をお試しください。',
      7000
    );
    return;
  }
  if (!alive()) return;

  S.raw = S.raw.filter((b) => b.kind === 'plate');
  const levels = detectionLevels(img.W, img.H, S.params.detail);
  const total = levels.reduce((a, l) => a + (l.tiles ? l.tiles.length : 1), 0);
  let done = 0;
  S.detect.state = 'running';

  try {
    for (const lv of levels) {
      const jobs = lv.kind === 'whole'
        ? [{ x: 0, y: 0, w: img.W, h: img.H, k: Math.min(1, 1024 / Math.max(img.W, img.H)) }]
        : lv.tiles.map((t) => ({ ...t, k: 1 }));
      for (const t of jobs) {
        if (!alive()) return;
        work.width = Math.max(1, Math.round(t.w * t.k));
        work.height = Math.max(1, Math.round(t.h * t.k));
        wctx.imageSmoothingQuality = 'high';
        wctx.drawImage(img.source, t.x, t.y, t.w, t.h, 0, 0, work.width, work.height);
        const found = await detectCanvas(work);
        if (!alive()) return;
        for (const d of found) {
          const b = { x: t.x + d.x / t.k, y: t.y + d.y / t.k, w: d.w / t.k, h: d.h / t.k, score: d.score, kind: 'face' };
          if (b.w < 10 || b.h < 10 || b.w / b.h > 2.2 || b.h / b.w > 2.2) continue;
          if (lv.kind === 'tiles' && G.touchesInnerEdge(b, t, img.W, img.H)) continue;
          S.raw.push(b);
        }
        done++;
        S.detect.progress = done / total;
        updateUI();
        await tick();
      }
      applyDetections(prevFaces);
    }
  } catch (e) {
    console.error(e);
    if (!alive()) return;
    S.detect.state = 'error';
    updateUI();
    toast('顔の検出中にエラーが発生しました。もう一度お試しください。', 6000);
    return;
  }
  if (!alive()) return;
  S.detect.faceFetched = true;
  S.detect.state = 'done';
  updateUI();
  if (S.params.detail === 'standard' && Math.max(img.W, img.H) >= 2400 && !S.seenDetailTip) {
    S.seenDetailTip = true;
    toast('遠くの小さな対象は「自動検出」→「高精度」にすると見つかりやすくなります。', 5000);
  }
}

function applyDetections(prevFaces = S.faces) {
  const { faces: rawFaces, plates: rawPlates } = G.filterRawDetections(S.raw, {
    faceSensitivity: S.params.faceSens,
    plateSensitivity: S.params.plateSens
  });
  const faces = G.mergeBoxes(rawFaces).map((b) => ({
    x: b.x, y: b.y, w: b.w, h: b.h, score: b.score, kind: 'face', override: null, auto: 'mosaic'
  }));
  const plates = G.mergeBoxes(rawPlates, { iouThr: 0.3, containThr: 0.6 })
    .filter((p) => !faces.some((f) => G.iou(p, f) > 0.15 || G.containment(p, f) > 0.25))
    .map((b) => ({
      x: b.x, y: b.y, w: b.w, h: b.h, score: b.score, kind: 'plate', override: null, auto: 'mosaic'
    }));
  const nextFaces = [...faces, ...plates];

  if (prevFaces.length) {
    const cacheMap = new Map();
    for (const pf of prevFaces) {
      if (pf._ck) cacheMap.set(`${pf.kind}|${pf.x}|${pf.y}|${pf.w}|${pf.h}`, pf);
    }
    for (const nf of nextFaces) {
      const hit = cacheMap.get(`${nf.kind}|${nf.x}|${nf.y}|${nf.w}|${nf.h}`);
      if (hit) { nf._ck = hit._ck; nf._effect = hit._effect; }
    }
  }

  if (S.overrideHistory.length) G.carryOverrides(S.overrideHistory, nextFaces);
  if (prevFaces.length) G.carryOverrides(prevFaces, nextFaces);
  S.faces = nextFaces;
  reclassify();
}

function reclassify() {
  for (const f of S.faces) {
    if (f.override === 'keep' || f.override === 'mosaic') f.auto = f.override;
    else f.auto = G.coverage(f, S.regions) >= KEEP_THRESHOLD ? 'keep' : 'mosaic';
  }
  updateUI();
  requestRender();
}

/* ---------- 描画 ---------- */
function requestRender() {
  if (S.dirty) return;
  S.dirty = true;
  requestAnimationFrame(() => { S.dirty = false; render(); });
}

const cssVar = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

function hexA(hex, a) {
  const h = hex.replace('#', '');
  const v = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  return `rgba(${parseInt(v.slice(0, 2), 16)},${parseInt(v.slice(2, 4), 16)},${parseInt(v.slice(4, 6), 16)},${a})`;
}

function render() {
  ctx.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
  ctx.clearRect(0, 0, S.cssW, S.cssH);
  if (!S.img) return;
  const { source, preview, W, H } = S.img;
  const { s, tx, ty } = S.view;

  // 写真の繊細なドロップシャドウ（マット上で写真が際立つ）
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.42)';
  ctx.shadowBlur = 22;
  ctx.shadowOffsetY = 6;
  ctx.fillStyle = '#1f2329';
  ctx.fillRect(tx, ty, W * s, H * s);
  ctx.restore();

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  const usePreview = W * s * S.dpr <= preview.width * 1.25;
  ctx.drawImage(usePreview ? preview : source, tx, ty, W * s, H * s);

  if (S.showOriginal) return;

  // 保護エフェクトの描画（プレビューと書き出しで完全一致）
  for (const f of mosaicTargets()) {
    const redaction = M.getRedaction(f, S.img, S.params);
    if (redaction) M.drawRedaction(ctx, redaction, s, tx, ty);
  }

  // 枠オーバーレイ（枠表示 OFF 時はクリーンな完成イメージを表示）
  if (!S.showOverlay && !S.drawing && !S.selectedManual) return;

  const keep = cssVar('--keep') || '#15803d';
  const mos = cssVar('--mosaic') || '#e11d48';
  const accent = cssVar('--accent') || '#2256a4';
  ctx.lineJoin = 'round';

  if (S.showOverlay) {
    for (const f of S.faces) {
      const k = f.auto === 'keep';
      const fx = f.x * s + tx, fy = f.y * s + ty, fw = f.w * s, fh = f.h * s;
      // 外側微細白縁取りで暗い写真でもくっきり視認
      ctx.lineWidth = k ? 4 : 3.5;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.setLineDash(k ? [] : [6, 4]);
      ctx.strokeRect(fx, fy, fw, fh);

      ctx.lineWidth = k ? 2.2 : 2;
      ctx.strokeStyle = k ? keep : mos;
      ctx.strokeRect(fx, fy, fw, fh);
      ctx.setLineDash([]);

      if (k && fw >= 24 && fh >= 24) {
        ctx.fillStyle = keep;
        ctx.beginPath();
        ctx.arc(fx + 10, fy + 10, 8, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(fx + 6.5, fy + 10);
        ctx.lineTo(fx + 9.2, fy + 12.8);
        ctx.lineTo(fx + 13.8, fy + 7.5);
        ctx.stroke();
      }
    }

    // 手動枠
    for (const m of S.manual) {
      const selected = m === S.selectedManual;
      const mx = m.x * s + tx, my = m.y * s + ty, mw = m.w * s, mh = m.h * s;
      ctx.lineWidth = selected ? 4.5 : 3.5;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.strokeRect(mx, my, mw, mh);

      ctx.lineWidth = selected ? 2.5 : 2;
      ctx.strokeStyle = selected ? accent : mos;
      ctx.strokeRect(mx, my, mw, mh);
    }
  }

  // 選択中の手動枠のハンドル＆削除バッジ（枠表示 OFF でも選択中は操作可能）
  if (S.selectedManual && S.manual.includes(S.selectedManual)) {
    const m = S.selectedManual;
    const x0 = m.x * s + tx, y0 = m.y * s + ty;
    const x1 = (m.x + m.w) * s + tx, y1 = (m.y + m.h) * s + ty;

    if (!S.showOverlay) {
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = accent;
      ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    }

    // 4隅のリサイズハンドル
    for (const [cx, cy] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) {
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(cx, cy, 6.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // 右上外側の削除ボタン (×)
    const delX = x1 + 18, delY = y0 - 18;
    ctx.fillStyle = mos;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(delX, delY, 11, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(delX - 4, delY - 4);
    ctx.lineTo(delX + 4, delY + 4);
    ctx.moveTo(delX + 4, delY - 4);
    ctx.lineTo(delX - 4, delY + 4);
    ctx.stroke();
  }

  // 新規手動枠のドラッグ中プレビュー
  const d = S.drawing;
  if (d && d.type === 'manual' && d.pts.length > 1) {
    const a = d.pts[0], b = d.pts[d.pts.length - 1];
    const x = Math.min(a.x, b.x) * s + tx;
    const y = Math.min(a.y, b.y) * s + ty;
    const w = Math.abs(a.x - b.x) * s;
    const h = Math.abs(a.y - b.y) * s;
    ctx.fillStyle = hexA(mos, 0.2);
    ctx.fillRect(x, y, w, h);
    ctx.lineWidth = 2;
    ctx.strokeStyle = mos;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(x, y, w, h);
    ctx.setLineDash([]);
  }
}

/* ---------- ビュー（拡大・移動） ---------- */
function syncZoomLabel() {
  if (!S.img || !S.fitScale) { el.zFit.textContent = '100%'; return; }
  const pct = Math.round((S.view.s / S.fitScale) * 100);
  el.zFit.textContent = S.fitted ? '全体' : `${pct}%`;
}

function resizeCanvas() {
  const r = el.stage.getBoundingClientRect();
  S.cssW = Math.max(1, Math.round(r.width));
  S.cssH = Math.max(1, Math.round(r.height));
  S.dpr = Math.min(window.devicePixelRatio || 1, 3);
  el.cv.width = Math.round(S.cssW * S.dpr);
  el.cv.height = Math.round(S.cssH * S.dpr);
  if (S.img) {
    updateZoomLimits();
    if (S.fitted) S.view = G.fitView(S.img.W, S.img.H, S.cssW, S.cssH, 16);
    else S.view = G.clampView(S.view, S.img.W, S.img.H, S.cssW, S.cssH);
    syncZoomLabel();
  }
  requestRender();
}

function updateZoomLimits() {
  const f = G.fitView(S.img.W, S.img.H, S.cssW, S.cssH, 16).s;
  S.fitScale = f;
  S.minS = f * 0.5;
  S.maxS = Math.max(8 / S.dpr, f * 6);
}

function fitToScreen() {
  S.fitted = true;
  if (S.img) {
    updateZoomLimits();
    S.view = G.fitView(S.img.W, S.img.H, S.cssW, S.cssH, 16);
    syncZoomLabel();
  }
  requestRender();
}

function zoomBy(factor, cx = S.cssW / 2, cy = S.cssH / 2) {
  if (!S.img) return;
  S.fitted = false;
  S.view = G.clampView(G.zoomAt(S.view, factor, cx, cy, S.minS, S.maxS), S.img.W, S.img.H, S.cssW, S.cssH);
  syncZoomLabel();
  requestRender();
}

/* ---------- 入力（マウス・タッチ・ペン共通） ---------- */
const local = (e) => { const r = el.cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
const imgPt = (p) => G.toImage(S.view, p.x, p.y);
const panMode = () => S.showOriginal || S.spaceDown;

function updateCursor(hoverHandle = null) {
  const isManual = !S.showOriginal && S.tool === 'manual' && !S.spaceDown;
  const isPanning = S.gesture && (S.gesture.type === 'pan' || (S.gesture.type === 'toggle' && S.gesture.moved));
  el.stage.classList.toggle('mode-manual', isManual);
  el.stage.classList.toggle('mode-pan', panMode());
  el.stage.classList.toggle('is-panning', !!isPanning);

  if (isPanning) { el.cv.style.cursor = 'grabbing'; return; }
  if (panMode()) { el.cv.style.cursor = 'grab'; return; }
  if (hoverHandle === 'nw' || hoverHandle === 'se') { el.cv.style.cursor = 'nwse-resize'; return; }
  if (hoverHandle === 'ne' || hoverHandle === 'sw') { el.cv.style.cursor = 'nesw-resize'; return; }
  if (hoverHandle === 'move') { el.cv.style.cursor = 'move'; return; }
  if (hoverHandle === 'delete') { el.cv.style.cursor = 'pointer'; return; }
  el.cv.style.cursor = isManual ? 'crosshair' : 'pointer';
}

function selectManualBox(box) {
  S.selectedManual = box || null;
  updateUI();
  requestRender();
}

function deleteManualBox(box) {
  const idx = S.manual.indexOf(box);
  if (idx < 0) return;
  S.manual.splice(idx, 1);
  if (S.selectedManual === box) S.selectedManual = null;
  pushHistory(
    () => { S.manual.splice(Math.min(idx, S.manual.length), 0, box); refresh(); },
    () => {
      const ci = S.manual.indexOf(box);
      if (ci >= 0) S.manual.splice(ci, 1);
      if (S.selectedManual === box) S.selectedManual = null;
      refresh();
    }
  );
  toast('手動枠を削除しました（元に戻すで復元できます）。');
  refresh();
}

el.cv.addEventListener('pointerdown', (e) => {
  if (!S.img) return;
  if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 1) return;
  e.preventDefault();
  el.cv.setPointerCapture(e.pointerId);
  const p = local(e);
  S.pointers.set(e.pointerId, p);
  if (S.pointers.size >= 2) { startPinch(); return; }
  if (e.button === 1 || panMode()) {
    S.gesture = { type: 'pan', last: p };
    updateCursor();
    return;
  }

  // 選択中の手動枠があれば、削除ボタン・四隅リサイズ・内部移動を最優先で処理
  if (S.selectedManual && S.manual.includes(S.selectedManual)) {
    const handle = G.hitManualHandle(S.selectedManual, p, S.view, e.pointerType === 'touch' ? 24 : 16);
    if (handle === 'delete') {
      deleteManualBox(S.selectedManual);
      S.pointers.delete(e.pointerId);
      return;
    }
    if (handle === 'move' || handle === 'nw' || handle === 'ne' || handle === 'sw' || handle === 'se') {
      const b = S.selectedManual;
      S.gesture = {
        type: 'edit-manual',
        mode: handle,
        box: b,
        startPt: imgPt(p),
        orig: { x: b.x, y: b.y, w: b.w, h: b.h },
        changed: false
      };
      updateCursor(handle);
      return;
    }
  }

  if (S.tool === 'toggle') {
    S.gesture = { type: 'toggle', start: p, last: p, moved: false };
    updateCursor();
    return;
  }

  S.selectedManual = null;
  S.drawing = { type: 'manual', pts: [imgPt(p)], start: p };
  S.gesture = { type: 'draw' };
  updateUI();
});

el.cv.addEventListener('pointermove', (e) => {
  const p = local(e);
  // ホバー時のカーソル更新（マウス操作の精度向上）
  if (!S.pointers.has(e.pointerId)) {
    if (S.img && S.selectedManual && !S.showOriginal && e.pointerType === 'mouse') {
      updateCursor(G.hitManualHandle(S.selectedManual, p, S.view, 14));
    }
    return;
  }
  e.preventDefault();
  S.pointers.set(e.pointerId, p);
  const g = S.gesture;
  if (!g) return;

  if (g.type === 'pinch') { updatePinch(); return; }

  if (g.type === 'edit-manual') {
    const curImg = imgPt(p);
    let next = null;
    if (g.mode === 'move') {
      next = G.moveRect(g.orig, curImg.x - g.startPt.x, curImg.y - g.startPt.y, S.img.W, S.img.H);
    } else {
      next = G.resizeRect(g.orig, g.mode, curImg, S.img.W, S.img.H, 12);
    }
    if (next && (next.x !== g.box.x || next.y !== g.box.y || next.w !== g.box.w || next.h !== g.box.h)) {
      g.box.x = next.x;
      g.box.y = next.y;
      g.box.w = next.w;
      g.box.h = next.h;
      g.box._ck = null;
      g.changed = true;
      requestRender();
    }
    return;
  }

  if (g.type === 'toggle') {
    if (!g.moved && Math.hypot(p.x - g.start.x, p.y - g.start.y) >= 10) {
      g.moved = true;
      updateCursor();
    }
    if (g.moved) {
      S.fitted = false;
      S.view = G.clampView(
        { ...S.view, tx: S.view.tx + p.x - g.last.x, ty: S.view.ty + p.y - g.last.y },
        S.img.W, S.img.H, S.cssW, S.cssH
      );
      g.last = p;
      syncZoomLabel();
      requestRender();
    }
    return;
  }

  if (g.type === 'pan') {
    S.fitted = false;
    S.view = G.clampView(
      { ...S.view, tx: S.view.tx + p.x - g.last.x, ty: S.view.ty + p.y - g.last.y },
      S.img.W, S.img.H, S.cssW, S.cssH
    );
    g.last = p;
    syncZoomLabel();
    requestRender();
    return;
  }

  if (g.type === 'draw' && S.drawing) {
    S.drawing.pts[1] = imgPt(p);
    requestRender();
  }
});

function endPointer(e, cancelled) {
  if (!S.pointers.has(e.pointerId)) return;
  const p = local(e);
  S.pointers.delete(e.pointerId);
  const g = S.gesture;

  if (g && g.type === 'pinch') {
    if (S.pointers.size < 2) {
      S.gesture = null;
      if (S.pointers.size === 1) {
        const [only] = S.pointers.values();
        S.gesture = { type: 'pan', last: only };
      }
    }
    return;
  }
  if (!g) return;
  S.gesture = null;

  if (g.type === 'edit-manual') {
    if (cancelled) {
      Object.assign(g.box, g.orig, { _ck: null });
      requestRender();
    } else if (g.changed) {
      const box = g.box;
      const before = { ...g.orig };
      const after = { x: box.x, y: box.y, w: box.w, h: box.h };
      pushHistory(
        () => { Object.assign(box, before, { _ck: null }); refresh(); },
        () => { Object.assign(box, after, { _ck: null }); refresh(); }
      );
      updateUI();
    }
    updateCursor();
    return;
  }

  if (g.type === 'pan') { updateCursor(); return; }
  if (cancelled) { S.drawing = null; updateCursor(); requestRender(); return; }
  if (g.type === 'toggle') {
    updateCursor();
    if (!g.moved) handleTapAt(g.start || p);
    return;
  }
  if (g.type === 'draw') finishDrawing(p);
}

el.cv.addEventListener('pointerup', (e) => endPointer(e, false));
el.cv.addEventListener('pointercancel', (e) => endPointer(e, true));
el.cv.addEventListener('lostpointercapture', (e) => { if (S.pointers.has(e.pointerId)) endPointer(e, true); });
el.cv.addEventListener('contextmenu', (e) => e.preventDefault());

function startPinch() {
  S.drawing = null;
  const [a, b] = [...S.pointers.values()];
  S.gesture = {
    type: 'pinch',
    d0: Math.max(10, Math.hypot(a.x - b.x, a.y - b.y)),
    c0: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    v0: { ...S.view }
  };
  requestRender();
}

function updatePinch() {
  const [a, b] = [...S.pointers.values()];
  if (!a || !b) return;
  const g = S.gesture;
  const d = Math.max(10, Math.hypot(a.x - b.x, a.y - b.y));
  const c = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const s = G.clamp(g.v0.s * d / g.d0, S.minS, S.maxS), k = s / g.v0.s;
  S.fitted = false;
  S.view = G.clampView(
    { s, tx: c.x - (g.c0.x - g.v0.tx) * k, ty: c.y - (g.c0.y - g.v0.ty) * k },
    S.img.W, S.img.H, S.cssW, S.cssH
  );
  syncZoomLabel();
  requestRender();
}

el.cv.addEventListener('wheel', (e) => {
  if (!S.img) return;
  e.preventDefault();
  const p = local(e);
  const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
  zoomBy(Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0015)), p.x, p.y);
}, { passive: false });

/* ---------- 顔・ナンバー・手動枠のタップ操作 ---------- */
function recordOverride(box, ov) {
  const idx = G.findMatchingBoxIndex(S.overrideHistory, box);
  if (ov == null) {
    if (idx >= 0) S.overrideHistory.splice(idx, 1);
    return;
  }
  const entry = { x: box.x, y: box.y, w: box.w, h: box.h, kind: box.kind || 'face', override: ov };
  if (idx >= 0) S.overrideHistory[idx] = entry;
  else {
    S.overrideHistory.push(entry);
    if (S.overrideHistory.length > 500) S.overrideHistory.shift();
  }
}

function setBoxOverride(boxSnap, ov) {
  recordOverride(boxSnap, ov);
  const fi = G.findMatchingBoxIndex(S.faces, boxSnap);
  if (fi >= 0) S.faces[fi].override = ov;
  reclassify();
}

function handleTapAt(pt) {
  const mi = G.hitRect(S.manual, pt, S.view);
  const fi = G.hitRect(S.faces, pt, S.view);

  if (mi >= 0 && (fi < 0 || S.manual[mi].w * S.manual[mi].h <= S.faces[fi].w * S.faces[fi].h)) {
    const target = S.manual[mi];
    if (S.selectedManual === target) {
      selectManualBox(null);
    } else {
      selectManualBox(target);
    }
    return;
  }

  if (S.selectedManual) {
    selectManualBox(null);
    if (fi < 0) return;
  }

  if (fi >= 0) {
    const f = S.faces[fi];
    const prev = f.override;
    const next = isMosaic(f) ? 'keep' : 'mosaic';
    const snap = { x: f.x, y: f.y, w: f.w, h: f.h, kind: f.kind || 'face' };
    setBoxOverride(snap, next);
    pushHistory(
      () => setBoxOverride(snap, prev),
      () => setBoxOverride(snap, next)
    );
    toast(next === 'keep' ? '保護を解除しました（再タップで戻せます）' : '保護を適用しました', 2000);
    return;
  }

  if (!S.faces.length && !S.manual.length) {
    toast('検出された対象がありません。「手動追加」で隠したい箇所を囲めます。');
  }
}

function finishDrawing(endP) {
  const d = S.drawing;
  S.drawing = null;
  if (!d) { requestRender(); return; }
  if (d.type === 'manual') { finishManual(d, endP); return; }
  requestRender();
}

function finishManual(d, endP) {
  const a = d.pts[0], b = d.pts[1] || imgPt(endP);
  const bb = G.bboxOf([a, b]);
  const tap = !Number.isFinite(bb.w + bb.h) || bb.w * S.view.s < 14 || bb.h * S.view.s < 14;
  if (tap) {
    const pt = d.start || endP;
    const mi = G.hitRect(S.manual, pt, S.view);
    if (mi >= 0) {
      selectManualBox(S.manual[mi]);
      return;
    }
    const fi = G.hitRect(S.faces, pt, S.view);
    if (fi >= 0) {
      handleTapAt(pt);
      return;
    }
    toast('隠したい箇所をドラッグで囲んでください。');
    requestRender();
    return;
  }
  if (S.manual.length >= G.MAX_MANUAL) {
    toast(`手動で追加できるのは ${G.MAX_MANUAL} 件までです。`);
    requestRender();
    return;
  }
  const r = G.normalizeRect(a, b, S.img.W, S.img.H, 8);
  if (!r) {
    toast('範囲が小さすぎるか、写真の外です。写真の上で囲んでください。');
    requestRender();
    return;
  }
  const box = { x: r.x, y: r.y, w: r.w, h: r.h, score: 1, manual: true, auto: 'mosaic' };
  S.manual.push(box);
  S.selectedManual = box;
  pushHistory(
    () => {
      S.manual = S.manual.filter((m) => m !== box);
      if (S.selectedManual === box) S.selectedManual = null;
      refresh();
    },
    () => {
      if (!S.manual.includes(box)) S.manual.push(box);
      refresh();
    }
  );
  refresh();
}

function clearManual() {
  if (!S.manual.length) return;
  if (!confirm(`手動で追加した枠 ${S.manual.length} 件を全て消去しますか？（元に戻すで復元できます）`)) return;
  const saved = S.manual.slice();
  S.manual = [];
  S.selectedManual = null;
  pushHistory(
    () => { S.manual = saved.slice(); refresh(); },
    () => { S.manual = []; S.selectedManual = null; refresh(); }
  );
  refresh();
}

function batchOverrideAll(mode) {
  if (!S.faces.length) return;
  const targetKeep = mode === 'keep';
  if (targetKeep && !S.faces.some(isMosaic)) return;
  if (!targetKeep && !S.faces.some((f) => !isMosaic(f)) && !S.overrideHistory.some((o) => o.override === 'keep')) return;

  const prevHistory = S.overrideHistory.map((o) => ({ ...o }));
  const prevFaceOverrides = S.faces.map((f) => ({ x: f.x, y: f.y, w: f.w, h: f.h, kind: f.kind || 'face', ov: f.override }));
  const prevRegions = S.regions.slice();

  const applyBatch = () => {
    S.regions = [];
    if (targetKeep) {
      for (const f of S.faces) {
        f.override = 'keep';
        recordOverride(f, 'keep');
      }
    } else {
      S.overrideHistory = [];
      for (const f of S.faces) f.override = null;
    }
    reclassify();
  };

  const restoreBatch = () => {
    S.overrideHistory = prevHistory.map((o) => ({ ...o }));
    for (const f of S.faces) f.override = null;
    G.carryOverrides(S.overrideHistory, S.faces);
    for (const item of prevFaceOverrides) {
      const idx = G.findMatchingBoxIndex(S.faces, item);
      if (idx >= 0) S.faces[idx].override = item.ov;
    }
    S.regions = prevRegions.slice();
    reclassify();
  };

  applyBatch();
  pushHistory(restoreBatch, applyBatch);
  toast(targetKeep ? '検出された枠の保護をすべて解除しました' : '検出された枠をすべて保護状態に戻しました');
}

const refresh = () => { updateUI(); requestRender(); };

/* ---------- ツールバー・UI同期 ---------- */
function syncToolbar(original) {
  S.showOriginal = original;
  S.drawing = null;
  $$('[data-tool]').forEach((x) => x.setAttribute('aria-pressed', String(!original && x.dataset.tool === S.tool)));
  el.btnOriginal.setAttribute('aria-pressed', String(original));
  el.btnOriginalMobile.setAttribute('aria-pressed', String(original));
  el.hintPc.textContent = original ? HINT_ORIGINAL : TOOL_HINTS[S.tool];
  el.hintSp.textContent = original ? HINT_ORIGINAL_SP : TOOL_HINTS_SP[S.tool];
  updateCursor();
  updateUI();
  requestRender();
}

const setTool = (t) => {
  S.tool = t;
  if (isMobileSheetLayout() && S.settingsOpen) setSettingsOpen(false);
  syncToolbar(false);
};
const toggleOriginal = () => { if (S.img) syncToolbar(!S.showOriginal); };
const toggleOverlay = () => {
  if (!S.img) return;
  S.showOverlay = !S.showOverlay;
  el.btnOverlay.setAttribute('aria-pressed', String(S.showOverlay));
  el.btnOverlayMobile.setAttribute('aria-pressed', String(S.showOverlay));
  updateUI();
  requestRender();
};

function syncStyleControls() {
  const eff = S.params.effect;
  $$('[data-effect]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.effect === eff)));
  $$('[data-shape]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.shape === S.params.shape)));
  $$('[data-fill]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.fill === S.params.fillTone)));
  el.fieldCells.hidden = eff !== 'mosaic';
  el.fieldBlur.hidden = eff !== 'blur';
  el.fieldFill.hidden = eff !== 'fill';
  el.oCells.textContent = `${S.params.cells}分割`;
  el.oBlur.textContent = `レベル ${S.params.blur}`;
  el.oMargin.textContent = `×${S.params.margin.toFixed(1)}`;
}

function setChip(text, warn = false, progress = null) {
  el.chipText.textContent = text;
  el.chip.hidden = !text;
  el.chip.classList.toggle('warn', warn);
  if (progress !== null) {
    el.chipProgress.hidden = false;
    el.chipProgress.value = Math.round(progress * 100);
  } else {
    el.chipProgress.hidden = true;
  }
}

function updateUI() {
  const has = !!S.img;
  const n = S.faces.length;
  const m = mosaicFaces().length;
  const kept = n - m;
  const nPlates = S.faces.filter((f) => f.kind === 'plate').length;
  const nFaces = n - nPlates;
  const faceOff = S.params.faceSens === 0;
  const plateOff = S.params.plateSens === 0;
  const st = S.detect.state;

  el.undo.disabled = !S.history.length;
  el.redo.disabled = !S.redoStack.length;
  el.save.disabled = !has || st === 'loading';
  el.btnOriginal.disabled = !has;
  el.btnOriginalMobile.disabled = !has;
  el.btnOverlay.disabled = !has;
  el.btnOverlayMobile.disabled = !has;
  el.redetect.disabled = !has || st === 'loading' || st === 'running' || (faceOff && plateOff);
  el.reset.disabled = !has || (kept === 0 && !S.regions.length && !S.overrideHistory.some((o) => o.override === 'keep'));
  el.keepAll.disabled = !has || m === 0;
  el.clearManual.disabled = !has || !S.manual.length;

  el.statFace.textContent = faceOff ? 'OFF' : String(nFaces);
  el.statPlate.textContent = plateOff ? 'OFF' : String(nPlates);
  el.oManual.textContent = String(S.manual.length);
  const totalProtected = m + S.manual.length;
  el.oTotal.textContent = has ? `保護中 ${totalProtected}件` : '未読込';

  el.legend.hidden = !has || !S.showOverlay || S.showOriginal;
  el.selectionBar.hidden = !has || !S.selectedManual || S.showOriginal;

  if (!has) { setChip(''); return; }
  if (S.showOriginal) { setChip('元画像を表示中（保存時は保護が適用されます）', true); return; }
  if (st === 'running') {
    setChip(`自動検出中… ${Math.round(S.detect.progress * 100)}%（検出 ${n}件）`, false, S.detect.progress);
  } else if (st === 'loading') {
    setChip('顔検出モデルを準備中…（初回のみ数秒）' + (nPlates ? ` · ナンバー ${nPlates}件` : ''), false);
  } else if (st === 'error') {
    setChip('顔検出に失敗しました（自動検出タブから再検出できます）', true);
  } else if (faceOff && plateOff && !S.manual.length) {
    setChip('自動検出が両方 OFF です（感度調整または手動追加できます）', true);
  } else if (n || S.manual.length) {
    const parts = [];
    if (!faceOff && (nFaces > 0 || nPlates === 0)) parts.push(`顔 ${nFaces}`);
    if (!plateOff && nPlates > 0) parts.push(`ナンバー ${nPlates}`);
    if (S.manual.length) parts.push(`手動 ${S.manual.length}`);
    setChip(`${parts.join(' · ')} ｜ 保護 ${totalProtected}件` + (kept ? ` / 残す ${kept}件` : ''));
  } else {
    setChip('対象は見つかりませんでした（感度調整または「手動追加」で囲めます）');
  }
}

/* ---------- 書き出し・確認・共有（安全側 fail-closed） ---------- */
async function exportBlob(formatKey = S.exportFormat) {
  const fmt = EXPORT_FORMATS[formatKey] || EXPORT_FORMATS['jpeg-high'];
  const { W, H, source } = S.img;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const x = c.getContext('2d');
  if (!x) throw new Error('canvas');
  x.fillStyle = '#ffffff';
  x.fillRect(0, 0, W, H);
  x.drawImage(source, 0, 0);
  let applied = 0;
  for (const f of mosaicTargets()) {
    const redaction = M.getRedaction(f, S.img, S.params);
    if (redaction) {
      M.drawRedaction(x, redaction, 1, 0, 0);
      applied++;
      continue;
    }
    const r = G.expandFace(f, S.params.margin, W, H);
    if (r.w >= 2 && r.h >= 2) throw new Error('mosaic not applied');
  }
  const blob = await new Promise((r) => c.toBlob(r, fmt.mime, fmt.quality));
  c.width = c.height = 0;
  if (!blob) throw new Error('toBlob');
  return { blob, applied, fmt };
}

async function makeOriginalPreviewUrl() {
  const blob = await new Promise((r) => S.img.preview.toBlob(r, 'image/jpeg', 0.9));
  return blob ? URL.createObjectURL(blob) : null;
}

async function onSave() {
  if (!S.img || S.exporting) return;
  const st = S.detect.state;
  if (
    st !== 'done' &&
    !confirm(
      st === 'running'
        ? '自動検出がまだ途中です。このまま保存すると、未検出の対象に保護がかかりません。続けますか？'
        : '自動検出が完了していません。このまま保存すると、未検出の対象に保護がかかりません。続けますか？'
    )
  ) return;

  if (S.showOriginal) syncToolbar(false);
  S.exporting = true;
  setBusy(true, '画像を書き出し中…');
  await tick();
  try {
    const { blob, applied, fmt } = await exportBlob(S.exportFormat);
    const origUrl = await makeOriginalPreviewUrl();
    showResult(blob, applied, fmt, origUrl);
  } catch (e) {
    console.error(e);
    toast('書き出しに失敗しました（安全のため未保護画像は保存しません）。他のタブを閉じて再試行してください。', 7000);
  } finally {
    S.exporting = false;
    setBusy(false);
  }
}

async function switchExportFormat(formatKey) {
  if (!S.img || S.exporting || !EXPORT_FORMATS[formatKey]) return;
  S.exportFormat = formatKey;
  $$('[data-format]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.format === formatKey)));
  if (el.modal.hidden) return;
  S.exporting = true;
  el.mMeta.textContent = '再エンコード中…';
  await tick();
  try {
    const { blob, applied, fmt } = await exportBlob(formatKey);
    if (S.resultUrl) URL.revokeObjectURL(S.resultUrl);
    S.resultBlob = blob;
    S.resultUrl = URL.createObjectURL(blob);
    S.resultApplied = applied;
    if (!S.modalShowingOrig) el.mImg.src = S.resultUrl;
    el.mOpen.href = S.resultUrl;
    updateModalMeta(blob, fmt);
  } catch (e) {
    console.error(e);
    toast('形式の変換に失敗しました。');
  } finally {
    S.exporting = false;
  }
}

function resultFilename() {
  const fmt = EXPORT_FORMATS[S.exportFormat] || EXPORT_FORMATS['jpeg-high'];
  return `${S.img.name}_mosaic.${fmt.ext}`;
}

function resultFile() {
  const fmt = EXPORT_FORMATS[S.exportFormat] || EXPORT_FORMATS['jpeg-high'];
  return new File([S.resultBlob], resultFilename(), { type: fmt.mime });
}

function updateModalMeta(blob, fmt) {
  el.mMeta.textContent = `${S.img.W} × ${S.img.H} px · ${fmt.label} · ${formatBytes(blob.size)} · EXIF除去済み`;
  const canShare = !!(navigator.canShare && navigator.canShare({ files: [resultFile()] }));
  el.mShare.hidden = !canShare;
  el.mDownload.classList.toggle('btn-primary', !canShare);
  el.mDownload.classList.toggle('btn-secondary', canShare);
  const canCopy = !!(navigator.clipboard && typeof navigator.clipboard.write === 'function' && typeof window.ClipboardItem === 'function');
  el.mCopy.hidden = !canCopy;
}

function showResult(blob, applied, fmt, origUrl) {
  closeResult();
  S.resultBlob = blob;
  S.resultUrl = URL.createObjectURL(blob);
  S.resultApplied = applied;
  S.compareOrigUrl = origUrl;
  S.modalShowingOrig = false;

  el.mImg.src = S.resultUrl;
  el.mOpen.href = S.resultUrl;
  el.mCompare.hidden = !origUrl;
  el.mCompare.setAttribute('aria-pressed', 'false');
  $$('[data-format]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.format === S.exportFormat)));

  const total = S.faces.length + S.manual.length;
  const incomplete = S.detect.state !== 'done';
  let note = `保護を ${applied} 件に適用しました（自動検出 ${mosaicFaces().length} 件＋手動 ${S.manual.length} 件）。`;
  let warn = false;
  if (incomplete) { note = `自動検出が完了していません。${note}`; warn = true; }
  else if (total === 0) { note = '対象が検出されなかったため、保護は適用されていません。写真をよく確認してください。'; warn = true; }
  el.mNote.textContent = note;
  el.mNote.classList.toggle('warn', warn);
  updateModalMeta(blob, fmt);

  el.modal.hidden = false;
  if ('inert' in el.app) el.app.inert = true;
  updateUI();
  (!el.mShare.hidden ? el.mShare : el.mDownload).focus();
}

function closeResult() {
  const wasOpen = !el.modal.hidden;
  el.modal.hidden = true;
  if ('inert' in el.app) el.app.inert = false;
  if (S.resultUrl) URL.revokeObjectURL(S.resultUrl);
  if (S.compareOrigUrl) URL.revokeObjectURL(S.compareOrigUrl);
  S.resultUrl = null;
  S.resultBlob = null;
  S.compareOrigUrl = null;
  S.modalShowingOrig = false;
  el.mImg.removeAttribute('src');
  el.mOpen.removeAttribute('href');
  if (wasOpen) {
    updateUI();
    if (el.save && !el.save.disabled) el.save.focus();
  }
}

el.mCompare.addEventListener('click', () => {
  if (!S.resultUrl || !S.compareOrigUrl) return;
  S.modalShowingOrig = !S.modalShowingOrig;
  el.mCompare.setAttribute('aria-pressed', String(S.modalShowingOrig));
  el.mImg.src = S.modalShowingOrig ? S.compareOrigUrl : S.resultUrl;
});

el.mDownload.addEventListener('click', () => {
  if (!S.resultBlob) return;
  const a = document.createElement('a');
  a.href = S.resultUrl;
  a.download = resultFilename();
  document.body.appendChild(a);
  a.click();
  a.remove();
});

el.mShare.addEventListener('click', async () => {
  if (!S.resultBlob) return;
  try {
    await navigator.share({ files: [resultFile()] });
  } catch (e) {
    if (e && e.name !== 'AbortError') toast('共有できませんでした。ダウンロードをお試しください。');
  }
});

el.mCopy.addEventListener('click', async () => {
  if (!S.img || S.exporting) return;
  try {
    const pngBlob = S.exportFormat === 'png' && S.resultBlob ? S.resultBlob : (await exportBlob('png')).blob;
    await navigator.clipboard.write([new window.ClipboardItem({ 'image/png': pngBlob })]);
    toast('保護済みの画像をクリップボードにコピーしました。');
  } catch {
    toast('クリップボードにコピーできませんでした。ダウンロードをご利用ください。');
  }
});

$$('[data-format]').forEach((b) => b.addEventListener('click', () => switchExportFormat(b.dataset.format)));
el.mClose.addEventListener('click', closeResult);
el.mCloseX.addEventListener('click', closeResult);
el.modal.addEventListener('click', (e) => { if (e.target === el.modal) closeResult(); });
window.addEventListener('pagehide', closeResult);

/* ---------- 認識感度スライダー・スマホボトムシート ---------- */
function syncSensitivityUI() {
  const f = S.params.faceSens, p = S.params.plateSens;
  const fLbl = G.sensitivityLabel(f), pLbl = G.sensitivityLabel(p);
  el.faceSens.value = String(f);
  el.faceSens.setAttribute('aria-valuetext', fLbl);
  el.oFaceSens.textContent = fLbl;
  el.oFaceSens.classList.toggle('is-off', f === 0);
  el.faceDec.disabled = f <= 0;
  el.faceInc.disabled = f >= 100;
  el.faceReset.disabled = f === G.DEFAULT_SENSITIVITY;

  el.plateSens.value = String(p);
  el.plateSens.setAttribute('aria-valuetext', pLbl);
  el.oPlateSens.textContent = pLbl;
  el.oPlateSens.classList.toggle('is-off', p === 0);
  el.plateDec.disabled = p <= 0;
  el.plateInc.disabled = p >= 100;
  el.plateReset.disabled = p === G.DEFAULT_SENSITIVITY;
}

function applySensitivity(kind, rawValue) {
  const next = G.normalizeSensitivity(rawValue, G.DEFAULT_SENSITIVITY);
  const prev = kind === 'face' ? S.params.faceSens : S.params.plateSens;
  if (kind === 'face') S.params.faceSens = next;
  else S.params.plateSens = next;
  syncSensitivityUI();
  if (next === prev && (!S.img || (kind === 'face' ? S.detect.faceFetched : S.detect.plateFetched) || next === 0)) return;
  if (!S.img) return;

  if (kind === 'plate' && next > 0 && !S.detect.plateFetched) {
    if (S.detect.state === 'loading' || S.detect.state === 'running') {
      try {
        const work = document.createElement('canvas');
        const wctx = work.getContext('2d', { willReadFrequently: true });
        S.raw = S.raw.filter((b) => b.kind !== 'plate');
        for (const pl of detectPlatesFromImage(S.img, work, wctx, S.params.detail)) S.raw.push(pl);
        S.detect.plateFetched = true;
        applyDetections();
      } catch (e) { console.warn('plate detect failed', e); }
      return;
    }
    runDetection({ resetRaw: false });
    return;
  }

  if (kind === 'face' && next > 0 && !S.detect.faceFetched) {
    if (S.detect.state !== 'loading' && S.detect.state !== 'running') {
      runDetection({ resetRaw: false });
      return;
    }
  }

  applyDetections();
}

const isMobileSheetLayout = () =>
  window.matchMedia('(max-width: 860px)').matches &&
  !window.matchMedia('(max-height: 520px) and (orientation: landscape)').matches;

function setActiveTab(tab) {
  S.activeTab = tab === 'detect' ? 'detect' : 'style';
  $$('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === S.activeTab)));
  el.paneStyle.classList.toggle('is-active', S.activeTab === 'style');
  el.paneDetect.classList.toggle('is-active', S.activeTab === 'detect');
}

function setSettingsOpen(open, tab) {
  if (tab) setActiveTab(tab);
  const mobile = isMobileSheetLayout();
  const next = mobile && !!open;
  S.settingsOpen = next;
  el.app.classList.toggle('settings-open', next);
  el.btnDockStyle.setAttribute('aria-expanded', String(next && S.activeTab === 'style'));
  el.btnDockDetect.setAttribute('aria-expanded', String(next && S.activeTab === 'detect'));
  if (next && S.showOriginal) syncToolbar(false);
  requestAnimationFrame(resizeCanvas);
}

/* ---------- 画面部品イベント ---------- */
el.faceSens.addEventListener('input', (e) => applySensitivity('face', e.target.value));
el.faceDec.addEventListener('click', () => applySensitivity('face', S.params.faceSens - 5));
el.faceInc.addEventListener('click', () => applySensitivity('face', S.params.faceSens + 5));
el.faceReset.addEventListener('click', () => applySensitivity('face', G.DEFAULT_SENSITIVITY));

el.plateSens.addEventListener('input', (e) => applySensitivity('plate', e.target.value));
el.plateDec.addEventListener('click', () => applySensitivity('plate', S.params.plateSens - 5));
el.plateInc.addEventListener('click', () => applySensitivity('plate', S.params.plateSens + 5));
el.plateReset.addEventListener('click', () => applySensitivity('plate', G.DEFAULT_SENSITIVITY));
syncSensitivityUI();

$$('[data-tool]').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));
el.btnOriginal.addEventListener('click', toggleOriginal);
el.btnOriginalMobile.addEventListener('click', toggleOriginal);
el.btnOverlay.addEventListener('click', toggleOverlay);
el.btnOverlayMobile.addEventListener('click', toggleOverlay);

$$('[data-effect]').forEach((b) => b.addEventListener('click', () => {
  S.params.effect = b.dataset.effect;
  syncStyleControls();
  requestRender();
}));
$$('[data-shape]').forEach((b) => b.addEventListener('click', () => {
  S.params.shape = b.dataset.shape;
  syncStyleControls();
  requestRender();
}));
$$('[data-fill]').forEach((b) => b.addEventListener('click', () => {
  S.params.fillTone = b.dataset.fill;
  syncStyleControls();
  requestRender();
}));

el.rCells.addEventListener('input', (e) => { S.params.cells = +e.target.value; syncStyleControls(); requestRender(); });
el.rBlur.addEventListener('input', (e) => { S.params.blur = +e.target.value; syncStyleControls(); requestRender(); });
el.rMargin.addEventListener('input', (e) => { S.params.margin = +e.target.value; syncStyleControls(); requestRender(); });
syncStyleControls();

$$('[data-detail]').forEach((b) => b.addEventListener('click', () => {
  const next = b.dataset.detail;
  const changed = S.params.detail !== next;
  S.params.detail = next;
  $$('[data-detail]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  if (S.img && changed) {
    toast(next === 'high' ? '高精度で再探索しています…' : '標準設定で再探索しています…');
    runDetection();
  }
}));

$$('[data-tab]').forEach((b) => b.addEventListener('click', () => setActiveTab(b.dataset.tab)));
el.btnDockStyle.addEventListener('click', () => setSettingsOpen(true, 'style'));
el.btnDockDetect.addEventListener('click', () => setSettingsOpen(true, 'detect'));
el.settingsCloseBtn.addEventListener('click', () => setSettingsOpen(false));

el.btnDeleteSelected.addEventListener('click', () => { if (S.selectedManual) deleteManualBox(S.selectedManual); });
el.btnDeselect.addEventListener('click', () => selectManualBox(null));
el.redetect.addEventListener('click', () => { if (S.img) runDetection(); });
el.reset.addEventListener('click', () => batchOverrideAll('mosaic'));
el.keepAll.addEventListener('click', () => batchOverrideAll('keep'));
el.clearManual.addEventListener('click', clearManual);
el.undo.addEventListener('click', undo);
el.redo.addEventListener('click', redo);
el.save.addEventListener('click', onSave);
el.zIn.addEventListener('click', () => zoomBy(1.5));
el.zOut.addEventListener('click', () => zoomBy(1 / 1.5));
el.zFit.addEventListener('click', fitToScreen);

// ファイル選択・ドラッグ＆ドロップ・貼り付け
const triggerOpen = () => el.file.click();
el.btnOpen.addEventListener('click', triggerOpen);
el.btnOpenMobile.addEventListener('click', triggerOpen);
el.fileZone.addEventListener('click', triggerOpen);
el.fileZone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); triggerOpen(); }
});
el.file.addEventListener('change', () => {
  const f = el.file.files[0];
  el.file.value = '';
  if (f) loadFile(f);
});

for (const zone of [el.stage, el.fileZone]) {
  ['dragenter', 'dragover'].forEach((t) => zone.addEventListener(t, (e) => { e.preventDefault(); zone.classList.add('dragover'); }));
  ['dragleave', 'drop'].forEach((t) => zone.addEventListener(t, (e) => { e.preventDefault(); zone.classList.remove('dragover'); }));
  zone.addEventListener('drop', (e) => {
    const f = e.dataTransfer && e.dataTransfer.files[0];
    if (f) loadFile(f);
  });
}
['dragover', 'drop'].forEach((t) => window.addEventListener(t, (e) => e.preventDefault()));
document.addEventListener('paste', (e) => {
  const f = [...(e.clipboardData ? e.clipboardData.files : [])].find((x) => x.type.startsWith('image/'));
  if (f) loadFile(f);
});

// キーボードショートカット
document.addEventListener('keydown', (e) => {
  if (!el.modal.hidden) { if (e.key === 'Escape') closeResult(); return; }
  if (S.settingsOpen && e.key === 'Escape') { setSettingsOpen(false); return; }
  if (S.selectedManual && e.key === 'Escape') { selectManualBox(null); return; }
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;

  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (mod && key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
  else if (mod && (key === 'y' || (key === 'z' && e.shiftKey))) { e.preventDefault(); redo(); }
  else if (mod && key === 's') { e.preventDefault(); onSave(); }
  else if (!mod && (e.key === 'Delete' || e.key === 'Backspace') && S.selectedManual) {
    e.preventDefault();
    deleteManualBox(S.selectedManual);
  } else if (e.key === ' ' && !S.spaceDown && e.target === document.body) {
    S.spaceDown = true;
    updateCursor();
    e.preventDefault();
  } else if (!mod && (e.key === '+' || e.key === '=')) zoomBy(1.4);
  else if (!mod && (e.key === '-' || e.key === '_')) zoomBy(1 / 1.4);
  else if (!mod && e.key === '0') fitToScreen();
  else if (!mod && e.key === '1') setTool('toggle');
  else if (!mod && e.key === '2') setTool('manual');
  else if (!mod && (e.key === '3' || key === 'b')) toggleOriginal();
  else if (!mod && key === 'h') toggleOverlay();
  else if (!mod && key === 'o') triggerOpen();
});
document.addEventListener('keyup', (e) => { if (e.key === ' ') { S.spaceDown = false; updateCursor(); } });
window.addEventListener('blur', () => { S.spaceDown = false; updateCursor(); });
document.addEventListener('gesturestart', (e) => e.preventDefault());

new ResizeObserver(() => {
  if (S.settingsOpen && !isMobileSheetLayout()) setSettingsOpen(false);
  resizeCanvas();
}).observe(el.stage);

window.addEventListener('orientationchange', () => setTimeout(() => {
  if (S.settingsOpen && !isMobileSheetLayout()) setSettingsOpen(false);
  resizeCanvas();
}, 250));

el.ver.textContent = `v${APP_VERSION}`;
syncToolbar(false);

/* ---------- オフライン対応（PWA） ---------- */
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch((e) => console.warn('sw', e));
}

if (DEBUG) {
  window.__fm = {
    S,
    loadFile,
    runDetection,
    applyDetections,
    applySensitivity,
    setSettingsOpen,
    setTool,
    toggleOverlay,
    toggleOriginal,
    isMosaic,
    getCells,
    APP_VERSION
  };
}

document.documentElement.setAttribute('data-ready', '1');
