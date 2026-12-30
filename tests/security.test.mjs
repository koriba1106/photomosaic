import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const bin = (p) => fs.readFileSync(path.join(root, p));

const ownScripts = [
  'src/app.js',
  'src/geometry.js',
  'src/mosaic.js',
  'src/imageinfo.js',
  'src/integrity.js',
  'src/guard.js',
  'sw.js'
];
const ownStyles = [
  'styles/tokens.css',
  'styles/base.css',
  'styles/studio.css'
];

test('構成: ソース・スタイル・同梱モデル・アイコン・テストが役割別ディレクトリに整理されている', () => {
  for (const dir of ['src', 'styles', 'vendor/face-api/models', 'assets/icons', 'tests']) {
    assert.ok(fs.existsSync(path.join(root, dir)), `ディレクトリが存在する: ${dir}`);
  }
  const rootFiles = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name);
  const stray = rootFiles.filter((f) => /\.(?:css|mjs)$/.test(f) || (f.endsWith('.js') && f !== 'sw.js'));
  assert.deepEqual(stray, [], `ルートに不要なソース/スタイルが残っていない: ${stray.join(', ')}`);
});

test('信頼性: index.html / sw.js / manifest が参照するファイルが全て存在する', () => {
  const html = read('index.html');
  const refs = [...html.matchAll(/(?:src|href)="([^"#]+)"/g)].map((m) => m[1]).filter((u) => !/^(https?:|blob:|data:|#)/.test(u));
  const core = [...read('sw.js').match(/const CORE = \[([^\]]+)\]/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]).filter((f) => f !== './');
  const heavy = [...read('sw.js').match(/const HEAVY = \[([^\]]+)\]/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  const manifest = JSON.parse(read('manifest.webmanifest')).icons.map((i) => i.src);
  for (const f of new Set([...refs, ...core, ...heavy, ...manifest])) {
    assert.ok(fs.existsSync(path.join(root, f)), `存在しない: ${f}`);
  }
  for (const f of ['styles/tokens.css', 'styles/base.css', 'styles/studio.css', 'src/app.js', 'src/guard.js']) {
    assert.ok(refs.includes(f), `index.html が ${f} を読み込んでいない`);
  }
});

test('同梱ライブラリ・モデルのハッシュが記録値と一致（改ざん・差し替え検知）', () => {
  const lines = read('CHECKSUMS.sha256').trim().split('\n');
  assert.ok(lines.length >= 3);
  for (const line of lines) {
    const [hash, file] = line.trim().split(/\s+/);
    assert.equal(crypto.createHash('sha256').update(bin(file)).digest('hex'), hash, file);
  }
});

test('実行時の完全性検証に使う固定値（src/integrity.js）が実ファイルと一致している', async () => {
  const mod = await import('../src/integrity.js');
  for (const [file, sri] of Object.entries(mod.SCRIPT_SRI)) {
    assert.equal(sri, 'sha384-' + crypto.createHash('sha384').update(bin(file)).digest('base64'), file);
  }
  for (const [file, hex] of Object.entries(mod.ASSET_SHA256)) {
    assert.equal(crypto.createHash('sha256').update(bin(file)).digest('hex'), hex, file);
  }
  assert.ok(/s\.integrity\s*=/.test(read('src/app.js')), 'スクリプト読み込みで SRI を指定している');
});

test('自作コードに危険な API・永続保存がない', () => {
  const banned = [
    /\.innerHTML\b/, /\.outerHTML\b/, /insertAdjacentHTML/, /\beval\s*\(/,
    /new\s+Function\b/, /document\.write/, /javascript:/i, /setTimeout\s*\(\s*['"`]/,
    /localStorage|sessionStorage|indexedDB|document\.cookie/
  ];
  for (const f of ownScripts) {
    for (const re of banned) assert.ok(!re.test(read(f)), `${f}: ${re}`);
  }
});

test('外部ホストへ通信・参照しない（自作コード・HTML・CSS）', () => {
  for (const f of [...ownScripts, ...ownStyles, 'index.html', 'manifest.webmanifest']) {
    const hits = (read(f).match(/https?:\/\/[^\s"'`)]+/g) || []).filter((u) => !/^https?:\/\/(localhost|www\.w3\.org)/.test(u));
    assert.deepEqual(hits, [], f);
  }
  for (const f of ['src/app.js', 'src/geometry.js', 'src/mosaic.js', 'src/imageinfo.js', 'src/guard.js']) {
    assert.ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource|importScripts/.test(read(f)), `${f} は通信 API を使わない`);
  }
  const calls = read('src/integrity.js').match(/fetch\s*\([^)]*\)/g) || [];
  assert.ok(calls.length >= 2 && calls.every((c) => /^fetch\(file,/.test(c)), 'src/integrity.js の fetch は同梱ファイル名のみ');
});

test('index.html: CSP・referrer 指定があり、インラインのスクリプト/スタイル/イベントがない', () => {
  const h = read('index.html');
  const csp = (h.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/) || [])[1];
  assert.ok(csp, 'CSP meta');
  for (const d of [
    "default-src 'none'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-src 'none'",
    "img-src 'self' blob:"
  ]) assert.ok(csp.includes(d), d);
  assert.ok(!/unsafe-inline|unsafe-eval|\*|https?:/.test(csp.replace(/'wasm-unsafe-eval'/g, '')), 'unsafe-*・ワイルドカード・外部ホストなし');
  assert.ok(h.indexOf('Content-Security-Policy') < h.indexOf('<script'), 'CSP は最初のスクリプトより前');
  assert.ok(/name="referrer"\s+content="no-referrer"/.test(h));
  assert.ok(!/<script(?![^>]*\ssrc=)[^>]*>/i.test(h), 'inline script');
  assert.ok(!/\son[a-z]+\s*=/i.test(h), 'inline handler');
  assert.ok(!/\sstyle\s*=/i.test(h), 'inline style');
  assert.ok(!/<style[\s>]/i.test(h), '<style> ブロック');
  for (const m of h.matchAll(/<a [^>]*target="_blank"[^>]*>/g)) assert.ok(/rel="noopener noreferrer"/.test(m[0]), m[0]);
  assert.equal(csp, (read('_headers').match(/Content-Security-Policy: ([^\n]+?)(?:; frame-ancestors 'none')?\n/) || [])[1], '_headers の CSP と meta の CSP が一致');
});

test('src/guard.js: iframe 内では操作画面を出さず、起動失敗を知らせる', () => {
  const g = read('src/guard.js');
  assert.ok(/window\.top\s*!==\s*window\.self/.test(g) && /frame-blocked/.test(g) && /rel\s*=\s*'noopener noreferrer'/.test(g));
  assert.ok(/data-ready/.test(g) && /boot-error/.test(g));
  assert.ok(/throw new Error\('framed'\)/.test(read('src/app.js')), 'src/app.js も iframe 内では起動しない');
  assert.ok(/data-ready/.test(read('src/app.js')));
});

test('Service Worker: 同一オリジンの正常応答のみ保存、skipWaiting なし、HTML を JS/CSS の代わりに返さない', () => {
  const s = read('sw.js');
  assert.ok(/origin\s*!==\s*location\.origin/.test(s));
  assert.ok(/res\.ok\s*&&\s*res\.status\s*===\s*200\s*&&\s*res\.type\s*===\s*'basic'/.test(s));
  assert.ok(!/self\.skipWaiting\s*\(/.test(s), 'skipWaiting を呼ばない（新旧ファイルの混在防止）');
  assert.ok(/req\.mode\s*===\s*'navigate'/.test(s));
  assert.ok(/req\.cache\s*===\s*'reload'/.test(s), '取り直し要求（自己修復）に対応');
});

test('リリース整合: package.json / src/app.js / sw.js / CHANGELOG のバージョンが一致', () => {
  const v = JSON.parse(read('package.json')).version;
  assert.match(v, /^\d+\.\d+\.\d+$/);
  assert.ok(read('src/app.js').includes(`const APP_VERSION = '${v}'`), 'src/app.js の APP_VERSION');
  assert.ok(read('sw.js').includes(`const VERSION = 'fm-${v}'`), 'sw.js の VERSION（古いキャッシュを確実に捨てるため）');
  assert.ok(read('CHANGELOG.md').includes(`## ${v}`), 'CHANGELOG に当該バージョンの項目');
});

test('手動モザイク・書き出し: 件数上限・入力検証・安全側の書き出し・二重実行防止が実装されている', () => {
  const a = read('src/app.js');
  assert.ok(/G\.MAX_MANUAL/.test(a) && /G\.normalizeRect\(/.test(a) && /G\.hitRect\(/.test(a), '上限・正規化・当たり判定を使用');
  assert.ok(/mosaicTargets\(\)/.test(a.slice(a.indexOf('async function exportBlob'))), '書き出しは手動枠も対象');
  assert.ok(/if \(!S\.img \|\| S\.exporting\) return;/.test(a) && /S\.exporting = false/.test(a), '保存の二重実行防止');
  assert.ok(/el\.layout\.inert = on/.test(a), '処理中は編集操作をロック');
  assert.ok(/mosaic not applied/.test(a), '適用できなければ書き出しを中断（fail-closed）');
});

test('機能方針: 車のナンバー検出ロジックやUIが残っておらず、人の顔検出専用になっている', () => {
  for (const f of ['index.html', 'src/app.js', 'src/geometry.js', 'src/mosaic.js']) {
    const content = read(f);
    assert.ok(!/detectPlates|plateSens|plateFetched|ナンバー/.test(content), `${f} にナンバー検出の記述が残っていない`);
  }
});
