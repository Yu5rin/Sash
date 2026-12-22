// アイコンのペイント機能（SPEC §25）を、ブラウザのダミーのホストで実際に操作して確かめる（手で動かす）。
//   cd ui && npx vite --port 5411        （別の窓で）
//   PLAYWRIGHT=/path/to/node_modules/playwright SHOTS=/path/to/dir node scripts/verify-paint.mjs [http://localhost:5411]
// 確かめること：描く・消す・塗る・スポイト・選択して動かす・元に戻す／やり直し・完了してアイコンエディタへ戻る・保存と描き直し・
// 旧版（0.3.1）の加工の手順に通しても画素が一致すること・Esc の順番・Enter・貼り付け。画面は SHOTS に撮る（ライト・ダーク・英語・1366×700）。
// 0.5.3 の 42〜51：ライブラリの色の一括変更（ダミーのホストに、描いた絵・SVG・写真を入れて、選ぶ・そろえる・結果・元に戻す・衝突・書き込めない・上限・レイアウト・英語）。
// 失敗があれば、終了コード 1 で、何が合わなかったかを出す。Windows 実機（WebView2・ペン・タッチ・高 DPI）では確かめていない。

import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT ?? 'playwright');
const BASE = process.argv[2] ?? 'http://localhost:5411';
const SHOTS = process.env.SHOTS ?? 'paint-shots';
mkdirSync(SHOTS, { recursive: true });

// ONLY=new で、0.5.0 で足した節（24〜）だけを動かす（手元での繰り返し用。最終の確認は、ONLY なしで全体を通す。35〜41 は 0.5.2 の節、42〜51 は 0.5.3 の節。42〜51 は ONLY=new でも動く。53 は 0.6.0 のレイヤーの保存形式、54 は 0.6.0 のレイヤーの画面と操作）
const ONLY_NEW = process.env.ONLY === 'new';

let failures = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `  ${detail}`}`);
  if (!ok) failures++;
};

const browser = await chromium.launch();
console.log(`ブラウザ：Chromium ${browser.version()}（下限の WebView2 は Chromium 109。実機では確かめていない）`);

/** ページが読み込んだのと同じモジュール（Vite は ?t=… を付けるので、同じ URL で読まないと別のインスタンスになる）。 */

async function newPage(opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: opts.height ?? 700 }, colorScheme: opts.dark ? 'dark' : 'light' });
  await ctx.addInitScript(() => {
    window.__mod = (name) => import(performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('/src/' + name)) ?? '/src/' + name);
  });
  if (opts.en) await ctx.addInitScript(() => localStorage.setItem('sash.lang', 'en'));
  // 初回の手引きは、確かめるときは出さない（opts.guide のときだけ出す）
  if (!opts.guide) await ctx.addInitScript(() => localStorage.setItem('sash.paint.guide', '1'));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { console.log('PAGEERROR', e.message); failures++; });
  await page.goto(`${BASE}/?sample${opts.query ?? ''}`);
  await page.waitForTimeout(2200);
  return page;
}

async function openIconEditor(page) {
  await page.click('.rb-ctl.rb-button.large');
  await page.locator('.menubar button, .menu-title, [role=menubar] *').filter({ hasText: /ツール|Tools/ }).first().click();
  await page.waitForTimeout(250);
  await page.locator('text=/アイコンを作る…|Create icon…|Icon editor…|Create an icon…/').first().click();
  await page.waitForTimeout(400);
}

const topModal = (page) => page.locator('.modal-backdrop').last();

async function drawNew(page, size) {
  await page.click('.icon-draw-new');
  await page.waitForTimeout(250);
  await topModal(page).locator(`footer button:has-text("${size} × ${size}")`).click();
  await page.waitForSelector('.paint-canvas');
  await page.waitForTimeout(500);
}

/** 絵の上の (x, y) 画素の中心の画面上の位置。 */
async function cell(page, x, y, size) {
  const g = await page.evaluate(() => {
    const r = document.querySelector('.paint-canvas').getBoundingClientRect();
    return { left: r.left, top: r.top, w: Math.floor(r.width), h: Math.floor(r.height), z: Number(document.querySelector('.paint-zoom').value) };
  });
  const len = size * g.z;
  return { x: g.left + Math.round((g.w - len) / 2) + (x + 0.5) * g.z, y: g.top + Math.round((g.h - len) / 2) + (y + 0.5) * g.z };
}

async function drag(page, size, pts, button = 'left') {
  const p0 = await cell(page, pts[0][0], pts[0][1], size);
  await page.mouse.move(p0.x, p0.y);
  await page.mouse.down({ button });
  for (const [x, y] of pts.slice(1)) {
    const p = await cell(page, x, y, size);
    await page.mouse.move(p.x, p.y, { steps: 3 });
  }
  await page.mouse.up({ button });
}

const click = (page, size, x, y, button = 'left') => drag(page, size, [[x, y]], button);

async function setPrimary(page, hex) {
  await page.locator('#paint-tab-colors').click();
  const input = page.locator('.paint-side .cp-hex');
  await input.fill(hex);
  await input.press('Enter');
  await page.locator('.paint-stage').focus();
}

const finishPaint = async (page) => {
  await topModal(page).locator('footer button.primary').click();
  await page.waitForTimeout(500);
};

/** ブックの画像（store.images）の画素。 */
async function storedPixels(page, id = 'img_btnSummary') {
  return page.evaluate(async (id) => {
    const { app } = await window.__mod('app.ts');
    const e = app.store.images.get(id);
    if (!e) return null;
    const img = new Image();
    img.src = e.dataUrl;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    return { width: c.width, height: c.height, data: Array.from(ctx.getImageData(0, 0, c.width, c.height).data), options: e.edit?.options ?? null };
  }, id);
}

const apply = async (page) => {
  await page.locator('.modal-backdrop').last().locator('footer button.primary').click();
  await page.waitForTimeout(500);
};

const rgbaAt = (px, x, y) => px.data.slice((y * px.width + x) * 4, (y * px.width + x) * 4 + 4);
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

function blank(n) {
  return { width: n, height: n, data: new Array(n * n * 4).fill(0) };
}
function put(px, x, y, rgba) {
  if (x < 0 || y < 0 || x >= px.width || y >= px.height) return;
  const i = (y * px.width + x) * 4;
  px.data[i] = rgba[0]; px.data[i + 1] = rgba[1]; px.data[i + 2] = rgba[2]; px.data[i + 3] = rgba[3];
}

/** 旧版（0.3.1）の process() と同じ手順（中立の設定）を、元画像に通した画素。 */
async function legacyOutput(page, id, size) {
  return page.evaluate(async ({ id, size }) => {
    const { app } = await window.__mod('app.ts');
    const { fitRect, adjustBrightness, shapeMask } = await import('/src/icon/process.ts');
    const e = app.store.images.get(id);
    const bmp = await createImageBitmap(e.edit.source);
    const r = document.createElement('canvas'); r.width = bmp.width; r.height = bmp.height;
    const rc = r.getContext('2d', { willReadFrequently: true }); rc.drawImage(bmp, 0, 0, r.width, r.height);
    const px = rc.getImageData(0, 0, r.width, r.height);
    const tmp = document.createElement('canvas'); tmp.width = px.width; tmp.height = px.height; tmp.getContext('2d').putImageData(px, 0, 0);
    const bounds = { x: 0, y: 0, width: px.width, height: px.height };
    let step = document.createElement('canvas'); step.width = bounds.width; step.height = bounds.height; step.getContext('2d').drawImage(tmp, 0, 0, bounds.width, bounds.height, 0, 0, bounds.width, bounds.height);
    const fit = fitRect(step.width, step.height, size, 0);
    while (step.width / 2 >= fit.width && step.height / 2 >= fit.height) {
      const half = document.createElement('canvas'); half.width = Math.ceil(step.width / 2); half.height = Math.ceil(step.height / 2);
      const hc = half.getContext('2d'); hc.imageSmoothingQuality = 'high'; hc.drawImage(step, 0, 0, half.width, half.height); step = half;
    }
    const o = document.createElement('canvas'); o.width = o.height = size;
    const oc = o.getContext('2d', { willReadFrequently: true }); oc.clearRect(0, 0, size, size); oc.imageSmoothingQuality = 'high'; oc.drawImage(step, fit.x, fit.y, fit.width, fit.height);
    const result = oc.getImageData(0, 0, size, size); adjustBrightness(result, 0); shapeMask(result, 'none', 20); oc.putImageData(result, 0, 0);
    return Array.from(oc.getImageData(0, 0, size, size).data);
  }, { id, size });
}

const RED = [255, 0, 0, 255];
const GREEN = [0, 255, 0, 255];
const TRANSPARENT = [0, 0, 0, 0];

// ---------------------------------------------------------------------------------------------
if (!ONLY_NEW) {
console.log('== 1. 新しく描く（32）：鉛筆・右クリック・塗りつぶし・スポイト・選択して動かす・Delete・元に戻す／やり直し → 完了 → 設定する');
{
  const page = await newPage({ guide: true });
  await openIconEditor(page);
  await drawNew(page, 32);
  await page.screenshot({ path: `${SHOTS}/01-paint-open-guide.png` });
  await page.click('.paint-guide button');
  const S = 32;
  await setPrimary(page, '#ff0000');
  // 鉛筆：8×8 の枠（2..9）
  await drag(page, S, [[2, 2], [9, 2]]);
  await drag(page, S, [[9, 2], [9, 9]]);
  await drag(page, S, [[9, 9], [2, 9]]);
  await drag(page, S, [[2, 9], [2, 2]]);
  // 右クリック（背景色＝透明）で角を消す
  await click(page, S, 2, 2, 'right');
  // 塗りつぶし（G）：内側を緑に
  await setPrimary(page, '#00ff00');
  await page.keyboard.press('g');
  await click(page, S, 5, 5);
  // スポイト（I）：枠の赤を前景色に取り、鉛筆（P）で 14,14 に 1 点
  await page.keyboard.press('i');
  await click(page, S, 2, 5);
  await page.keyboard.press('p');
  await click(page, S, 14, 14);
  // 四角形の選択（M）：(4,4)-(7,7) を選び、中をドラッグして +8 動かす
  await page.keyboard.press('m');
  await drag(page, S, [[4, 4], [7, 7]]);
  await drag(page, S, [[5, 5], [9, 5], [13, 5]]);
  await page.screenshot({ path: `${SHOTS}/02-paint-floating.png` });
  const hint1 = await page.locator('.paint-coords').textContent();
  await page.keyboard.press('Delete');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+y');
  await page.screenshot({ path: `${SHOTS}/03-paint-redo.png` });
  await finishPaint(page);
  await page.screenshot({ path: `${SHOTS}/04-icon-after-paint.png` });
  // 右の設定欄が中立に戻っている
  const ctl = await page.evaluate(() => ({
    padding: document.querySelector('input[data-opt="padding"]').value,
    trim: document.querySelector('input[data-opt="trim"]').checked,
    badge: document.querySelector('select[data-opt="badge"]').value,
    hint: document.querySelector('.icon-left .muted.small')?.textContent,
  }));
  check('完了後：余白 0・自動カットなし・バッジなしに戻る', ctl.padding === '0' && ctl.trim === false && ctl.badge === 'none', JSON.stringify(ctl));
  await apply(page);
  const out = await storedPixels(page);
  const want = blank(S);
  for (let i = 2; i <= 9; i++) for (const [x, y] of [[i, 2], [i, 9], [2, i], [9, i]]) put(want, x, y, RED);
  put(want, 2, 2, TRANSPARENT);
  for (let y = 3; y <= 8; y++) for (let x = 3; x <= 8; x++) put(want, x, y, GREEN);
  put(want, 14, 14, RED);
  // 選択 (4..7, 4..7) の中身（緑）を +8 動かした：元の場所は透明、動かした先に緑
  for (let y = 4; y <= 7; y++) for (let x = 4; x <= 7; x++) { put(want, x, y, TRANSPARENT); put(want, x + 8, y, GREEN); }
  check('ブックの画像が 32×32', out && out.width === 32 && out.height === 32);
  const bad = [];
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) if (!same(rgbaAt(out, x, y), rgbaAt(want, x, y))) bad.push(`${x},${y}:${rgbaAt(out, x, y)}≠${rgbaAt(want, x, y)}`);
  check('ブックの画像が、描いた絵の期待の画素と一致する', bad.length === 0, bad.slice(0, 5).join(' / '));
  check('options.paint が付き、加工が中立', out.options?.paint?.v === 1 && out.options.paint.canvas === 32 && out.options.padding === 0 && out.options.badge === 'none', JSON.stringify(out.options));
  const legacy = await legacyOutput(page, 'img_btnSummary', 32);
  check('互換：source と options を 0.3.1 の process() の手順に通すと、出力と画素が一致する', same(legacy, out.data));
  await page.context().close();
}

// ---------------------------------------------------------------------------------------------
console.log('== 2. 16×16 で描く → 出力 32 は 2 倍の最近傍');
{
  const page = await newPage();
  await openIconEditor(page);
  await drawNew(page, 16);
  const S = 16;
  await setPrimary(page, '#0000ff');
  await drag(page, S, [[1, 1], [5, 1]]);
  await click(page, S, 8, 8);
  await page.screenshot({ path: `${SHOTS}/05-paint-16.png` });
  await finishPaint(page);
  await apply(page);
  const out = await storedPixels(page);
  const want = blank(32);
  for (let x = 1; x <= 5; x++) for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) put(want, x * 2 + dx, 2 + dy, [0, 0, 255, 255]);
  for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) put(want, 16 + dx, 16 + dy, [0, 0, 255, 255]);
  check('出力 32×32 が、16 の絵の 2 倍の最近傍と一致する', out.width === 32 && same(out.data, want.data));
  check('options.paint.canvas が 16', out.options?.paint?.canvas === 16);
  const legacy = await legacyOutput(page, 'img_btnSummary', 32);
  check('互換（16 → 32）：0.3.1 の手順でも一致', same(legacy, out.data));
  // 出力の大きさを 64 に変える：描いた絵から元画像を作り直し、4 倍の最近傍で一致する（拡大した元画像をさらに拡大するとぼける）
  await openIconEditor(page);
  await drawNew(page, 16);
  await setPrimary(page, '#0000ff');
  await drag(page, 16, [[1, 1], [5, 1]]);
  await click(page, 16, 8, 8);
  await finishPaint(page);
  await page.locator('select[data-opt="size"]').selectOption('64');
  await page.waitForTimeout(500);
  await apply(page);
  const out64 = await storedPixels(page);
  const want64 = blank(64);
  for (let x = 1; x <= 5; x++) for (let dy = 0; dy < 4; dy++) for (let dx = 0; dx < 4; dx++) put(want64, x * 4 + dx, 4 + dy, [0, 0, 255, 255]);
  for (let dy = 0; dy < 4; dy++) for (let dx = 0; dx < 4; dx++) put(want64, 32 + dx, 32 + dy, [0, 0, 255, 255]);
  check('出力を 64 に変えると、16 の絵の 4 倍の最近傍で一致する（元画像を作り直す）', out64.width === 64 && same(out64.data, want64.data) && out64.options?.paint?.canvas === 16);
  const legacy64 = await legacyOutput(page, 'img_btnSummary', 64);
  check('互換（16 → 64）：0.3.1 の手順でも一致', same(legacy64, out64.data));
  // 32 に戻すと、2 倍に戻る
  await openIconEditor(page);
  await drawNew(page, 16);
  await setPrimary(page, '#0000ff');
  await click(page, 16, 8, 8);
  await finishPaint(page);
  await page.locator('select[data-opt="size"]').selectOption('64');
  await page.waitForTimeout(400);
  await page.locator('select[data-opt="size"]').selectOption('32');
  await page.waitForTimeout(500);
  await apply(page);
  const back = await storedPixels(page);
  const want2 = blank(32);
  for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) put(want2, 16 + dx, 16 + dy, [0, 0, 255, 255]);
  check('64 から 32 に戻すと、2 倍の最近傍に戻る', back.width === 32 && same(back.data, want2.data));
  await page.context().close();
}

// ---------------------------------------------------------------------------------------------
console.log('== 3. 取り込んだ画像（半透明の縁つき）→ 余白とバッジ → 描いて編集：焼き込みがプレビューと一致 → 完了で設定が中立に戻る');
{
  const page = await newPage();
  await openIconEditor(page);
  const png = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = c.height = 48;
    const x = c.getContext('2d');
    const g = x.createRadialGradient(24, 24, 4, 24, 24, 20); g.addColorStop(0, '#d04020'); g.addColorStop(1, 'rgba(32,96,208,0.4)');
    x.fillStyle = g; x.beginPath(); x.arc(24, 24, 20, 0, Math.PI * 2); x.fill();
    return c.toDataURL('image/png').split(',')[1];
  });
  await page.locator('.icon-sources input[type=file]:not([webkitdirectory])').setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await page.waitForTimeout(700);
  await page.locator('input[data-opt="padding"]').fill('20');
  await page.locator('select[data-opt="badge"]').selectOption('check');
  await page.waitForTimeout(300);
  const before = await page.evaluate(() => document.querySelector('.icon-preview img').src);
  await page.screenshot({ path: `${SHOTS}/06-icon-loaded-finished.png` });
  await page.click('.icon-paint-edit');
  await page.waitForSelector('.paint-canvas');
  await page.waitForTimeout(600);
  const inPaint = await page.evaluate(() => [...document.querySelectorAll('.modal-backdrop')].at(-1).querySelector('.icon-preview img').src);
  const dec = (url) => page.evaluate(async (u) => { const i = new Image(); i.src = u; await i.decode(); const c = document.createElement('canvas'); c.width = i.naturalWidth; c.height = i.naturalHeight; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(i, 0, 0); return { w: c.width, d: Array.from(x.getImageData(0, 0, c.width, c.height).data) }; }, url);
  const a = await dec(before);
  const b = await dec(inPaint);
  check('焼き込んだ絵（ペイント画面のプレビュー）が、アイコンエディタのプレビューと一致する', a.w === b.w && same(a.d, b.d));
  await page.screenshot({ path: `${SHOTS}/07-paint-baked.png` });
  await finishPaint(page);
  const ctl = await page.evaluate(() => ({ padding: document.querySelector('input[data-opt="padding"]').value, badge: document.querySelector('select[data-opt="badge"]').value, trim: document.querySelector('input[data-opt="trim"]').checked }));
  check('完了後：余白 0・バッジなし・自動カットなし', ctl.padding === '0' && ctl.badge === 'none' && ctl.trim === false, JSON.stringify(ctl));
  const after = await page.evaluate(() => document.querySelector('.icon-preview img').src);
  const c2 = await dec(after);
  const maxd = Math.max(...c2.d.map((v, i) => Math.abs(v - a.d[i])));
  check('何も描かずに完了しても、見た目が変わらない（半透明の縁を含む。差の最大値を表示）', a.w === c2.w && maxd <= 1, `max diff=${maxd}`);
  console.log(`     （半透明を含む往復での画素の差の最大値：${maxd}）`);
  // もう一度［描いて編集…］→［完了］：元画像から絵を戻しても、出力が変わらない
  await page.click('.icon-paint-edit');
  await page.waitForSelector('.paint-canvas');
  await page.waitForTimeout(500);
  await finishPaint(page);
  const again = await page.evaluate(() => document.querySelector('.icon-preview img').src);
  const c3 = await dec(again);
  check('描いた絵を戻して、もう一度完了しても出力が変わらない', same(c2.d, c3.d));
  // 貼り付け：ペイント画面を開いている間の Ctrl+V は、アイコンエディタの元画像を入れ替えない
  const hintBefore = await page.locator('.icon-left .muted.small').first().textContent();
  await page.click('.icon-paint-edit');
  await page.waitForSelector('.paint-canvas');
  await page.waitForTimeout(400);
  await page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = c.height = 6; const x = c.getContext('2d'); x.fillStyle = '#00ff00'; x.fillRect(0, 0, 6, 6);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    const dt = new DataTransfer(); dt.items.add(new File([blob], 'p.png', { type: 'image/png' }));
    document.querySelector('.paint-stage').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await page.waitForTimeout(500);
  const sel = await page.locator('.paint-coords').textContent().catch(() => '');
  await page.mouse.move(600, 300);
  await page.waitForTimeout(200);
  const coords = await page.locator('.paint-coords').textContent();
  check('ペイント画面での貼り付けが、浮いた選択（6 × 6）になる', /6 × 6/.test(coords), coords + sel);
  await page.screenshot({ path: `${SHOTS}/08-paint-pasted.png` });
  await page.keyboard.press('Escape'); // 確定
  await page.keyboard.press('Escape'); // 選択の解除
  await page.keyboard.press('Control+z'); await page.keyboard.press('Control+z'); await page.keyboard.press('Control+z');
  await page.locator('.modal-backdrop').last().locator('footer button', { hasText: /キャンセル|Cancel/ }).click();
  await page.waitForTimeout(300);
  const hintAfter = await page.locator('.icon-left .muted.small').first().textContent();
  check('貼り付けでアイコンエディタの元画像が入れ替わっていない', hintBefore === hintAfter, `${hintBefore} → ${hintAfter}`);
  await page.context().close();
}

// ---------------------------------------------------------------------------------------------
console.log('== 4. 閉じるときの確認・Esc の順番・キャンバス上の Enter');
{
  const page = await newPage();
  await openIconEditor(page);
  await drawNew(page, 32);
  const S = 32;
  const modalCount = () => page.locator('.modal-backdrop').count();
  // 何も描いていなければ、Esc ですぐ閉じる
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  check('何も描いていなければ Esc で確認なしに閉じる', (await page.locator('.paint-canvas').count()) === 0 && (await modalCount()) === 1);
  await drawNew(page, 32);
  await drag(page, S, [[3, 3], [10, 3]]);
  // 選択 → 動かして浮かせる
  await page.keyboard.press('m');
  await drag(page, S, [[2, 2], [6, 4]]);
  await drag(page, S, [[3, 3], [9, 9]]);
  const coords = () => page.locator('.paint-coords').textContent();
  await page.mouse.move(5, 5);
  // Esc 1 回目：浮いた選択を確定（選択の枠は残る）
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  check('Esc 1 回目：浮いた選択を確定する（ダイアログは閉じない）', (await page.locator('.paint-canvas').count()) === 1);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  check('Esc 2 回目：選択を解除する（ダイアログは閉じない）', (await page.locator('.paint-canvas').count()) === 1);
  // Enter（キャンバスにフォーカス）：［完了］は押されない
  await page.locator('.paint-stage').focus();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  check('キャンバスで Enter を押しても［完了］は押されない', (await page.locator('.paint-canvas').count()) === 1);
  // Esc 3 回目：描いた内容があるので、確認が出る
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  check('Esc 3 回目：捨てる確認が出る', (await modalCount()) === 3 && /捨てますか|Discard/.test(await page.locator('.modal-backdrop').last().textContent()));
  await page.screenshot({ path: `${SHOTS}/09-paint-discard-confirm.png` });
  // 戻る
  await page.locator('.modal-backdrop').last().locator('footer button.primary').click();
  await page.waitForTimeout(300);
  check('［戻る］で描き続けられる', (await page.locator('.paint-canvas').count()) === 1 && (await modalCount()) === 2);
  // 背景のクリックでも確認が出る
  await page.mouse.click(3, 350);
  await page.waitForTimeout(300);
  check('背景のクリックでも、捨てる確認が出る', (await modalCount()) === 3);
  await page.locator('.modal-backdrop').last().locator('footer button.danger').click();
  await page.waitForTimeout(300);
  check('［捨てる］で閉じ、アイコンエディタに戻る（元画像は入らない）', (await page.locator('.paint-canvas').count()) === 0 && (await modalCount()) === 1);
  await page.context().close();
}

// ---------------------------------------------------------------------------------------------
console.log('== 5. 拡大・グリッド・パン・色の選択・実寸プレビュー（64）');
{
  const page = await newPage();
  await openIconEditor(page);
  await drawNew(page, 64);
  const zoom = () => page.locator('.paint-zoom').inputValue();
  check('全体表示の拡大率（1366×700 の 64px は 6 倍）', (await zoom()) === '6', await zoom());
  await page.locator('.paint-stage').focus();
  await page.keyboard.press('5');
  check('数字キー 5 で 16 倍', (await zoom()) === '16');
  await page.keyboard.press('0');
  check('0 で全体表示に戻る', (await zoom()) === '6');
  await page.locator('.paint-zoom').selectOption('12');
  // 12 倍の 64px は枠より大きい：Space＋ドラッグでパンできる
  await page.locator('.paint-stage').focus();
  const c0 = await cell(page, 32, 32, 64);
  await page.keyboard.down(' ');
  await page.mouse.move(c0.x, c0.y);
  await page.mouse.down();
  await page.mouse.move(c0.x - 120, c0.y - 80, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up(' ');
  // 動かしたあと、同じ画面の位置にある画素が変わる（絵が上へ 80px 動いたので、y が 80/12 ≒ 6〜7 増える）
  await page.mouse.move(c0.x, c0.y);
  const at = (await page.locator('.paint-coords').textContent()).match(/x (-?\d+), y (-?\d+)/);
  // 12 倍の 64px は、横は枠に収まり（動かない）、縦は枠より大きい（動く）
  check('Space＋ドラッグで絵が動く（パン。枠より大きい向きだけ）', at && Number(at[1]) === 32 && Number(at[2]) >= 37 && Number(at[2]) <= 39, String(at));
  await page.screenshot({ path: `${SHOTS}/10-paint-zoom12-pan.png` });
  await page.locator('.paint-zoom').selectOption('16');
  await page.keyboard.press('0');
  // 色を選ぶ：パレットの色を押すと前景色が変わり、描くとその色になる
  await page.locator('.paint-side .cp-swatch[data-color="#1e7145"], .paint-side .cp-swatch').first().click();
  const primary = await page.locator('.paint-swatch[data-which="primary"]').getAttribute('aria-label');
  check('パレットの色を選ぶと前景色が変わる', /前景色|Primary color/.test(primary), primary);
  await page.locator('.paint-stage').focus();
  await drag(page, 64, [[10, 10], [50, 40]]);
  await page.screenshot({ path: `${SHOTS}/11-paint-64.png` });
  const prev = await page.locator('.paint-previews img').count();
  check('実寸プレビューが 4 つ（16・32 × ライト・ダーク）', prev === 4, String(prev));
  await page.context().close();
}

// ---------------------------------------------------------------------------------------------
console.log('== 6. ライブラリへ保存 → ライブラリから開いて描き直す（共有フォルダのつもり：既定は別のアイコン -2。自分のフォルダの上書きは 24 節）');
{
  const page = await newPage({ query: '&libraryShared' });
  await openIconEditor(page);
  await drawNew(page, 16);
  await setPrimary(page, '#ff0000');
  await drag(page, 16, [[2, 2], [12, 2]]);
  await drag(page, 16, [[12, 2], [12, 12]]);
  await finishPaint(page);
  await page.locator('.icon-options input[type=checkbox]').last().check();
  await apply(page);
  const saved = await storedPixels(page);
  // もう一度アイコンエディタを開き、ライブラリから選ぶ
  await openIconEditor(page);
  await page.locator('.icon-sources button:has-text("ライブラリ"), .icon-sources button:has-text("Library")').click();
  await page.waitForTimeout(500);
  await page.locator('.library-grid button, .library-grid .library-item, .library-grid > *').first().click();
  await page.waitForTimeout(900);
  const paintBtn = await page.locator('.icon-paint-edit').isVisible();
  check('ライブラリから開くと［描いて編集…］が出る', paintBtn);
  await page.click('.icon-paint-edit');
  await page.waitForSelector('.paint-canvas');
  await page.waitForTimeout(500);
  const info = await page.locator('.paint-info').textContent();
  check('描いた絵（16 × 16）として開き直せる', /16 × 16/.test(info), info);
  await page.screenshot({ path: `${SHOTS}/12-paint-redraw-from-library.png` });
  // 開き直した絵のプレビュー（出力 32）が、最初に描いて設定した絵と同じ画素
  const reopened = await page.evaluate(async () => {
    const i = new Image(); i.src = [...document.querySelectorAll('.modal-backdrop')].at(-1).querySelector('.icon-preview img').src; await i.decode();
    const c = document.createElement('canvas'); c.width = i.naturalWidth; c.height = i.naturalHeight; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(i, 0, 0);
    return { w: c.width, d: Array.from(x.getImageData(0, 0, c.width, c.height).data) };
  });
  check('ライブラリから開き直した絵が、最初に描いた絵と同じ画素', reopened.w === saved.width && same(reopened.d, saved.data));
  await page.locator('.paint-stage').focus();
  await setPrimary(page, '#0000ff');
  await click(page, 16, 7, 7);
  await finishPaint(page);
  await page.locator('.icon-options input[type=checkbox]').last().check();
  await apply(page);
  const libCount = await page.evaluate(async () => { const { invoke } = await window.__mod('bridge.ts'); return (await invoke('library.list')).icons.map((i) => i.id); });
  check('保存し直すと別のアイコン（-2）になる', libCount.length === 2 && libCount[1].endsWith('-2'), JSON.stringify(libCount));
  const first = await page.evaluate(async (id) => { const { invoke } = await window.__mod('bridge.ts'); const d = await invoke('library.get', { id }); return { options: d.options, ct: d.sourceContentType, name: d.sourceName }; }, libCount[0]);
  check('ライブラリの options に paint が入り、source は image/png', first.options?.paint?.canvas === 16 && first.ct === 'image/png', JSON.stringify(first));
  await page.context().close();
}

// ---------------------------------------------------------------------------------------------
console.log('== 7. 見た目（ライト・ダーク・英語・1366×768）');
for (const v of [{ name: 'light', o: {} }, { name: 'dark', o: { dark: true } }, { name: 'en', o: { en: true } }, { name: 'en-dark-768', o: { en: true, dark: true, height: 768 } }]) {
  const page = await newPage(v.o);
  await openIconEditor(page);
  await page.screenshot({ path: `${SHOTS}/20-${v.name}-icon-editor.png` });
  await drawNew(page, 32);
  await setPrimary(page, '#1e7145');
  await drag(page, 32, [[4, 4], [20, 4], [20, 20], [4, 20], [4, 4]]);
  await page.keyboard.press('g');
  await click(page, 32, 10, 10);
  await page.keyboard.press('m');
  await drag(page, 32, [[6, 6], [12, 12]]);
  await page.screenshot({ path: `${SHOTS}/21-${v.name}-paint.png` });
  await page.locator('#paint-tab-adjust').click();
  // ［そのほか］（summary）は、Enter で開閉できる（日本語・英語）
  await page.locator('.paint-more > summary').focus();
  await page.keyboard.press('Enter');
  check(`${v.name}：［そのほか］が Enter で開く`, await page.locator('.paint-more').evaluate((e) => e.open));
  await page.keyboard.press('Enter');
  check(`${v.name}：［そのほか］が Enter で閉じる`, !(await page.locator('.paint-more').evaluate((e) => e.open)));
  await page.screenshot({ path: `${SHOTS}/22-${v.name}-adjust.png` });
  const sideOverflow = await page.evaluate(() => { const b = document.querySelector('.paint-tabbody'); return b.scrollWidth > b.clientWidth + 1; });
  check(`${v.name}：選択範囲の色のタブが横にあふれない`, !sideOverflow);
  await page.locator('#paint-tab-image').click();
  await page.screenshot({ path: `${SHOTS}/23-${v.name}-image.png` });
  await page.locator('#paint-tab-colors').click();
  await page.keyboard.press('r');
  await page.screenshot({ path: `${SHOTS}/24-${v.name}-shape-tool.png` });
  const overflow = await page.evaluate(() => {
    const m = document.querySelector('.modal.size-xl').getBoundingClientRect();
    const body = document.querySelector('.paint-main').getBoundingClientRect();
    const stage = document.querySelector('.paint-stage-wrap').getBoundingClientRect();
    const footer = document.querySelector('.modal.size-xl footer').getBoundingClientRect();
    return { modal: [Math.round(m.width), Math.round(m.height)], stageH: Math.round(stage.height), withinViewport: m.bottom <= innerHeight && m.right <= innerWidth, footerBelow: footer.bottom <= m.bottom + 1, hScroll: document.documentElement.scrollWidth > innerWidth };
  });
  check(`${v.name}：ダイアログが画面に収まり、横にあふれない`, overflow.withinViewport && overflow.footerBelow && !overflow.hScroll, JSON.stringify(overflow));
  console.log('     ', JSON.stringify(overflow));
  await page.context().close();
}

// ---------------------------------------------------------------------------------------------
console.log('== 8. 第 2 段階：図形・選択範囲だけの色の変更・色の置き換え・反転・ブラシ・楕円');
{
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 700 }, colorScheme: 'light' });
  await ctx.addInitScript(() => { localStorage.setItem('sash.paint.guide', '1'); window.__mod = (name) => import(performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('/src/' + name)) ?? '/src/' + name); });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { console.log('PAGEERROR', e.message); failures++; });
  await page.goto(`${BASE}/?sample`);
  await page.waitForTimeout(2200);
  await openIconEditor(page);
  await drawNew(page, 32);
  const S = 32;
  const settings = page.locator('.paint-tool-settings');
  // 四角形（塗りだけ）：赤と緑
  await setPrimary(page, '#ff0000');
  await page.keyboard.press('r');
  await settings.locator('select[aria-label="塗り"], select[aria-label="Fill"]').selectOption('fill');
  await drag(page, S, [[2, 2], [9, 9]]);
  await setPrimary(page, '#00ff00');
  await page.keyboard.press('r');
  await drag(page, S, [[12, 2], [19, 9]]);
  await page.screenshot({ path: `${SHOTS}/30-rects.png` });
  // 選択（赤い四角を含む範囲）→ 色相を +120 回す（赤 → 緑）。プレビューが見え、適用で 1 手になる
  await page.keyboard.press('m');
  await drag(page, S, [[0, 0], [10, 10]]);
  await page.locator('#paint-tab-adjust').click();
  const hue = page.locator('.paint-adjust input[type=range]').first();
  await hue.fill('120');
  await page.waitForTimeout(150);
  await page.screenshot({ path: `${SHOTS}/31-hue-preview.png` });
  const histBefore = await page.locator('.paint-undo').isEnabled();
  await page.locator('.paint-adjust button:has-text("適用"), .paint-adjust button:has-text("Apply")').first().click();
  await page.waitForTimeout(150);
  await page.screenshot({ path: `${SHOTS}/32-hue-applied.png` });
  check('色相のプレビューと適用ができる（元に戻すが使える）', histBefore && (await page.locator('.paint-undo').isEnabled()));
  // 選択を外し、色の置き換え：緑 → 青（絵全体）
  await page.keyboard.press('Control+d');
  const fromHex = page.locator('.paint-adjust input.paint-hex').first();
  await fromHex.fill('#00ff00');
  await fromHex.press('Tab');
  await page.waitForTimeout(100);
  await page.screenshot({ path: `${SHOTS}/33-replace-preview.png` });
  const toHex = page.locator('.paint-adjust input.paint-hex').nth(1);
  await toHex.fill('#0000ff');
  await toHex.press('Tab');
  await page.locator('.paint-adjust button:has-text("適用"), .paint-adjust button:has-text("Apply")').nth(1).click();
  await page.waitForTimeout(150);
  // 楕円（線だけ・前景色 赤）
  await setPrimary(page, '#ff0000');
  await page.keyboard.press('o');
  await settings.locator('select[aria-label="塗り"], select[aria-label="Fill"]').selectOption('outline');
  await drag(page, S, [[22, 22], [30, 30]]);
  // ブラシ（太さ 2・硬さ 100・ぼかしなし）
  await page.keyboard.press('b');
  await settings.locator('select[aria-label="太さ"], select[aria-label="Thickness"]').first().selectOption('2').catch(() => undefined);
  await drag(page, S, [[2, 26], [8, 26]]);
  await page.screenshot({ path: `${SHOTS}/34-ellipse-brush.png` });
  // 画像の左右反転（選択なし）
  await page.locator('#paint-tab-image').click();
  await page.locator('.paint-image button:has-text("左右反転"), .paint-image button:has-text("Flip horizontally")').click();
  await page.waitForTimeout(150);
  await page.screenshot({ path: `${SHOTS}/35-flipped.png` });
  await finishPaint(page);
  await apply(page);
  const out = await storedPixels(page);
  const BLUE = [0, 0, 255, 255];
  const at = (x, y) => rgbaAt(out, x, y);
  check('色相 +120（選択範囲だけ）と置き換え（緑 → 青）の結果：左右反転後、(25,5) が青', same(at(25, 5), BLUE), String(at(25, 5)));
  check('置き換え（緑 → 青）：もう一方の四角形も青 (15,5)', same(at(15, 5), BLUE), String(at(15, 5)));
  check('反転して、元の左の位置 (5,5) は透明', at(5, 5)[3] === 0, String(at(5, 5)));
  check('楕円（線だけ）：反転後の左右の縁は赤、中心は透明', same(at(1, 26), RED) && same(at(9, 26), RED) && at(5, 26)[3] === 0 && at(5, 22)[3] > 0, `${at(1, 26)} ${at(5, 26)}`);
  check('ブラシの線（太さ 2）：反転後 (26,26) が赤、離れた (26,20) は透明', same(at(26, 26), RED) && at(26, 20)[3] === 0, `${at(26, 26)} ${at(26, 20)}`);
  const legacy = await legacyOutput(page, 'img_btnSummary', 32);
  check('互換：第 2 段階の絵も 0.3.1 の手順で画素が一致する', same(legacy, out.data));
  await ctx.close();
}

console.log('== 9. 見直し 9 件：フォーカスが外にあるときのショートカット・Enter・確認・blur');
{
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 700 }, colorScheme: 'light' });
  await ctx.addInitScript(() => { localStorage.setItem('sash.paint.guide', '1'); window.__mod = (name) => import(performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('/src/' + name)) ?? '/src/' + name); });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { console.log('PAGEERROR', e.message); failures++; });
  await page.goto(`${BASE}/?sample`);
  await page.waitForTimeout(2200);
  await openIconEditor(page);
  await drawNew(page, 32);
  const S = 32;
  await drag(page, S, [[3, 3], [8, 3]]);
  const open = () => page.locator('.paint-canvas').count();
  // 「丸い筆先」のチェックボックスにフォーカスして Enter：［完了］は押されない
  const roundBox = page.locator('.paint-tool-settings input[type=checkbox]').first();
  await roundBox.focus();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  check('チェックボックスの上で Enter を押しても、［完了］は押されない', (await open()) === 1);
  // そこで E キー：ショートカットが効く
  await page.keyboard.press('e');
  check('チェックボックスにフォーカスがあっても、ショートカット（E）が効く', (await page.locator('.paint-tool[data-tool="eraser"]').getAttribute('aria-pressed')) === 'true');
  // スライダーの上で Ctrl+Z：元に戻る
  await page.keyboard.press('Control+z');
  check('フォーカスがキャンバスの外でも Ctrl+Z が効く', (await page.locator('.paint-undo').isDisabled()));
  // 見出し（フォーカスを持たない所）を押すと、フォーカスがキャンバスに戻る
  await page.locator('.paint-side h3').first().click();
  await page.keyboard.press('p');
  check('見出しを押してもショートカットが効く（フォーカスがキャンバスへ戻る）', (await page.locator('.paint-tool[data-tool="pencil"]').getAttribute('aria-pressed')) === 'true');
  // ダイアログ本体（DIV.modal）にフォーカスがあるとき Enter：［完了］は押されない
  await page.evaluate(() => [...document.querySelectorAll('.modal')].at(-1).focus());
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  check('ダイアログ本体で Enter を押しても［完了］は押されない', (await open()) === 1);
  // blur：Space を押したまま別のウィンドウへ移ると、パンのまま残らない
  await page.locator('.paint-stage').focus();
  await page.keyboard.down(' ');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  const spaceClass = await page.evaluate(() => document.querySelector('.paint-stage').classList.contains('space'));
  await page.keyboard.up(' ');
  check('別のウィンドウへ移ったあと、Space（パン）の状態が残らない', !spaceClass);
  // ウィンドウの × で終わる前に、描いた内容を確かめる
  await drag(page, S, [[3, 6], [8, 6]]);
  const asked = page.evaluate(async () => (await window.__mod('dialogs/modal.ts')).confirmOpenDialogs());
  await page.waitForTimeout(400);
  check('終了の前に、描いた内容を捨てる確認が出る', /捨てますか|Discard/.test(await topModal(page).textContent()));
  await topModal(page).locator('footer button.primary').click();
  check('［戻る］を選ぶと、終了をやめる（confirmOpenDialogs が false）', (await asked) === false);
  // 完了 → アイコンエディタを Esc で閉じようとすると、描いた絵を捨てる確認が出る
  await finishPaint(page);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  check('［設定する］の前に Esc で閉じようとすると、描いた絵を捨てる確認が出る', /描いた絵を捨てますか|Discard the picture/.test(await topModal(page).textContent()));
  await topModal(page).locator('footer button.primary').click();
  await page.waitForTimeout(200);
  check('［戻る］でアイコンエディタに戻る（開いたまま）', (await page.locator('.icon-editor').count()) === 1);
  await apply(page);
  check('［設定する］のあとは確認なしで閉じる', (await page.locator('.modal').count()) === 0);
  await ctx.close();
}

console.log('== 10. キーボードのカーソルで描く・OS のクリップボードへのコピー・描き直しでの半透明の往復');
{
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 700 }, colorScheme: 'light', permissions: ['clipboard-read', 'clipboard-write'] });
  await ctx.addInitScript(() => { localStorage.setItem('sash.paint.guide', '1'); window.__mod = (name) => import(performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('/src/' + name)) ?? '/src/' + name); });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { console.log('PAGEERROR', e.message); failures++; });
  await page.goto(`${BASE}/?sample`);
  await page.waitForTimeout(2200);
  await openIconEditor(page);
  await drawNew(page, 32);
  await page.locator('.paint-stage').focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.down('Enter');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.up('Enter');
  await page.screenshot({ path: `${SHOTS}/40-keyboard-draw.png` });
  // 半透明の色（不透明度 50%）で、ブラシを 1 点
  await page.keyboard.press('b');
  await page.locator('.paint-tool-settings input[type=range][aria-label="不透明度"], .paint-tool-settings input[type=range][aria-label="Opacity"]').last().fill('50');
  await page.locator('.paint-stage').focus();
  await click(page, 32, 3, 3);
  // 全体をコピー（選択なし）→ OS のクリップボードに画像が入る
  await page.keyboard.press('Control+c');
  await page.waitForTimeout(400);
  const clip = await page.evaluate(async () => {
    try {
      const items = await navigator.clipboard.read();
      const t = items[0]?.types ?? [];
      if (!t.includes('image/png')) return { types: t };
      const blob = await items[0].getType('image/png');
      const bmp = await createImageBitmap(blob);
      return { types: t, w: bmp.width, h: bmp.height };
    } catch (e) { return { error: String(e) }; }
  });
  check('Ctrl+C で、OS のクリップボードに画像（32×32）が入る', clip.w === 32 && clip.h === 32, JSON.stringify(clip));
  await finishPaint(page);
  await apply(page);
  const out = await storedPixels(page);
  const grey = [0x42, 0x42, 0x42, 255];
  check('キーボードのカーソルで描いた線（x 19〜21、y 16）', same(rgbaAt(out, 19, 16), grey) && same(rgbaAt(out, 21, 16), grey) && rgbaAt(out, 22, 16)[3] === 0, `${rgbaAt(out, 19, 16)} ${rgbaAt(out, 21, 16)}`);
  // 元画像（source）は、画素をそのまま書いた PNG：半透明の色（66,66,66,128）が丸められずに残る
  const srcPx = await page.evaluate(async () => {
    const { app } = await window.__mod('app.ts');
    const { decodePng } = await window.__mod('icon/paint/png.ts');
    const e = app.store.images.get('img_btnSummary');
    const d = decodePng(new Uint8Array(await e.edit.source.arrayBuffer()));
    return d ? Array.from(d.data.slice((3 * d.width + 3) * 4, (3 * d.width + 3) * 4 + 4)) : null;
  });
  check('元画像の PNG が、半透明の画素をそのまま保つ（66,66,66,128）', same(srcPx ?? [], [66, 66, 66, 128]), String(srcPx));
  const half = rgbaAt(out, 3, 3);
  check('ブラシの不透明度 50%：半透明の画素になる（アルファ 128 付近）', half[3] > 100 && half[3] < 150, String(half));
  await ctx.close();
}

// ---------------------------------------------------------------------------------------------
console.log('== 11. 第 2 段階の見直し：Space+ドラッグ（パン）で描かない・灰色の彩度・プレビュー中の完了・blur');
{
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 700 }, colorScheme: 'light' });
  await ctx.addInitScript(() => { localStorage.setItem('sash.paint.guide', '1'); window.__mod = (name) => import(performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('/src/' + name)) ?? '/src/' + name); });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { console.log('PAGEERROR', e.message); failures++; });
  await page.goto(`${BASE}/?sample`);
  await page.waitForTimeout(2200);
  await openIconEditor(page);
  await drawNew(page, 64);
  const S = 64;
  await page.locator('.paint-zoom').selectOption('12');
  const primaryLabel = () => page.locator('.paint-swatch[data-which="primary"]').getAttribute('aria-label');
  const label0 = await primaryLabel();
  for (const [k, name] of [['p', '鉛筆'], ['g', '塗りつぶし'], ['i', 'スポイト'], ['w', '自動選択'], ['b', 'ブラシ'], ['m', '四角形の選択']]) {
    await page.locator('.paint-stage').focus();
    await page.keyboard.press(k);
    const c0 = await cell(page, 32, 32, S);
    await page.keyboard.down(' ');
    await page.mouse.move(c0.x, c0.y);
    await page.mouse.down();
    await page.mouse.move(c0.x - 60, c0.y - 40, { steps: 3 });
    await page.mouse.up();
    await page.keyboard.up(' ');
    const untouched = await page.locator('.paint-undo').isDisabled();
    check(`Space+ドラッグ（パン）でツール「${name}」を使わない（履歴が増えない）`, untouched && (await primaryLabel()) === label0);
    await page.keyboard.press('0');
    await page.locator('.paint-zoom').selectOption('12');
  }
  // 単独の Space は、カーソルを出していないときは何もしない
  await page.locator('.paint-stage').focus();
  await page.keyboard.press('p');
  await page.keyboard.press(' ');
  check('カーソルを出していない Space 単独では描かない', await page.locator('.paint-undo').isDisabled());
  await page.screenshot({ path: `${SHOTS}/10-paint-zoom12-pan.png` });
  // 灰色の四角を描き、全体に彩度 +50：灰色のまま（赤くならない）
  await setPrimary(page, '#808080');
  await page.keyboard.press('0');
  await page.keyboard.press('r');
  await page.locator('.paint-tool-settings select[aria-label="塗り"], .paint-tool-settings select[aria-label="Fill"]').selectOption('fill');
  await drag(page, S, [[5, 5], [20, 20]]);
  // 色のある四角形（#bf4040）も置く：彩度が実際に適用されたかを、こちらの画素の変化で確かめる
  await setPrimary(page, '#bf4040');
  await page.keyboard.press('0');
  await page.keyboard.press('r');
  await drag(page, S, [[30, 5], [45, 20]]);
  await page.locator('#paint-tab-adjust').click();
  const sat = page.locator('.paint-adjust input[type=range]').nth(1);
  await sat.fill('50');
  await page.waitForTimeout(150);
  // プレビュー中に別のタブへ替えると、プレビューは捨てられる
  await page.locator('#paint-tab-image').click();
  await page.locator('#paint-tab-adjust').click();
  check('タブを替えると、プレビューが捨てられ、スライダーが 0 に戻る', (await sat.inputValue()) === '0');
  await sat.fill('50');
  await page.waitForTimeout(100);
  // プレビュー中の［完了］：適用するか尋ねる（既定は適用）
  await topModal(page).locator('footer button.primary').click();
  await page.waitForTimeout(300);
  check('プレビュー中の［完了］で、適用するかを尋ねる', /プレビュー|previewed/.test(await topModal(page).textContent()));
  await page.screenshot({ path: `${SHOTS}/36-finish-with-preview.png` });
  await topModal(page).locator('footer button.primary').click();
  await page.waitForTimeout(600);
  await apply(page);
  const out = await storedPixels(page);
  check('灰色（128,128,128）に彩度 +50 をかけても、灰色のまま', same(rgbaAt(out, 7, 7), [128, 128, 128, 255]), String(rgbaAt(out, 7, 7))); // 64 の絵は出力 32 に縮むので、四角形（5〜20）の内側の (7,7)
  const red = rgbaAt(out, 19, 7);
  check('彩度 +50 が実際に適用されている（#bf4040 の色のある四角形は、赤みが増す）', red[0] - red[1] > 191 - 64 + 5 && red[3] === 255, String(red));
  check('パンした間に、絵に何も描かれていない（四角形の外は透明）', rgbaAt(out, 25, 25)[3] === 0 && rgbaAt(out, 1, 1)[3] === 0);
  await ctx.close();
}

// ---------------------------------------------------------------------------------------------
console.log('== 12. 最終確認の指摘：カーソルを出していない Space・Space を押したままの操作・Shift+Space・手引き・レイアウト');
{
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, colorScheme: 'light' });
  await ctx.addInitScript(() => { window.__mod = (name) => import(performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('/src/' + name)) ?? '/src/' + name); });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { console.log('PAGEERROR', e.message); failures++; });
  await page.goto(`${BASE}/?sample`);
  await page.waitForTimeout(2200);
  await openIconEditor(page);
  await drawNew(page, 32);
  const S = 32;
  check('新しい絵の［色］タブ：「まだ色がありません」が横に読める（幅が 100px 以上）', (await page.locator('.paint-used > span').evaluate((e) => e.getBoundingClientRect().width)) > 100);
  await page.screenshot({ path: `${SHOTS}/50-guide-768.png` });
  await click(page, S, 3, 3);
  check('最初に描いたら、初回の手引きが閉じる', (await page.locator('.paint-guide').count()) === 0);
  // 選択を矢印で動かし、Ctrl+D、Space だけを押して離す：中央 (16,16) に点が付かない
  await page.keyboard.press('m');
  await drag(page, S, [[2, 2], [4, 4]]);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Control+d');
  await page.keyboard.press('p');
  await page.keyboard.press(' ');
  // 矢印でカーソルを出してから、Space を押したまま数字キー（拡大）：離しても描かない
  await page.keyboard.press('Control+ArrowLeft');
  await page.keyboard.down(' ');
  await page.keyboard.press('1');
  await page.keyboard.up(' ');
  await page.keyboard.down(' ');
  await page.keyboard.press('b');
  await page.keyboard.up(' ');
  await page.keyboard.press('p');
  // Shift+Space：前の点から直線（カーソルを 15,20 → 19,20 へ。中央 (16,16) とは別の行）
  for (let i = 0; i < 4; i++) await page.keyboard.press('Control+ArrowDown');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Control+ArrowRight');
  await page.keyboard.press('Control+ArrowRight');
  await page.keyboard.press('Control+ArrowRight');
  await page.keyboard.press('Control+ArrowRight');
  await page.keyboard.down('Shift');
  await page.keyboard.press(' ');
  await page.keyboard.up('Shift');
  await page.locator('#paint-tab-adjust').click();
  await page.screenshot({ path: `${SHOTS}/51-adjust-768.png` });
  const fit = await page.evaluate(() => { const b = document.querySelector('.paint-tabbody'); return { scroll: b.scrollHeight, client: b.clientHeight }; });
  console.log(`      選択範囲の色タブ（768）：中身 ${fit.scroll}px／表示 ${fit.client}px`);
  await finishPaint(page);
  await apply(page);
  const out = await storedPixels(page);
  check('Space だけを離しても、中央（16,16）に点が付かない（選択を矢印で動かしたあと・カーソルを出していない）', rgbaAt(out, 16, 16)[3] === 0 && rgbaAt(out, 16, 15)[3] === 0);
  check('選択を矢印で動かした結果（(4,3) に赤…前景色の灰）が残り、(3,3) は空', rgbaAt(out, 4, 3)[3] === 255 && rgbaAt(out, 3, 3)[3] === 0);
  const line = [15, 16, 17, 18, 19].map((x) => rgbaAt(out, x, 20)[3] === 255);
  check('Shift+Space で前の点（15,20）からカーソル（19,20）まで直線が引かれる', line.every(Boolean), String(line));
  check('Space を押したまま数字キー・ツールのキーを使っても、離したときに描かない（描かれるのは 15,20 の 1 点と直線だけ）', rgbaAt(out, 20, 20)[3] === 0 && rgbaAt(out, 15, 19)[3] === 0 && rgbaAt(out, 15, 21)[3] === 0);
  await ctx.close();
}

// ---------------------------------------------------------------------------------------------
console.log('== 13. キーボードのカーソルを一度使ったあとの Space（状態の遷移）');
{
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, colorScheme: 'light' });
  await ctx.addInitScript(() => { localStorage.setItem('sash.paint.guide', '1'); window.__mod = (name) => import(performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('/src/' + name)) ?? '/src/' + name); });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { console.log('PAGEERROR', e.message); failures++; });
  await page.goto(`${BASE}/?sample`);
  await page.waitForTimeout(2200);
  await openIconEditor(page);
  await drawNew(page, 32);
  const S = 32;
  await page.locator('.paint-stage').focus();
  // 先にキーボードのカーソルを使う：← → Space で (15,16) に点 → Ctrl+Z
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press(' ');
  await page.keyboard.press('Control+z');
  // マウスで線 → 四角形選択で (19,19)-(24,24) → ↓ 2 回 → 鉛筆に替えて Ctrl+D → Space だけ
  await drag(page, S, [[2, 2], [6, 2]]);
  await page.keyboard.press('m');
  await drag(page, S, [[19, 19], [24, 24]]);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Control+d');
  await page.keyboard.press('p');
  await page.keyboard.press(' ');
  // ツールを替えたあとの Space も、描かない
  await page.keyboard.press('Control+ArrowLeft');
  await page.keyboard.press('b');
  await page.keyboard.press(' ');
  await page.screenshot({ path: `${SHOTS}/52-cursor-state.png` });
  await finishPaint(page);
  await apply(page);
  const out = await storedPixels(page);
  check('カーソルを使ったあと、マウスで描き・選択して矢印で動かし・Ctrl+D のあとの Space で、古いカーソル位置 (15,16) に点が付かない', rgbaAt(out, 15, 16)[3] === 0 && rgbaAt(out, 14, 16)[3] === 0);
  check('ツールを替えたあとの Space でも、描かない', rgbaAt(out, 14, 16)[3] === 0 && rgbaAt(out, 14, 15)[3] === 0);
  check('マウスで引いた線 (2..6,2) は残っている', [2, 3, 4, 5, 6].every((x) => rgbaAt(out, x, 2)[3] === 255));
  await ctx.close();
}

// ---------------------------------------------------------------------------------------------
console.log('== 14. キーボードのカーソルは 1 つの状態：見えないカーソルでは描かない・画面のカーソルと一致');
{
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, colorScheme: 'light' });
  await ctx.addInitScript(() => { localStorage.setItem('sash.paint.guide', '1'); window.__mod = (name) => import(performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('/src/' + name)) ?? '/src/' + name); });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { console.log('PAGEERROR', e.message); failures++; });
  await page.goto(`${BASE}/?sample`);
  await page.waitForTimeout(2200);
  await openIconEditor(page);
  await drawNew(page, 32);
  const S = 32;
  const cur = () => page.locator('.paint-stage').getAttribute('data-cursor');
  await page.locator('.paint-stage').focus();
  await page.keyboard.press('ArrowLeft');
  check('矢印でカーソルが出る（画面のカーソルの位置 15,16）', (await cur()) === '15,16', String(await cur()));
  await page.keyboard.press(' ');
  await page.keyboard.press('Control+z');
  check('元に戻すで、カーソルが消える（画面とも一致）', (await cur()) === '');
  await drag(page, S, [[3, 8], [5, 8]]);
  check('マウスで描くと、カーソルは消えたまま', (await cur()) === '');
  await page.keyboard.press('Enter');
  check('カーソルが出ていないときの Enter は、カーソルを出すだけ（前回の位置 15,16）', (await cur()) === '15,16', String(await cur()));
  // 空の Ctrl+Z（履歴がなくなるまで戻す）でも、カーソルが消える
  for (let i = 0; i < 4; i++) await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+ArrowRight');
  await page.keyboard.press('Control+z');
  check('履歴が空の Ctrl+Z でも、カーソルが画面から消える', (await cur()) === '');
  // 塗りつぶし：カーソルを出す → Enter で塗る → カーソルは出たまま
  await page.keyboard.press('g');
  await page.keyboard.press('Control+ArrowLeft');
  const before = await cur();
  await page.keyboard.press('Enter');
  check('塗りつぶしをキーボードで使っても、カーソルは出たまま（位置も同じ）', (await cur()) === before && before !== '', String(before));
  // 選択をマウスで作り、Enter：選択は消えない
  await page.keyboard.press('Control+z');
  await page.keyboard.press('m');
  await drag(page, S, [[2, 2], [5, 5]]);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Control+d');
  await page.keyboard.press('p');
  await finishPaint(page);
  await apply(page);
  const out = await storedPixels(page);
  check('見えない位置 (15,16) には、何も描かれていない', rgbaAt(out, 15, 16)[3] === 0 && rgbaAt(out, 14, 16)[3] === 0);
  await ctx.close();
}

// ---------------------------------------------------------------------------------------------
console.log('== 15. Space を押したままの矢印・画面の外のカーソル・大きさを変えたあとのカーソル');
{
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, colorScheme: 'light' });
  await ctx.addInitScript(() => { localStorage.setItem('sash.paint.guide', '1'); window.__mod = (name) => import(performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('/src/' + name)) ?? '/src/' + name); });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { console.log('PAGEERROR', e.message); failures++; });
  await page.goto(`${BASE}/?sample`);
  await page.waitForTimeout(2200);
  await openIconEditor(page);
  await drawNew(page, 32);
  const stage = page.locator('.paint-stage');
  const cur = () => stage.getAttribute('data-cursor');
  const vis = () => stage.getAttribute('data-cursor-visible');
  await stage.focus();
  // カーソルが出ていない状態で、Space を押したまま → → →：描かない（カーソルが出るだけ）
  await page.keyboard.down(' ');
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.up(' ');
  check('カーソルが出ていない Space＋矢印では、描かない（Enter と同じ）', await page.locator('.paint-undo').isDisabled() && (await cur()) !== '');
  // 32 倍に拡大して、カーソルを (0,0) まで動かす：表示がカーソルに追随して、見えている
  await page.locator('.paint-zoom').selectOption('32');
  for (let i = 0; i < 5; i++) await page.keyboard.press('Control+Shift+ArrowLeft');
  for (let i = 0; i < 5; i++) await page.keyboard.press('Control+Shift+ArrowUp');
  check('32 倍で (0,0) まで動かしても、カーソルは表示の範囲内', (await cur()) === '0,0' && (await vis()) === 'true', `${await cur()} ${await vis()}`);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  check('見えているカーソルの位置 (0,0) に描かれる（Enter 2 回目）', !(await page.locator('.paint-undo').isDisabled()));
  // ホイールでパンして、カーソルが画面の外へ出た：Space では描かず、表示をカーソルへ寄せるだけ
  await stage.hover();
  await page.mouse.wheel(0, 3000);
  await page.keyboard.press('Control+ArrowRight');
  await page.keyboard.press('Control+ArrowLeft');
  await stage.hover();
  await page.mouse.wheel(0, 3000);
  await page.mouse.wheel(0, 3000);
  await page.keyboard.press('Control+ArrowRight');
  await page.keyboard.press('Control+ArrowLeft'); // カーソルを出す（位置は表示内に寄る）
  await stage.hover();
  await page.mouse.wheel(0, 3000);
  await page.mouse.wheel(0, 3000);
  // hover でカーソルが消えるので、出し直してからパンで外へ
  await stage.focus();
  await page.keyboard.press('Control+ArrowRight');
  await page.evaluate(() => document.querySelector('.paint-stage').dispatchEvent(new WheelEvent('wheel', { deltaY: 3000, bubbles: true, cancelable: true })));
  const away = await vis();
  check('パンで、カーソルが画面の外へ出る（検査の前提）', away === 'false', String(away));
  await page.keyboard.press(' ');
  check('画面の外のカーソルでの Space は、描かず、表示をカーソルへ寄せる', (await vis()) === 'true');
  await page.keyboard.press('Control+z');
  check('描かれたのは、最初の 1 回だけ（元に戻すで履歴が空になる）', await page.locator('.paint-undo').isDisabled());
  // 大きさを変える（32 → 64）：カーソルは消え、次に出す位置は中央
  await page.keyboard.press('Control+ArrowLeft');
  await page.locator('#paint-tab-image').click();
  await page.locator('.paint-image select[aria-label="キャンバスの大きさ"]').selectOption('64');
  await page.locator('.paint-image button:has-text("大きさを変える"), .paint-image button:has-text("Resize")').click();
  await page.waitForTimeout(200);
  check('大きさを変えると、カーソルが消える', (await cur()) === '');
  await stage.focus();
  await page.keyboard.press(' ');
  check('次に出すカーソルは、新しい絵の中央（32,32）', (await cur()) === '32,32', String(await cur()));
  await ctx.close();
}


}

// ---------------------------------------------------------------------------------------------
// 0.4.1：設定済みのアイコンの編集・塗り絵・太さ・なめらかさ・ライブラリの空の扱い
// ページの中で app と model を使って文を実行する（文字列の評価は CDP 経由なので、ページの CSP に止められない）
const storeOf = (page, src, arg = null) => page.evaluate(`(async () => { const { app } = await window.__mod('app.ts'); const model = await window.__mod('model.ts'); const arg = ${JSON.stringify(arg)}; ${src} })()`);

/** サンプルのブックで、画像を使っているボタンを選ぶ。 */
async function selectImageButton(page) {
  // サンプルには埋め込み画像がないので、開き直したブックと同じ状態（edit なしの PNG だけ）で 32×32 の画像を 1 つ付ける
  await storeOf(page, `
    if (!model.allElements(app.store.doc).some((e) => e.getAttribute('image'))) {
      const c = document.createElement('canvas'); c.width = c.height = 32;
      const x = c.getContext('2d'); x.fillStyle = '#2255cc'; x.fillRect(6, 6, 20, 20); x.fillStyle = '#ffcc00'; x.fillRect(12, 12, 8, 8);
      const el = model.allElements(app.store.doc).find((e) => e.getAttribute('id') === 'btnSummary');
      app.store.addImageAndApply({ id: 'img_seed', dataUrl: c.toDataURL('image/png'), isNew: false }, (doc) => { const t = model.elementAt(doc, model.pathOf(el)); t.removeAttribute('imageMso'); t.setAttribute('image', 'img_seed'); return undefined; }, 'seed');
    }`);
  return storeOf(page, `
    const els = model.allElements(app.store.doc).filter((e) => e.getAttribute('image'));
    app.store.select(model.pathOf(els[0]), 'canvas');
    return { id: els[0].getAttribute('id'), image: els[0].getAttribute('image'), n: els.length };`);
}

if (!ONLY_NEW) {
console.log('== 16. 設定済みの埋め込み画像を、あとから描いて編集する（ブックを開き直した状態＝edit なし）');
{
  const page = await newPage();
  const sel = await selectImageButton(page);
  console.log('     ', JSON.stringify(sel));
  const noEdit = await storeOf(page, `return app.store.images.get('${sel.image}').edit === undefined;`);
  check('サンプルの埋め込み画像には edit が無い（開き直した状態と同じ）', noEdit);
  await page.waitForTimeout(300);
  check('インスペクタに［描いて編集…］と見本のボタンが出る', (await page.locator('[data-act="paint-edit"]').count()) === 1 && (await page.locator('[data-act="paint-edit-thumb"]').count()) === 1);
  check('edit が無いので［加工し直す］は出ない', (await page.locator('.insp-image button:has-text("加工し直す")').count()) === 0);
  await page.screenshot({ path: `${SHOTS}/16-inspector-edit-button.png` });
  const before = await storedPixels(page, sel.image);
  const imagesBefore = await storeOf(page, 'return app.store.images.size;');
  const size = before.width;
  console.log(`      元の画像：${before.width}×${before.height}`);
  await page.click('[data-act="paint-edit"]');
  await page.waitForTimeout(400);
  // 16/32/64 でなければ「サイズが変わります」の確認が出る
  if (![16, 32, 64].includes(size) || before.width !== before.height) {
    const title = await topModal(page).locator('h2, .modal-title, header').first().textContent();
    check('サイズ違いの画像では「サイズが変わります」を確認する', /サイズが変わります/.test(title ?? ''), title ?? '');
    await page.screenshot({ path: `${SHOTS}/17-resize-confirm.png` });
    await topModal(page).locator('footer button.primary').click();
    await page.waitForTimeout(500);
  }
  await page.waitForSelector('.paint-canvas');
  const canvas = Number((await page.locator('.paint-info').textContent()).match(/キャンバス (\d+)/)?.[1]);
  check('ペイント画面が、今の画像を下絵に開く（絵が空ではない）', await page.evaluate(() => document.querySelectorAll('.paint-used-swatch').length > 0));
  await setPrimary(page, '#ff00ff');
  await page.keyboard.press('p');
  await click(page, canvas, 0, 0);
  await page.screenshot({ path: `${SHOTS}/18-paint-embedded.png` });
  await finishPaint(page);
  // 使っている要素が 1 つなら、確認なしで上書きされる
  const after = await storedPixels(page, sel.image);
  check('同じ画像 id が上書きされ、左上が描いた色になる', after !== null && same(rgbaAt(after, 0, 0), [255, 0, 255, 255]), JSON.stringify(after && rgbaAt(after, 0, 0)));
  check('画像の数は増えない（上書き）', (await storeOf(page, 'return app.store.images.size;')) === imagesBefore, `${imagesBefore}`);
  check('上書きした画像は、保存で書き込む対象になる（pendingImageChanges に入る）', await storeOf(page, `return app.store.pendingImageChanges().add.some((i) => i.id === '${sel.image}');`));
  check('上書きした画像に、描いた絵の edit（paint 印）が付く', (await storedPixels(page, sel.image)).options?.paint?.v === 1);
  await storeOf(page, 'app.store.undo();');
  const undone = await storedPixels(page, sel.image);
  check('元に戻す 1 回で、前の絵に戻る', same(rgbaAt(undone, 0, 0), rgbaAt(before, 0, 0)));

  // 同じ画像を 2 つの要素が使う：数を見せて、上書きか別名を選ばせる
  const two = await storeOf(page, `
    const els = model.allElements(app.store.doc).filter((e) => e.localName === 'button' && !e.getAttribute('image'));
    const other = els[0];
    const sel = model.allElements(app.store.doc).find((e) => e.getAttribute('image'));
    const id = sel.getAttribute('image');
    app.store.edit('other', (doc) => { model.elementAt(doc, model.pathOf(other)).setAttribute('image', id); return undefined; }, 'test');
    app.store.select(model.pathOf(model.allElements(app.store.doc).find((e) => e === sel || e.getAttribute('id') === sel.getAttribute('id'))), 'canvas');
    return { id, otherId: other.getAttribute('id'), n: model.allElements(app.store.doc).filter((e) => e.getAttribute('image') === id).length };`);
  check('2 個の要素が同じ画像を使う状態を作れた', two.n >= 2, JSON.stringify(two));
  await page.waitForTimeout(300);
  await page.click('[data-act="paint-edit"]');
  await page.waitForTimeout(400);
  if (await page.locator('.modal-backdrop').count() > 1 && !(await page.locator('.paint-canvas').count())) await topModal(page).locator('footer button.primary').click();
  await page.waitForSelector('.paint-canvas');
  await setPrimary(page, '#00ffff');
  await page.keyboard.press('p');
  await click(page, canvas, 1, 1);
  await topModal(page).locator('footer button.primary').click();
  await page.waitForTimeout(500);
  const dlg = await topModal(page).textContent();
  check('使用箇所数の確認が出る（「N 個の要素が使っています」）', new RegExp(`${two.n} 個の要素が使っています`).test(dlg ?? ''), (dlg ?? '').slice(0, 120));
  await page.screenshot({ path: `${SHOTS}/19-usage-confirm.png` });
  // 戻る：ペイント画面が残る
  await topModal(page).locator('footer button:has-text("戻る")').click();
  await page.waitForTimeout(400);
  check('［戻る］では、ペイント画面が開いたまま、描いた絵が残る', (await page.locator('.paint-canvas').count()) === 1 && !(await page.locator('.paint-undo').isDisabled()));
  // 別の名前で保存
  await topModal(page).locator('footer button.primary').click();
  await page.waitForTimeout(500);
  await topModal(page).locator('footer button:has-text("別の名前")').click();
  await page.waitForTimeout(500);
  const copied = await storeOf(page, `
    const a = model.allElements(app.store.doc).find((e) => e.getAttribute('id') === '${sel.id}');
    const b = model.allElements(app.store.doc).find((e) => e.getAttribute('id') === '${two.otherId}');
    return { a: a.getAttribute('image'), b: b.getAttribute('image'), n: app.store.images.size };`);
  check('別の名前で保存：選んだ要素だけ新しい画像に付け替わり、もう一方は元の画像のまま', copied.a !== two.id && copied.b === two.id, JSON.stringify(copied));
  const orig = await storedPixels(page, two.id);
  check('元の画像は変わらない', same(rgbaAt(orig, 1, 1), rgbaAt(before, 1, 1)));
  await storeOf(page, 'app.store.undo();');
  const afterUndo = await storeOf(page, `return model.allElements(app.store.doc).find((e) => e.getAttribute('id') === '${sel.id}').getAttribute('image');`);
  check('元に戻す 1 回で、付け替えも新しい画像の追加も戻る', afterUndo === two.id && (await storeOf(page, 'return app.store.images.size;')) === copied.n - 1);
  // 上書き（2 個すべて）
  await page.click('[data-act="paint-edit"]');
  await page.waitForTimeout(400);
  if (!(await page.locator('.paint-canvas').count())) await topModal(page).locator('footer button.primary').click();
  await page.waitForSelector('.paint-canvas');
  await page.keyboard.press('p');
  await click(page, canvas, 2, 2);
  await topModal(page).locator('footer button.primary').click();
  await page.waitForTimeout(500);
  await topModal(page).locator('footer button.danger').click();
  await page.waitForTimeout(500);
  const ow = await storedPixels(page, two.id);
  check('上書き（N 個すべて）：同じ id の画像が変わる', !same(rgbaAt(ow, 2, 2), rgbaAt(before, 2, 2)));
  await page.close();
}

console.log('== 17. サイズ違い（24px）の画像・imageMso の取り込み・下部パネルと右クリック');
{
  const page = await newPage();
  await selectImageButton(page);
  // 24×24 の画像（赤い四角と透明な縁）を作って、ボタンに付ける
  await storeOf(page, `
    const c = document.createElement('canvas'); c.width = c.height = 24;
    const x = c.getContext('2d'); x.fillStyle = '#c00'; x.fillRect(4, 4, 16, 16);
    const url = c.toDataURL('image/png');
    const el = model.allElements(app.store.doc).find((e) => e.getAttribute('image'));
    app.store.addImageAndApply({ id: 'img_odd24', dataUrl: url, isNew: true }, (doc) => { model.elementAt(doc, model.pathOf(el)).setAttribute('image', 'img_odd24'); return undefined; });
    app.store.select(model.pathOf(el), 'canvas');`);
  await page.waitForTimeout(300);
  await page.click('[data-act="paint-edit-thumb"]');
  await page.waitForTimeout(400);
  const title = await topModal(page).locator('header, h2, .modal-title').first().textContent();
  check('24px の画像：「サイズが変わります（元 24 px → 32 px）」', /元 24 px → 32 px/.test(title ?? ''), title ?? '');
  await page.screenshot({ path: `${SHOTS}/20-size-24.png` });
  await topModal(page).locator('footer button.primary').click();
  await page.waitForSelector('.paint-canvas');
  await page.waitForTimeout(300);
  const info = await page.locator('.paint-info').textContent();
  check('32 のキャンバスで開く', /キャンバス 32/.test(info ?? ''), info ?? '');
  const corner = await page.evaluate(() => {
    const px = document.querySelector('.paint-hint'); return px?.textContent?.length ?? 0;
  });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  check('描かずに Esc：変更がないので確認なしで閉じる', (await page.locator('.paint-canvas').count()) === 0);
  // 右クリックメニュー
  const box = await page.locator('.rb-ctl.rb-button').first().boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });
  await page.waitForTimeout(300);
  check('右クリックメニューに「アイコンを編集…」がある', (await page.locator('.ctx-item:has-text("アイコンを編集")').count()) > 0 || (await page.locator('[role=menuitem]:has-text("アイコンを編集")').count()) > 0);
  await page.screenshot({ path: `${SHOTS}/21-context-menu.png` });
  await page.keyboard.press('Escape');
  // 下部パネル
  if (!(await page.locator('#bottom-tabs').isVisible())) await page.locator('[data-splitter="bottom"]').click();
  await page.waitForTimeout(300);
  await page.locator('#bottom-tabs button:has-text("アイコン")').click();
  await page.waitForTimeout(300);
  check('下部パネルの各行に［描いて編集…］がある', (await page.locator('.image-row [data-act="paint-edit"]').count()) > 0);
  await page.screenshot({ path: `${SHOTS}/22-bottom-images.png` });
  await page.locator('.image-row [data-act="paint-edit"]').first().click();
  await page.waitForTimeout(500);
  if (!(await page.locator('.paint-canvas').count())) await topModal(page).locator('footer button.primary').click();
  check('下部パネルから、ペイント画面が開く', (await page.locator('.paint-canvas').count()) === 1);
  await page.keyboard.press('Escape');
  // メニュー［ツール］とコマンドパレット
  await page.locator('.menubar button, .menu-title, [role=menubar] *').filter({ hasText: /ツール|Tools/ }).first().click();
  await page.waitForTimeout(250);
  check('メニュー［ツール］に「アイコンを編集…」がある', (await page.locator('text=/アイコンを編集…/').count()) > 0);
  await page.screenshot({ path: `${SHOTS}/23-tools-menu.png` });
  await page.keyboard.press('Escape');
  await page.close();
}

console.log('== 18. 塗り絵（透明を守る）');
{
  const page = await newPage();
  await openIconEditor(page);
  await drawNew(page, 16);
  const S = 16;
  await setPrimary(page, '#ff0000');
  await drag(page, S, [[2, 2], [5, 2]]);
  const lockBtn = page.locator('.paint-lock');
  check('［透明を守る］は初め切れている（aria-pressed=false）', (await lockBtn.getAttribute('aria-pressed')) === 'false');
  await page.keyboard.press('/');
  check('／ キーで入る（aria-pressed=true）', (await lockBtn.getAttribute('aria-pressed')) === 'true');
  await setPrimary(page, '#00ff00');
  await page.keyboard.press('p');
  await drag(page, S, [[0, 2], [8, 2]]);
  await drag(page, S, [[0, 4], [8, 4]]);
  await page.screenshot({ path: `${SHOTS}/24-lock-on.png` });
  await finishPaint(page);
  await apply(page);
  const out = await storedPixels(page);
  const px = out.width === 16 ? out : null;
  const at = (x, y) => { const k = out.width / 16; return rgbaAt(out, x * k, y * k); };
  check('色のある画素は、色が変わった（赤→緑）', same(at(2, 2), GREEN) && same(at(5, 2), GREEN), `${at(2, 2)} ${at(5, 2)}`);
  check('透明な画素には、色がつかない', at(0, 2)[3] === 0 && at(7, 2)[3] === 0 && at(3, 4)[3] === 0, `${at(0, 2)} ${at(7, 2)} ${at(3, 4)}`);
  await page.close();
}

console.log('== 19. 太さ（プリセット・ステッパー・見本・Shift+[ ]）と、なめらかさの段階');
{
  const page = await newPage();
  await openIconEditor(page);
  await drawNew(page, 32);
  const pressed = () => page.locator('.paint-presets:visible .paint-preset[aria-pressed="true"]').first().getAttribute('data-size');
  const presets = await page.locator('.paint-presets:visible .paint-preset').allTextContents();
  check('32px の鉛筆：太さのボタン 1・2・3・4・6・8・12・16', presets.join(',') === '1,2,3,4,6,8,12,16', presets.join(','));
  check('初めは太さ 1 が押されている', (await pressed()) === '1');
  const sampleBefore = await page.evaluate(() => { const c = document.querySelector('.paint-sample:not([hidden])'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++; return n; });
  await page.locator('.paint-presets:visible .paint-preset[data-size="4"]').first().click();
  check('［4］を押すと太さ 4（aria-pressed）', (await pressed()) === '4');
  const sampleAfter = await page.evaluate(() => { const c = document.querySelector('.paint-sample'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++; return n; });
  check('見本が太くなる（画素が増える）', sampleAfter > sampleBefore, `${sampleBefore}→${sampleAfter}`);
  await page.locator('.paint-size:visible .paint-step').nth(1).click();
  check('＋ で 5', (await page.locator('.paint-size:visible .paint-size-num').first().inputValue()) === '5');
  await page.locator('.paint-stage').focus();
  await page.keyboard.press('Shift+]');
  check('Shift+] で、よく使う太さの次（5→6）', (await page.locator('.paint-size:visible .paint-size-num').first().inputValue()) === '6');
  await page.keyboard.press('Shift+[');
  check('Shift+[ で、前（6→4）', (await page.locator('.paint-size:visible .paint-size-num').first().inputValue()) === '4');
  await page.locator('.paint-size:visible .paint-size-num').first().fill('9');
  check('数値の欄に入れると、スライダーも 9', (await page.locator('.paint-size:visible input[type=range]').first().inputValue()) === '9');
  await page.screenshot({ path: `${SHOTS}/25-size-controls.png` });
  // ブラシ：なめらかさ
  await page.locator('.paint-stage').focus();
  await page.keyboard.press('b');
  const smooth = page.locator('.paint-smooth:visible .paint-smooth-btn');
  check('なめらかさは なし・弱・中・強 の 4 段階', (await smooth.allTextContents()).join(',') === 'なし,弱,中,強');
  check('既定は「なし」', (await smooth.nth(0).getAttribute('aria-pressed')) === 'true');
  await smooth.nth(3).click();
  check('「強」を選ぶと aria-pressed', (await smooth.nth(3).getAttribute('aria-pressed')) === 'true' && (await smooth.nth(0).getAttribute('aria-pressed')) === 'false');
  await setPrimary(page, '#ff0000');
  await page.keyboard.press('b');
  await drag(page, 32, [[8, 16], [24, 16]]);
  await page.screenshot({ path: `${SHOTS}/26-smooth-strong.png` });
  await finishPaint(page);
  await apply(page);
  const out = await storedPixels(page);
  const partial = (() => { let n = 0; for (let i = 3; i < out.data.length; i += 4) if (out.data[i] > 0 && out.data[i] < 255) n++; return n; })();
  check('「強」で描くと、縁に半透明の画素ができる', partial > 0, String(partial));
  // 次回も覚える
  await openIconEditor(page);
  await drawNew(page, 32);
  await page.keyboard.press('b');
  check('選んだ段階を次回も覚えている（強）', (await page.locator('.paint-smooth:visible .paint-smooth-btn').nth(3).getAttribute('aria-pressed')) === 'true');
  await page.close();
}

console.log('== 20. ライブラリが空のときは、ライブラリから選ぶボタンを押せない');
{
  const page = await newPage();
  await selectImageButton(page);
  await page.waitForTimeout(500);
  const btn = page.locator('.insp-image button:has-text("ライブラリ")');
  check('0 件：インスペクタの［ライブラリ］が無効（disabled・aria-disabled・理由の title）', (await btn.isDisabled()) && (await btn.getAttribute('aria-disabled')) === 'true' && /まだありません/.test((await btn.getAttribute('title')) ?? ''));
  await page.screenshot({ path: `${SHOTS}/27-library-empty.png` });
  // 1 件保存すると有効になる
  await page.evaluate(async () => {
    const { invoke } = await window.__mod('bridge.ts');
    const lib = await window.__mod('libraryCount.ts');
    await invoke('library.save', { name: 'x', tags: [], png: 'iVBORw0KGgo=' });
    lib.adjustLibraryCount(1);
  });
  await page.waitForTimeout(400);
  check('保存で 0→1：有効になる', !(await btn.isDisabled()));
  await page.evaluate(async () => {
    const { invoke } = await window.__mod('bridge.ts');
    const lib = await window.__mod('libraryCount.ts');
    await invoke('library.delete', { id: 'x' });
    lib.adjustLibraryCount(-1);
  });
  await page.waitForTimeout(400);
  check('削除で 1→0：無効になる', await btn.isDisabled());
  // 管理の入口は 0 件でも開ける
  await page.locator('.menubar button, .menu-title, [role=menubar] *').filter({ hasText: /ツール|Tools/ }).first().click();
  await page.waitForTimeout(250);
  const libItem = page.locator('[role=menuitem]:has-text("アイコンライブラリ"), .menu-item:has-text("アイコンライブラリ")').first();
  check('メニュー［アイコンライブラリ…］（管理）は、0 件でも押せる', !(await libItem.isDisabled().catch(() => false)));
  await page.keyboard.press('Escape');
  await page.close();
  // 取得に失敗するとき（共有フォルダにつながらない）は有効のまま
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 700 } });
  const p2 = await ctx.newPage();
  await p2.addInitScript(() => { window.__mod = (name) => import(performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('/src/' + name)) ?? '/src/' + name); });
  await p2.goto(`${BASE}/?sample&libraryError`);
  await p2.waitForTimeout(2200);
  await selectImageButton(p2);
  await p2.waitForTimeout(600);
  check('取得に失敗：無効にしない（有効のまま）', !(await p2.locator('.insp-image button:has-text("ライブラリ")').isDisabled()));
  await ctx.close();
}


console.log('== 22. ライブラリの空の扱いを、実際の保存・削除の操作で確かめる（アイコンエディタの［ライブラリにも保存］とライブラリの削除）');
{
  const page = await newPage();
  await selectImageButton(page);
  await page.waitForTimeout(500);
  const inspBtn = page.locator('.insp-image button:has-text("ライブラリ")');
  check('0 件：インスペクタの［ライブラリ］は無効', await inspBtn.isDisabled());
  await page.locator('.insp-image button:has-text("新しく作る")').click();
  await page.waitForTimeout(500);
  const edBtn = page.locator('.icon-sources button:has-text("ライブラリ")');
  check('0 件：アイコンエディタの［ライブラリ］も無効（理由つき）', (await edBtn.isDisabled()) && /まだありません/.test((await edBtn.getAttribute('title')) ?? ''));
  await page.click('.icon-draw-new');
  await page.waitForTimeout(250);
  await topModal(page).locator('footer button:has-text("16 × 16")').click();
  await page.waitForSelector('.paint-canvas');
  await setPrimary(page, '#ff0000');
  await drag(page, 16, [[2, 2], [10, 2]]);
  await finishPaint(page);
  await page.locator('.icon-options input[type=checkbox]').last().check();
  await apply(page);
  await page.waitForTimeout(600);
  await selectImageButton(page);
  await page.waitForTimeout(300);
  check('［ライブラリにも保存］で 1 件になると、インスペクタの［ライブラリ］が有効になる', !(await page.locator('.insp-image button:has-text("ライブラリ")').isDisabled()));
  // ライブラリを開いて削除する
  await page.locator('.menubar button, .menu-title, [role=menubar] *').filter({ hasText: /ツール|Tools/ }).first().click();
  await page.waitForTimeout(250);
  await page.locator('text=/アイコンライブラリ…/').first().click();
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${SHOTS}/28-library-one.png` });
  await topModal(page).locator('.library-grid .library-item').first().hover();
  await topModal(page).locator('.library-item button[title="削除"], .library-grid button[title="削除"]').first().click();
  await page.waitForTimeout(300);
  await topModal(page).locator('footer button.primary').click();
  await page.waitForTimeout(600);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  await selectImageButton(page);
  await page.waitForTimeout(300);
  check('ライブラリの画面で削除して 0 件になると、［ライブラリ］が無効になる', await page.locator('.insp-image button:has-text("ライブラリ")').isDisabled());
  await page.screenshot({ path: `${SHOTS}/29-library-after-delete.png` });
  await page.close();
}


console.log('== 23. 見直し対応：構文エラー中・何も描かずに完了・出力の表示・ライブラリの a11y');
{
  const page = await newPage();
  const sel = await selectImageButton(page);
  await page.waitForTimeout(300);
  const dataUrl0 = await storeOf(page, `return app.store.images.get('${sel.image}').dataUrl;`);
  // 何も描かずに［完了］：画像は作り直されず、履歴も増えない
  const undo0 = await storeOf(page, 'return app.store.undoLabel ?? null;');
  await page.click('[data-act="paint-edit"]');
  await page.waitForSelector('.paint-canvas');
  const info = await page.locator('.paint-info').textContent();
  check('埋め込み画像の編集では「出力」を出さない（キャンバスの大きさだけ）', /キャンバス 32 × 32$/.test((info ?? '').trim()), info ?? '');
  await finishPaint(page);
  check('何も描かずに完了：閉じるだけで、画像は変わらない', (await page.locator('.paint-canvas').count()) === 0 && (await storeOf(page, `return app.store.images.get('${sel.image}').dataUrl;`)) === dataUrl0);
  check('何も描かずに完了：履歴が増えない', (await storeOf(page, 'return app.store.undoLabel ?? null;')) === undo0);
  // 構文エラー中：入口は断られ、開いたあとに壊れた場合は、画面を残す
  await page.click('[data-act="paint-edit"]');
  await page.waitForSelector('.paint-canvas');
  await setPrimary(page, '#ff00ff');
  await page.keyboard.press('p');
  await click(page, 32, 0, 0);
  await storeOf(page, `app.store.setText(new XMLSerializer().serializeToString(app.store.doc) + '<broken');`);
  await page.waitForTimeout(300);
  await topModal(page).locator('footer button.primary').click();
  await page.waitForTimeout(500);
  check('構文エラー中の［完了］：ペイント画面が残り、描いた絵も残る', (await page.locator('.paint-canvas').count()) === 1 && !(await page.locator('.paint-undo').isDisabled()));
  check('構文エラー中の［完了］：画像は変わっていない', (await storeOf(page, `return app.store.images.get('${sel.image}').dataUrl;`)) === dataUrl0);
  await page.screenshot({ path: `${SHOTS}/31-syntax-error-kept.png` });
  // 構文エラーを直すと、同じ絵を完了できる
  await storeOf(page, `app.store.setText(new XMLSerializer().serializeToString(app.store.doc).replace('<broken', ''));`);
  await page.waitForTimeout(300);
  await finishPaint(page);
  await page.waitForTimeout(300);
  const fixed = await storeOf(page, `return { err: !!app.store.syncError, same: app.store.images.get('${sel.image}').dataUrl === '${dataUrl0}' };`);
  check('構文エラーを直して完了すると、画像が上書きされる', !fixed.err && !fixed.same, JSON.stringify(fixed));
  await page.close();
}
{
  // 0 件のライブラリ：フォーカスでき、押すと理由が出て、ライブラリは開かない
  const page = await newPage();
  await selectImageButton(page);
  await page.waitForTimeout(500);
  const btn = page.locator('.insp-image button:has-text("ライブラリ")');
  check('0 件：ネイティブの disabled ではなく aria-disabled（フォーカスできる）', (await btn.evaluate((b) => !b.disabled && b.getAttribute('aria-disabled') === 'true')));
  await btn.focus();
  check('フォーカスが届く', await btn.evaluate((b) => document.activeElement === b));
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  check('押すと理由が通知され、ライブラリは開かない', (await page.locator('.library-grid, .library-empty').count()) === 0 && (await page.locator('text=/ライブラリにアイコンがまだありません/').count()) > 0);
  await page.screenshot({ path: `${SHOTS}/32-library-empty-toast.png` });
  await page.close();
}

console.log('== 21. 見た目（ダーク・英語・1366×768・700）');
{
  for (const o of [{ dark: true, height: 768, size: 32 }, { en: true, height: 700, size: 32 }, { height: 700, size: 32 }, { en: true, height: 700, size: 64 }, { height: 700, size: 64 }, { en: true, height: 700, size: 16 }, { height: 700, size: 16 }]) {
    const page = await newPage(o);
    await openIconEditor(page);
    await drawNew(page, o.size);
    await page.keyboard.press('b');
    const m = await page.evaluate(() => {
      const modal = document.querySelector('.modal.size-xl').getBoundingClientRect();
      const footer = document.querySelector('.modal.size-xl footer').getBoundingClientRect();
      const stage = document.querySelector('.paint-stage').getBoundingClientRect();
      return { modal: [Math.round(modal.width), Math.round(modal.height)], stageH: Math.round(stage.height), footerBelow: footer.top >= stage.bottom, within: modal.bottom <= innerHeight + 1, hScroll: document.querySelector('.paint-editor').scrollWidth > document.querySelector('.paint-editor').clientWidth + 1 };
    });
    m.side = await page.evaluate(() => { const b = document.querySelector('.paint-tabbody'); return [b.scrollHeight, b.clientHeight]; });
    console.log('     ', JSON.stringify(o), JSON.stringify(m));
    check(`収まる（${o.dark ? 'ダーク' : o.en ? 'English' : 'ライト'} ${o.height}・キャンバス ${o.size}）`, m.within && m.footerBelow && !m.hScroll, JSON.stringify(m));
    await page.screenshot({ path: `${SHOTS}/30-${o.dark ? 'dark' : o.en ? 'en' : 'light'}-${o.height}-${o.size}.png` });
    // どのツールに替えても、キャンバスの位置が動かない（動くと、ツールを替えた直後のクリックが別の画素に当たる）
    const tops = [];
    for (const k of ['p', 'b', 'e', 'g', 'i', 'l', 'r', 'o', 'm', 'w', 'Shift+m', 'Shift+l']) {
      await page.keyboard.press(k);
      tops.push(await page.evaluate(() => Math.round(document.querySelector('.paint-stage').getBoundingClientRect().top * 100) / 100));
    }
    check('どのツールに替えても、キャンバスが上下に動かない', new Set(tops).size === 1, tops.join(' '));
    await page.close();
  }
}

}

// NEWSECTIONS
// ---------------------------------------------------------------------------------------------
// 0.5.0 第 1 回：ライブラリの上書き保存・左右対称・手ぶれ補正・リボンでの見え方（SPEC §26）
const lib = (page, src) => page.evaluate(`(async () => { const { invoke } = await window.__mod('bridge.ts'); const hook = window.__sashMockLibrary; ${src} })()`);
const libPng = (page, id) => lib(page, `return hook.png('${id}');`);

/** 描いた 16×16 の赤い線を［ライブラリにも保存］して設定し、ライブラリのアイコンの id を返す。 */
async function seedLibraryIcon(page, color = '#ff0000') {
  await openIconEditor(page);
  await drawNew(page, 16);
  await setPrimary(page, color);
  await drag(page, 16, [[2, 2], [12, 2]]);
  await drag(page, 16, [[12, 2], [12, 12]]);
  await finishPaint(page);
  await page.locator('.icon-options input[type=checkbox]').last().check();
  await apply(page);
  await page.waitForTimeout(400);
  return (await lib(page, 'return hook.ids();'))[0];
}

/** アイコンエディタを開き、ライブラリの最初のアイコンを選んで開き直す。 */
async function openFromLibrary(page) {
  await openIconEditor(page);
  await page.locator('.icon-sources button:has-text("ライブラリ"), .icon-sources button:has-text("Library")').click();
  await page.waitForTimeout(500);
  // 項目の左（画像の上）を押す（中央は、ホバーで出る操作のボタンに重なることがある）
  await page.locator('.library-grid .library-item').first().click({ position: { x: 14, y: 20 } });
  await page.waitForTimeout(900);
}

async function openLibraryManager(page) {
  await page.locator('.menubar button, .menu-title, [role=menubar] *').filter({ hasText: /ツール|Tools/ }).first().click();
  await page.waitForTimeout(250);
  await page.locator('text=/アイコンライブラリ…|Icon library…/').first().click();
  await page.waitForTimeout(600);
}

console.log('== 24. ライブラリの上書き保存（自分のフォルダ：既定は上書き）・前の版に戻す');
{
  const page = await newPage();
  const id = await seedLibraryIcon(page);
  // ライブラリの名前を、画像の名前（img_…）とは別のものにしておく（上書きで img_… に書き換わらないことを確かめるため）
  await lib(page, `hook.rename('${id}', '請求書');`);
  const rev1 = await lib(page, `return hook.revision('${id}');`);
  const png1 = await libPng(page, id);
  const name1 = await lib(page, `return (await invoke('library.get', { id: '${id}' })).name;`);
  await openFromLibrary(page);
  const mode = await page.evaluate(() => ({ visible: !document.querySelector('.library-mode').hidden, overwrite: document.querySelector('[data-lib-mode=overwrite]').checked, nw: document.querySelector('[data-lib-mode=new]').checked, tags: document.querySelector('.icon-options input[type=text][placeholder]')?.value }));
  check('ライブラリから開くと、保存のしかたの選択が出て、自分のフォルダなので既定は上書き', mode.visible && mode.overwrite && !mode.nw, JSON.stringify(mode));
  await page.screenshot({ path: `${SHOTS}/40-overwrite-choice.png` });
  // 何も変えずに保存しても、ライブラリは書き換わらない
  const box = page.locator('.icon-options input[type=checkbox]').last();
  await box.check();
  await page.screenshot({ path: `${SHOTS}/41-overwrite-checked.png` });
  await apply(page);
  await page.waitForTimeout(500);
  check('何も変えずに［設定する］を押しても、ライブラリは書き換わらない（revision が同じ）', (await lib(page, `return hook.revision('${id}');`)) === rev1);
  check('そのとき、書かなかったことを知らせる', (await page.locator('.toast, [role=status]').allTextContents()).join('').includes('変更がない'));
  await page.keyboard.press('Escape');

  await openFromLibrary(page);
  await page.click('.icon-paint-edit');
  await page.waitForSelector('.paint-canvas');
  await page.waitForTimeout(400);
  await setPrimary(page, '#0000ff');
  await click(page, 16, 7, 7);
  await finishPaint(page);
  await page.locator('.icon-options input[type=checkbox]').last().check();
  await apply(page);
  await page.waitForTimeout(600);
  const after = await lib(page, `return { ids: hook.ids(), rev: hook.revision('${id}'), png: hook.png('${id}'), detail: await invoke('library.get', { id: '${id}' }) };`);
  check('上書きすると、一覧は 1 件のまま（-2 が増えない）', after.ids.length === 1 && after.ids[0] === id, JSON.stringify(after.ids));
  check('上書きしたので、画像と revision が変わる', after.png !== png1 && after.rev !== rev1);
  check('名前は変わらない（画像の名前 img_… に書き換わらない）', after.detail.name === '請求書' && name1 === '請求書', `${name1} → ${after.detail.name}`);
  check('前の版が 1 つ残る', after.detail.hasPrevious === true);
  check('上書きしたことを知らせる', (await page.locator('.toast, [role=status]').allTextContents()).join('').includes('上書きしました'));
  await page.screenshot({ path: `${SHOTS}/42-overwritten.png` });

  // ライブラリの画面から、前の版に戻す → もう一度で戻す前に戻る
  await openLibraryManager(page);
  await topModal(page).locator('.library-grid .library-item').first().hover();
  await page.screenshot({ path: `${SHOTS}/43-library-restore-button.png` });
  const restoreBtn = topModal(page).locator('.library-item .restore');
  check('上書きしたアイコンに［前の版に戻す］が出る', (await restoreBtn.count()) === 1);
  await restoreBtn.click();
  await page.waitForTimeout(300);
  await topModal(page).locator('footer button.primary').click();
  await page.waitForTimeout(600);
  check('前の版に戻すと、上書きする前の画像に戻る', (await libPng(page, id)) === png1);
  await topModal(page).locator('.library-grid .library-item').first().hover();
  await topModal(page).locator('.library-item .restore').click();
  await page.waitForTimeout(300);
  await topModal(page).locator('footer button.primary').click();
  await page.waitForTimeout(600);
  check('もう一度押すと、戻す前（上書きした版）に戻る', (await libPng(page, id)) === after.png);
  // 一覧を開いたあとに、ほかの人が名前を変えた：戻す前に知らせて確かめる（キャンセルすると、戻らない）
  await lib(page, `hook.rename('${id}', '別の名前');`);
  await topModal(page).locator('.library-grid .library-item').first().hover();
  await topModal(page).locator('.library-item .restore').click();
  await page.waitForTimeout(300);
  await topModal(page).locator('footer button.primary').click();
  await page.waitForTimeout(500);
  const changedTitle = await topModal(page).locator('h2').first().textContent();
  check('一覧を開いたあとに変えられていたら、前の版に戻す前に確かめる', /一覧を開いたあとに変更/.test(changedTitle ?? ''), changedTitle ?? '');
  await topModal(page).locator('footer button:not(.primary)').click();
  await page.waitForTimeout(400);
  check('キャンセルすると、戻らない', (await libPng(page, id)) === after.png);
  await page.context().close();
}

console.log('== 25. 共有フォルダ：既定は別のアイコン・衝突・書き込めない');
{
  // 共有フォルダ（?libraryShared）：既定は別のアイコン。上書きに切り替えることもできる
  const page = await newPage({ query: '&libraryShared' });
  const id = await seedLibraryIcon(page);
  await openFromLibrary(page);
  const m = await page.evaluate(() => ({ overwrite: document.querySelector('[data-lib-mode=overwrite]').checked, nw: document.querySelector('[data-lib-mode=new]').checked, note: document.querySelector('[data-lib-note]').textContent }));
  check('共有フォルダでは、既定は「別のアイコンとして保存」で、ほかの人にも影響する注記が出る', m.nw && !m.overwrite && /共有フォルダ/.test(m.note), JSON.stringify(m));
  await page.screenshot({ path: `${SHOTS}/44-shared-default.png` });
  // 保存のときに選び直す：上書き → 開いたあとに、ほかの人が先に変えた → 衝突の確認 → 別のアイコンとして保存
  await page.locator('[data-lib-mode=overwrite]').check();
  await page.click('.icon-paint-edit');
  await page.waitForSelector('.paint-canvas');
  await page.waitForTimeout(400);
  await setPrimary(page, '#00aa00');
  await click(page, 16, 3, 9);
  await finishPaint(page);
  await page.locator('.icon-options input[type=checkbox]').last().check();
  const png0 = await libPng(page, id);
  await lib(page, `hook.touch('${id}');`);
  await apply(page);
  await page.waitForTimeout(600);
  const dlg = await topModal(page).locator('h2, .modal-title, header').first().textContent();
  check('ほかで先に変更されたとき、衝突の確認が出る', /先に変更/.test(dlg ?? ''), dlg ?? '');
  const labels = await topModal(page).locator('footer button').allTextContents();
  check('衝突の確認の選択肢は［別のアイコンとして保存］［それでも上書き］［保存しない］', labels.some((l) => /別のアイコン/.test(l)) && labels.some((l) => /それでも上書き/.test(l)) && labels.some((l) => /保存しない/.test(l)), labels.join('|'));
  await page.screenshot({ path: `${SHOTS}/45-conflict.png` });
  await topModal(page).locator('footer button:has-text("別のアイコン")').click();
  await page.waitForTimeout(600);
  const ids = await lib(page, 'return hook.ids();');
  check('［別のアイコンとして保存］で 2 件になり、元のアイコンは書き換わらない', ids.length === 2 && (await libPng(page, id)) === png0, JSON.stringify(ids));
  check('別のアイコンの名前は、元のアイコンの名前（img_… ではない）', await lib(page, `return (await invoke('library.get', { id: hook.ids()[1] })).name === '${id}';`));

  // 衝突 →［それでも上書き］：今の中身の上に上書きし、先に変えられた版が前の版に残る
  await openFromLibrary(page);
  await page.locator('[data-lib-mode=overwrite]').check();
  await page.click('.icon-paint-edit');
  await page.waitForSelector('.paint-canvas');
  await page.waitForTimeout(400);
  await setPrimary(page, '#aa00aa');
  await click(page, 16, 5, 5);
  await finishPaint(page);
  await page.locator('.icon-options input[type=checkbox]').last().check();
  const target = (await lib(page, 'return hook.ids();'))[0];
  const before = await libPng(page, target);
  await lib(page, `hook.touch('${target}');`);
  await apply(page);
  await page.waitForTimeout(600);
  await topModal(page).locator('footer button:has-text("それでも上書き")').click();
  await page.waitForTimeout(600);
  check('［それでも上書き］で、件数は増えず、画像が変わる', (await lib(page, 'return hook.ids().length;')) === 2 && (await libPng(page, target)) !== before);
  await page.context().close();

  // 書き込めない共有フォルダ（?libraryReadonly）：上書きは選べず、別のアイコンとして保存へ
  const ro = await newPage({ query: '&libraryReadonly' });
  await seedLibraryIcon(ro);
  await openFromLibrary(ro);
  const r = await ro.evaluate(() => ({ disabled: document.querySelector('[data-lib-mode=overwrite]').disabled, nw: document.querySelector('[data-lib-mode=new]').checked, note: document.querySelector('[data-lib-note]').textContent }));
  check('書き込めない保存先では、上書きを選べず、理由を示す', r.disabled && r.nw && /書き込めない/.test(r.note), JSON.stringify(r));
  await ro.screenshot({ path: `${SHOTS}/46-readonly.png` });
  await ro.context().close();
}

// ---------------------------------------------------------------------------------------------
/** 描画中の canvas（.paint-canvas）から、絵の上の画素 (x, y) の色を読む（マウスを枠の外へ出し、筆先の枠を消してから）。 */
async function seen(page, size, x, y) {
  return page.evaluate(({ size, x, y }) => {
    const c = document.querySelector('.paint-canvas');
    const r = c.getBoundingClientRect();
    const z = Number(document.querySelector('.paint-zoom').value);
    const len = size * z;
    const ox = Math.round((Math.floor(r.width) - len) / 2);
    const oy = Math.round((Math.floor(r.height) - len) / 2);
    const k = c.width / r.width;
    const d = c.getContext('2d').getImageData(Math.round((ox + (x + 0.5) * z) * k), Math.round((oy + (y + 0.5) * z) * k), 1, 1).data;
    return [d[0], d[1], d[2], d[3]];
  }, { size, x, y });
}
const isRed = (c) => c[0] > 200 && c[1] < 60 && c[2] < 60;
const away = (page) => page.mouse.move(5, 5);

/** 小数の画素座標 [x, y] の列で、ドラッグする（手の細かい揺れを再現する）。 */
async function dragF(page, size, pts, steps = 1) {
  const at = async ([x, y]) => { const p = await cell(page, 0, 0, size); const g = await cell(page, 1, 1, size); const z = g.x - p.x; return { x: p.x + (x - 0 + 0) * z - 0.5 * z + 0.5 * z * 0, y: p.y + (y - 0) * z - 0.5 * z + 0.5 * z * 0 }; };
  const p0 = await at(pts[0]);
  await page.mouse.move(p0.x, p0.y);
  await page.mouse.down();
  for (const pt of pts.slice(1)) {
    const p = await at(pt);
    await page.mouse.move(p.x, p.y, { steps });
  }
  await page.mouse.up();
}

console.log('== 26. 左右対称・上下対称（ミラー）');
{
  const page = await newPage();
  await openIconEditor(page);
  await drawNew(page, 32);
  const S = 32;
  await setPrimary(page, '#ff0000');
  check('対称の切り替え（なし・左右・上下・両方）が出て、既定はなし', (await page.locator('.paint-mirror-select option').count()) === 4 && (await page.locator('.paint-mirror-select').inputValue()) === 'off');
  await page.keyboard.press('p');
  await page.locator('.paint-mirror-select').selectOption('h');
  await page.locator('.paint-stage').focus();
  await drag(page, S, [[3, 5], [8, 5]]);
  await away(page);
  const L = [3, 5, 8].map((x) => seen(page, S, x, 5));
  const R = [28, 26, 23].map((x) => seen(page, S, x, 5));
  check('左右対称：描いた側と、反対側（31−x）の両方が赤い', (await Promise.all([...L, ...R])).every(isRed));
  check('それ以外の画素は透明のまま（中央付近）', !isRed(await seen(page, S, 15, 5)) && !isRed(await seen(page, S, 16, 5)) && !isRed(await seen(page, S, 3, 26)));
  await page.screenshot({ path: `${SHOTS}/50-mirror-h.png` });
  const axis = await page.evaluate(({ S }) => {
    // 軸の点線：中央（x = 16 の縁）の上に、青い画素がある
    const c = document.querySelector('.paint-canvas');
    const r = c.getBoundingClientRect();
    const z = Number(document.querySelector('.paint-zoom').value);
    const k = c.width / r.width;
    const len = S * z;
    const ox = Math.round((Math.floor(r.width) - len) / 2);
    const oy = Math.round((Math.floor(r.height) - len) / 2);
    const ctx = c.getContext('2d');
    let blue = 0;
    for (let yy = 0; yy < len; yy++) for (let dx = -2; dx <= 2; dx++) {
      const d = ctx.getImageData(Math.round((ox + 16 * z + dx) * k), Math.round((oy + yy) * k), 1, 1).data;
      if (d[2] - d[0] > 50) blue++;
    }
    return blue;
  }, { S });
  check('軸（縦）がキャンバスに点線で出る', axis > 20, String(axis));
  // 元に戻す 1 回で、両側とも消える
  await page.keyboard.press('Control+z');
  await away(page);
  check('1 回のストロークは 1 つの履歴（元に戻すと両側とも消える）', !isRed(await seen(page, S, 3, 5)) && !isRed(await seen(page, S, 28, 5)));

  // 上下
  await page.locator('.paint-mirror-select').selectOption('v');
  await page.locator('.paint-stage').focus();
  await drag(page, S, [[4, 3], [4, 9]]);
  await away(page);
  check('上下対称：反対側（31−y）にも描かれる', isRed(await seen(page, S, 4, 5)) && isRed(await seen(page, S, 4, 26)) && !isRed(await seen(page, S, 27, 5)));
  await page.keyboard.press('Control+z');

  // 4 方向：ブラシ（不透明度 50）で軸をまたぐ。軸の上が濃くならない
  await page.locator('.paint-mirror-select').selectOption('both');
  await page.locator('.paint-stage').focus();
  await page.keyboard.press('r');
  await page.locator('.paint-tool-settings select[aria-label="塗り"]').selectOption('fill');
  await drag(page, S, [[2, 2], [6, 6]]);
  await away(page);
  const four = await Promise.all([[2, 2], [6, 6], [29, 2], [25, 6], [2, 29], [6, 25], [29, 29], [25, 25]].map(([x, y]) => seen(page, S, x, y)));
  check('両方：四角形が 4 か所に描かれる', four.every(isRed));
  check('4 か所のどれでもない場所は透明', !isRed(await seen(page, S, 15, 15)));
  await page.screenshot({ path: `${SHOTS}/51-mirror-both.png` });
  await page.keyboard.press('Control+z');

  // 塗りつぶし：壁（中央の 2 列）で左右に分かれた空の絵。左を塗ると、右も塗られる
  await page.locator('.paint-mirror-select').selectOption('off');
  await page.locator('.paint-stage').focus();
  await page.keyboard.press('r');
  await page.locator('.paint-tool-settings select[aria-label="塗り"]').selectOption('fill');
  await setPrimary(page, '#000000');
  await drag(page, S, [[15, 0], [16, 31]]);
  await setPrimary(page, '#ff0000');
  await page.locator('.paint-mirror-select').selectOption('h');
  await page.locator('.paint-stage').focus();
  await page.keyboard.press('g');
  await click(page, S, 5, 5);
  await away(page);
  check('塗りつぶし：左の領域を塗ると、写した右の領域も塗られる（壁は塗られない）', isRed(await seen(page, S, 5, 5)) && isRed(await seen(page, S, 26, 5)) && isRed(await seen(page, S, 1, 30)) && isRed(await seen(page, S, 30, 30)) && !isRed(await seen(page, S, 15, 5)));
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');

  // キーボード：Y で切り替え、読み上げ。切り替えても、カーソルは消えない
  await page.keyboard.press('ArrowRight');
  const cur0 = await page.locator('.paint-stage').getAttribute('data-cursor');
  await page.locator('.paint-mirror-select').selectOption('off');
  await page.locator('.paint-stage').focus();
  await page.keyboard.press('y');
  check('Y で、なし → 左右 になる', (await page.locator('.paint-mirror-select').inputValue()) === 'h');
  await page.keyboard.press('y');
  await page.keyboard.press('y');
  await page.keyboard.press('y');
  check('Y を 4 回で、なしに戻る', (await page.locator('.paint-mirror-select').inputValue()) === 'off');
  check('対称の切り替えで、キーボードのカーソルは変わらない（出ているなら、そのまま）', (await page.locator('.paint-stage').getAttribute('data-cursor')) === cur0 || cur0 === '', `${cur0} → ${await page.locator('.paint-stage').getAttribute('data-cursor')}`);

  // キーボードのカーソルで描いても対称（左右）
  await page.keyboard.press('y');
  await page.keyboard.press('p');
  // ツールを替えるとカーソルは消える（SPEC §25.14）。もう一度出してから描く
  await page.keyboard.press('ArrowRight');
  const c1 = await page.locator('.paint-stage').getAttribute('data-cursor');
  await page.keyboard.down('Enter');
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowUp');
  await page.keyboard.up('Enter');
  const [cx, cy] = (await page.locator('.paint-stage').getAttribute('data-cursor')).split(',').map(Number);
  await away(page);
  check('キーボードのカーソルで描いても、反対側にも描かれる', isRed(await seen(page, S, cx, cy)) && isRed(await seen(page, S, 31 - cx, cy)), `${c1} → ${cx},${cy}`);
  await page.keyboard.press('Control+z');

  // 軸の位置：x を 10 にして描くと、写しは 2·10−1−x
  await page.locator('.paint-axis input[aria-label="縦の軸の位置（x）"]').fill('10');
  await page.locator('.paint-stage').focus();
  await drag(page, S, [[4, 12], [4, 14]]);
  await away(page);
  check('軸を x = 10 に動かすと、写しは 19−x に描かれる', isRed(await seen(page, S, 4, 13)) && isRed(await seen(page, S, 15, 13)) && !isRed(await seen(page, S, 27, 13)));
  await page.screenshot({ path: `${SHOTS}/52-mirror-axis-moved.png` });
  await page.locator('.paint-axis-reset').click();
  check('［中央］で軸が中央（16）に戻る', (await page.locator('.paint-axis input[aria-label="縦の軸の位置（x）"]').inputValue()) === '16');

  // 選択範囲との積
  await page.keyboard.press('Control+z');
  await page.keyboard.press('m');
  await drag(page, S, [[0, 0], [15, 31]]);
  await page.keyboard.press('p');
  await drag(page, S, [[3, 20], [8, 20]]);
  await away(page);
  check('選択範囲の外（写した側）には描かれない', isRed(await seen(page, S, 5, 20)) && !isRed(await seen(page, S, 26, 20)));
  await page.close();

  // 見た目（ダーク・英語）
  for (const o of [{ dark: true, height: 768 }, { en: true, height: 700 }]) {
    const p = await newPage(o);
    await openIconEditor(p);
    await drawNew(p, 32);
    const stageTop = () => p.evaluate(() => Math.round(document.querySelector('.paint-stage').getBoundingClientRect().top * 100) / 100);
    const top0 = await stageTop();
    await p.locator('.paint-mirror-select').selectOption('both');
    await p.keyboard.press('p');
    await p.locator('.paint-stage').focus();
    const tops = [top0, await stageTop()];
    for (const k of ['b', 'e', 'l', 'g']) {
      await p.keyboard.press(k);
      tops.push(await stageTop());
    }
    await p.keyboard.press('p');
    check(`対称・手ぶれ補正を出し入れしても、ツールを替えても、キャンバスが動かない（${o.dark ? 'ダーク 768' : 'English 700'}）`, new Set(tops).size === 1, tops.join(' '));
    await drag(p, 32, [[3, 4], [9, 4]]);
    await away(p);
    const m = await p.evaluate(() => {
      const modal = document.querySelector('.modal.size-xl').getBoundingClientRect();
      const footer = document.querySelector('.modal.size-xl footer').getBoundingClientRect();
      const stage = document.querySelector('.paint-stage').getBoundingClientRect();
      return { within: modal.bottom <= innerHeight + 1, footerBelow: footer.top >= stage.bottom, stageH: Math.round(stage.height) };
    });
    check(`対称と手ぶれ補正を足しても収まる（${o.dark ? 'ダーク 768' : 'English 700'}）`, m.within && m.footerBelow && m.stageH > 250, JSON.stringify(m));
    await p.screenshot({ path: `${SHOTS}/53-mirror-${o.dark ? 'dark' : 'en'}.png` });
    await p.close();
  }
}

console.log('== 27. 手ぶれ補正');
{
  const page = await newPage();
  await openIconEditor(page);
  await drawNew(page, 32);
  const S = 32;
  await setPrimary(page, '#ff0000');
  await page.keyboard.press('p');
  check('手ぶれ補正の切り替え（なし・弱・中・強）が出て、既定はなし', (await page.locator('.paint-stab option').count()) === 4 && (await page.locator('.paint-stab').inputValue()) === '0');
  // 同じ揺れ（±0.9 画素のジグザグ）を、なし（y＝8）と強（y＝20）で描く
  const zig = (y) => Array.from({ length: 26 }, (_, i) => [3 + i * 0.9, y + (i % 2 === 0 ? -0.9 : 0.9)]);
  await dragF(page, S, zig(8.5));
  await page.locator('.paint-stab').selectOption('3');
  await page.locator('.paint-stage').focus();
  await dragF(page, S, zig(20.5));
  await away(page);
  const rowsUsed = async (y0) => { let n = 0; for (let y = y0 - 3; y <= y0 + 3; y++) { let any = false; for (let x = 8; x <= 20; x++) if (isRed(await seen(page, S, x, y))) any = true; if (any) n++; } return n; };
  const off = await rowsUsed(8);
  const strong = await rowsUsed(20);
  check('強では、同じ揺れでも、なしより途中の線が細い（使う行が少ない）', off >= 3 && strong < off && strong <= 2, `なし ${off} 行／強 ${strong} 行`);
  // 終点：ドラッグを終えた位置の画素まで線が届く
  await page.locator('.paint-stab').selectOption('2');
  await page.locator('.paint-stage').focus();
  await page.keyboard.press('Control+z');
  await dragF(page, S, [[3, 28], [10, 28], [14, 28], [20.5, 28.5]]);
  await away(page);
  check('離した位置の画素まで、線が届く（遅れたままにならない）', isRed(await seen(page, S, 20, 28)) && isRed(await seen(page, S, 3, 28)));
  check('1 回のストロークは 1 つの履歴', await page.evaluate(() => !document.querySelector('.paint-undo').disabled));
  // 設定の切り替えは履歴を作らない・カーソルを消さない
  await page.keyboard.press('ArrowRight');
  const cur = await page.locator('.paint-stage').getAttribute('data-cursor');
  await page.locator('.paint-stab').selectOption('1');
  check('手ぶれ補正の切り替えで、キーボードのカーソルは消えない', (await page.locator('.paint-stage').getAttribute('data-cursor')) === cur && cur !== '');
  await page.locator('.paint-stage').focus();
  await page.screenshot({ path: `${SHOTS}/54-stabilizer.png` });
  // 選んだ段階は覚える：同じページで、ペイント画面を閉じて開き直しても、前回の段階のまま
  const chosen = await page.locator('.paint-stab').inputValue();
  await page.locator('.paint-stage').focus();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await topModal(page).locator('footer button.danger').click();
  await page.waitForTimeout(400);
  await drawNew(page, 32);
  check('選んだ手ぶれ補正の段階は、ペイント画面を開き直しても覚えている', chosen === '1' && (await page.locator('.paint-stab').inputValue()) === chosen, `${chosen} → ${await page.locator('.paint-stab').inputValue()}`);
  await page.close();
}

// ---------------------------------------------------------------------------------------------
console.log('== 28. リボンでの見え方（4 つのテーマ・100/125/150%・実寸・沈む印）');
/**
 * スクリーンショット（デバイスの画素）の中の、各アイコン（.rl-icon）の範囲が、canvas の画素と一致するか（不透明な画素だけ比べる）。
 * exact＝置いた位置どおりで一致、best＝縦横 ±1 画素の中で最も合うずれでの不一致数（0 ならにじんでいない。ずれているだけ）。
 */
async function ribbonPixelCheck(page) {
  const shot = (await page.screenshot()).toString('base64');
  return page.evaluate(async (shot) => {
    const img = new Image();
    img.src = `data:image/png;base64,${shot}`;
    await img.decode();
    const sc = document.createElement('canvas');
    sc.width = img.naturalWidth;
    sc.height = img.naturalHeight;
    const sctx = sc.getContext('2d', { willReadFrequently: true });
    sctx.drawImage(img, 0, 0);
    const dpr = window.devicePixelRatio;
    const out = [];
    for (const c of document.querySelectorAll('.rl-icon')) {
      const r = c.getBoundingClientRect();
      const left = Math.round(r.left * dpr);
      const top = Math.round(r.top * dpr);
      const w = c.width;
      const mine = c.getContext('2d').getImageData(0, 0, w, w).data;
      const badAt = (dx, dy) => {
        const seen = sctx.getImageData(left + dx, top + dy, w, w).data;
        let bad = 0;
        for (let i = 0; i < w * w; i++) {
          if (mine[i * 4 + 3] !== 255) continue;
          if (Math.abs(mine[i * 4] - seen[i * 4]) > 1 || Math.abs(mine[i * 4 + 1] - seen[i * 4 + 1]) > 1 || Math.abs(mine[i * 4 + 2] - seen[i * 4 + 2]) > 1) bad++;
        }
        return bad;
      };
      let best = Infinity;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) best = Math.min(best, badAt(dx, dy));
      let compared = 0;
      for (let i = 0; i < w * w; i++) if (mine[i * 4 + 3] === 255) compared++;
      out.push({ kind: c.dataset.kind, px: w, devW: Math.round(r.width * dpr * 100) / 100, exact: badAt(0, 0) === 0, best, compared });
    }
    return out;
  }, shot);
}

{
  const page = await newPage();
  await openIconEditor(page);
  await drawNew(page, 32);
  await setPrimary(page, '#c42b1c');
  await page.keyboard.press('r');
  await page.locator('.paint-tool-settings select[aria-label="塗り"]').selectOption('fill');
  await drag(page, 32, [[4, 4], [27, 27]]);
  await setPrimary(page, '#ffffff');
  await drag(page, 32, [[10, 10], [21, 21]]);
  const before = await page.evaluate(() => document.querySelectorAll('.modal-backdrop').length);
  await page.locator('.paint-ribbon-look').click();
  await page.waitForSelector('.rl-ribbon');
  await page.waitForTimeout(400);
  check('ペイント画面から［リボンで確かめる…］が開く（上に重なる）', (await page.evaluate(() => document.querySelectorAll('.modal-backdrop').length)) === before + 1);
  const radios = await page.evaluate(() => ({ n: document.querySelectorAll('.rl-controls [role=radiogroup] > [role=radio]').length, pressed: document.querySelectorAll('.rl-controls [aria-pressed]').length, tab0: [...document.querySelectorAll('.rl-theme-btn')].filter((b) => b.tabIndex === 0).length }));
  check('リボンのテーマ・拡大率は role=radio＋aria-checked（aria-pressed ではない）で、選ばれたものだけ Tab で止まる', radios.n === 8 && radios.pressed === 0 && radios.tab0 === 1, JSON.stringify(radios));
  await page.locator('.rl-theme-btn[aria-checked=true]').focus();
  await page.keyboard.press('ArrowRight');
  const afterArrow = await page.evaluate(() => ({ checked: document.querySelector('.rl-theme-btn[aria-checked=true]').dataset.theme, focus: document.activeElement.dataset.theme }));
  check('矢印キーでテーマを移せる（選択とフォーカスが一緒に動く）', afterArrow.checked === 'colorful' && afterArrow.focus === 'colorful', JSON.stringify(afterArrow));
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('End');
  const endT = await page.evaluate(() => document.querySelector('.rl-theme-btn[aria-checked=true]').dataset.theme);
  await page.keyboard.press('Home');
  const homeT = await page.evaluate(() => document.querySelector('.rl-theme-btn[aria-checked=true]').dataset.theme);
  check('Home・End で、最初・最後のテーマへ移れる', endT === 'black' && homeT === 'white', `${endT} ${homeT}`);
  await page.screenshot({ path: `${SHOTS}/60-ribbon-light.png` });
  const sizes = async () => page.evaluate(() => [...document.querySelectorAll('.rl-icon')].map((c) => `${c.dataset.kind}:${c.width}`));
  check('100%：小さいボタンは 16 画素、大きいボタンは 32 画素の canvas', JSON.stringify(await sizes()) === JSON.stringify(['large:32', 'small:16']), JSON.stringify(await sizes()));
  await page.locator('.rl-scale-btn[data-scale="125"]').click();
  await page.waitForTimeout(200);
  check('125%：20 画素と 40 画素', JSON.stringify(await sizes()) === JSON.stringify(['large:40', 'small:20']), JSON.stringify(await sizes()));
  await page.locator('.rl-scale-btn[data-scale="150"]').click();
  await page.waitForTimeout(200);
  check('150%：24 画素と 48 画素', JSON.stringify(await sizes()) === JSON.stringify(['large:48', 'small:24']), JSON.stringify(await sizes()));
  await page.locator('.rl-scale-btn[data-scale="all"]').click();
  await page.waitForTimeout(200);
  check('並べる：3 つの見本（16・20・24 と 32・40・48）', JSON.stringify((await sizes()).sort()) === JSON.stringify(['large:32', 'large:40', 'large:48', 'small:16', 'small:20', 'small:24']), JSON.stringify(await sizes()));
  await page.screenshot({ path: `${SHOTS}/61-ribbon-all.png` });
  // テーマの背景色
  const bgOf = () => page.evaluate(() => getComputedStyle(document.querySelector('.rl-ribbon')).backgroundColor);
  await page.locator('.rl-scale-btn[data-scale="100"]').click();
  const want = { white: 'rgb(255, 255, 255)', colorful: 'rgb(243, 243, 243)', darkgray: 'rgb(68, 68, 68)', black: 'rgb(38, 38, 38)' };
  for (const [id, rgb] of Object.entries(want)) {
    await page.locator(`.rl-theme-btn[data-theme="${id}"]`).click();
    await page.waitForTimeout(100);
    check(`テーマ ${id} の背景が ${rgb}`, (await bgOf()) === rgb, await bgOf());
    await page.screenshot({ path: `${SHOTS}/62-ribbon-${id}.png` });
  }
  check('赤いアイコンは、どのテーマでも沈まない（注意が出ない）', await page.evaluate(() => document.querySelector('.rl-sink').hidden));
  check('見出しに名前・ボタンの表示名が出る', (await page.locator('.rl-tab.on').textContent()) === 'img_btnSummary');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  check('Esc で閉じて、ペイント画面は操作できる', (await page.locator('.rl-ribbon').count()) === 0 && (await page.locator('.paint-canvas').count()) === 1);
  // 暗い単色のアイコン：暗いテーマで沈む印
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  await setPrimary(page, '#1a1a1a');
  await page.keyboard.press('Control+d');
  await page.keyboard.press('r');
  await drag(page, 32, [[4, 4], [27, 27]]);
  await page.locator('.paint-ribbon-look').click();
  await page.waitForSelector('.rl-ribbon');
  await page.locator('.rl-theme-btn[data-theme="black"]').click();
  await page.waitForTimeout(150);
  const sink = await page.evaluate(() => ({ hidden: document.querySelector('.rl-sink').hidden, text: document.querySelector('.rl-sink').textContent, marks: [...document.querySelectorAll('.rl-theme-btn')].map((b) => `${b.dataset.theme}:${!!b.querySelector('.sink-mark')}`).join(',') }));
  check('暗い単色のアイコンは、黒のテーマで「背景に沈む」と出て、テーマの切り替えにも印が付く', !sink.hidden && /沈んで/.test(sink.text) && sink.marks === 'white:false,colorful:false,darkgray:true,black:true', JSON.stringify(sink));
  await page.screenshot({ path: `${SHOTS}/63-ribbon-sink.png` });
  await page.locator('.rl-theme-btn[data-theme="white"]').click();
  check('白のテーマでは、暗い単色でも沈む注意は出ない', await page.evaluate(() => document.querySelector('.rl-sink').hidden));
  await page.close();

  // アイコンエディタの［リボンで確かめる…］（加工のあとの出力）
  const p2 = await newPage();
  await openIconEditor(p2);
  await drawNew(p2, 16);
  await setPrimary(p2, '#2255cc');
  await drag(p2, 16, [[2, 2], [12, 12]]);
  await finishPaint(p2);
  await p2.locator('.icon-ribbon-look').click();
  await p2.waitForSelector('.rl-ribbon');
  await p2.waitForTimeout(300);
  check('アイコンエディタからも開く（加工のあとの出力で見せる）', (await p2.locator('.rl-icon').count()) === 2 && (await p2.locator('.rl-note').allTextContents()).every((t) => !/かかっていません/.test(t)));
  await p2.screenshot({ path: `${SHOTS}/64-ribbon-from-editor.png` });
  await p2.close();
}

// 実寸：画面の拡大率（deviceScaleFactor）1・1.25・1.5 で、置く位置がデバイスの画素にそろい、canvas の画素のとおりに出ること
for (const dsf of [1, 1.25, 1.5]) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 700 }, deviceScaleFactor: dsf });
  await ctx.addInitScript(() => {
    window.__mod = (name) => import(performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('/src/' + name)) ?? '/src/' + name);
    localStorage.setItem('sash.paint.guide', '1');
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { console.log('PAGEERROR', e.message); failures++; });
  await page.goto(`${BASE}/?sample`);
  await page.waitForTimeout(2200);
  await openIconEditor(page);
  await drawNew(page, 32);
  await setPrimary(page, '#c42b1c');
  await page.keyboard.press('r');
  await page.locator('.paint-tool-settings select[aria-label="塗り"]').selectOption('fill');
  await drag(page, 32, [[4, 4], [27, 27]]);
  await setPrimary(page, '#2255cc');
  await drag(page, 32, [[10, 10], [21, 21]]);
  await page.locator('.paint-ribbon-look').click();
  await page.waitForSelector('.rl-ribbon');
  await page.waitForTimeout(500);
  let exactTotal = 0;
  let iconTotal = 0;
  for (const theme of ['white', 'black']) {
    await page.locator(`.rl-theme-btn[data-theme="${theme}"]`).click();
    for (const scale of ['100', '125', '150']) {
      await page.locator(`.rl-scale-btn[data-scale="${scale}"]`).click();
      await page.waitForTimeout(250);
      const r = await ribbonPixelCheck(page);
      const sizesOk = r.every((x) => x.px === Math.round((x.kind === 'small' ? 16 : 32) * Number(scale) / 100) && Math.abs(x.devW - x.px) < 0.05);
      const noBlur = r.every((x) => x.best === 0 && x.compared > 100);
      const exact = r.filter((x) => x.exact).length;
      exactTotal += exact;
      iconTotal += r.length;
      check(`実寸 devicePixelRatio ${dsf}・${theme}・${scale}%：画素数 ${r.map((x) => x.px).join('・')} が、にじまずデバイスの画素のとおりに出る（置いた位置で一致 ${exact}/${r.length}）`, r.length === 2 && sizesOk && noBlur && (dsf !== 1 || exact === r.length), JSON.stringify(r));
    }
  }
  console.log(`      devicePixelRatio ${dsf}：置いた位置のまま完全に一致したアイコン ${exactTotal}/${iconTotal}（残りは、縦か横に 1 画素ずれているだけで、にじんではいない）`);
  await page.screenshot({ path: `${SHOTS}/65-ribbon-dpr-${dsf}.png` });
  await ctx.close();
}

// 見た目（ダーク・英語・1366×768）
for (const o of [{ dark: true, height: 768 }, { en: true, height: 700 }]) {
  const p = await newPage(o);
  await openIconEditor(p);
  await drawNew(p, 32);
  await p.keyboard.press('p');
  await p.locator('.paint-stage').focus();
  await drag(p, 32, [[3, 4], [20, 12]]);
  await p.locator('.paint-ribbon-look').click();
  await p.waitForSelector('.rl-ribbon');
  await p.locator('.rl-theme-btn[data-theme="colorful"]').click();
  await p.locator('.rl-scale-btn[data-scale="all"]').click();
  await p.waitForTimeout(400);
  const m = await p.evaluate(() => { const d = [...document.querySelectorAll('.modal')].at(-1).getBoundingClientRect(); return { within: d.bottom <= innerHeight + 1 && d.right <= innerWidth + 1, hScroll: document.querySelector('.rl-look').scrollWidth > document.querySelector('.rl-look').clientWidth + 1 }; });
  check(`リボンで確かめる：画面に収まる（${o.dark ? 'ダーク 768' : 'English 700'}）`, m.within && !m.hScroll, JSON.stringify(m));
  await p.screenshot({ path: `${SHOTS}/66-ribbon-${o.dark ? 'dark' : 'en'}.png` });
  await p.close();
}
// ---------------------------------------------------------------------------------------------
console.log('== 29. ライブラリの上書き保存（English）：選択・衝突・前の版に戻す');
{
  // 共有フォルダのつもり：既定は別のアイコン → 上書きに切り替え → ほかの人が先に変えた → 衝突の確認
  const page = await newPage({ en: true, query: '&libraryShared' });
  const id = await seedLibraryIcon(page);
  await openFromLibrary(page);
  const txt = await page.locator('.library-mode').innerText();
  check('English：保存のしかたの選択と、共有フォルダの注記', /Overwrite "/.test(txt) && /Save as a new icon/.test(txt) && /shared folder/i.test(txt), txt);
  await page.screenshot({ path: `${SHOTS}/70-en-overwrite-choice.png` });
  await page.locator('[data-lib-mode=overwrite]').check();
  await page.click('.icon-paint-edit');
  await page.waitForSelector('.paint-canvas');
  await page.waitForTimeout(400);
  await setPrimary(page, '#00aa00');
  await click(page, 16, 3, 9);
  await finishPaint(page);
  await page.locator('.icon-options input[type=checkbox]').last().check();
  await lib(page, `hook.touch('${id}');`);
  await apply(page);
  await page.waitForTimeout(600);
  const title = await topModal(page).locator('h2').first().textContent();
  const body = await topModal(page).locator('.modal-message').textContent();
  check('English：衝突の確認の題と本文', /Changed elsewhere first/.test(title ?? '') && /Someone else/.test(body ?? ''), `${title} / ${body}`);
  const btns = await topModal(page).locator('footer button').allTextContents();
  check('English：衝突の確認の選択肢', btns.some((b) => /Save as a new icon/.test(b)) && btns.some((b) => /Overwrite anyway/.test(b)) && btns.some((b) => /Don't save/.test(b)), btns.join('|'));
  await page.screenshot({ path: `${SHOTS}/71-en-conflict.png` });
  await topModal(page).locator('footer button.primary').click();
  await page.waitForTimeout(500);
  check('English：別のアイコンとして保存で 2 件になる', (await lib(page, 'return hook.ids().length;')) === 2);
  await page.context().close();

  // 自分のフォルダ：上書き → 前の版に戻す（ライブラリの画面）
  const loc = await newPage({ en: true });
  const lid = await seedLibraryIcon(loc);
  const png1 = await libPng(loc, lid);
  await openFromLibrary(loc);
  check('English：自分のフォルダでは、既定は上書き', await loc.locator('[data-lib-mode=overwrite]').isChecked());
  await loc.click('.icon-paint-edit');
  await loc.waitForSelector('.paint-canvas');
  await loc.waitForTimeout(400);
  await setPrimary(loc, '#0000ff');
  await click(loc, 16, 7, 7);
  await finishPaint(loc);
  await loc.locator('.icon-options input[type=checkbox]').last().check();
  await apply(loc);
  await loc.waitForTimeout(600);
  check('English：上書きの通知', (await loc.locator('.toast, [role=status]').allTextContents()).join('').includes('Overwrote the library icon'));
  await loc.screenshot({ path: `${SHOTS}/72-en-overwritten-toast.png` });
  await openLibraryManager(loc);
  await topModal(loc).locator('.library-grid .library-item').first().hover();
  await loc.screenshot({ path: `${SHOTS}/73-en-library-restore-button.png` });
  await topModal(loc).locator('.library-item .restore').click();
  await loc.waitForTimeout(300);
  const ct = await topModal(loc).locator('h2').first().textContent();
  check('English：前の版に戻すの確認', /Restore previous version/.test(ct ?? ''), ct ?? '');
  await loc.screenshot({ path: `${SHOTS}/74-en-restore-confirm.png` });
  await topModal(loc).locator('footer button.primary').click();
  await loc.waitForTimeout(600);
  check('English：前の版に戻る', (await libPng(loc, lid)) === png1);
  await loc.context().close();
}

console.log('== 30. 3 回続けての衝突・回復待ちのアイコン（ダミーのホスト）');
{
  const page = await newPage();
  const id = await seedLibraryIcon(page);
  await openFromLibrary(page);
  await page.click('.icon-paint-edit');
  await page.waitForSelector('.paint-canvas');
  await page.waitForTimeout(400);
  await setPrimary(page, '#00aa00');
  await click(page, 16, 3, 9);
  await finishPaint(page);
  await page.locator('.icon-options input[type=checkbox]').last().check();
  const png0 = await libPng(page, id);
  await lib(page, 'hook.conflictAlways(true);');
  await apply(page);
  await page.waitForTimeout(500);
  const labelsOf = async () => topModal(page).locator('footer button').allTextContents();
  const first = await labelsOf();
  check('1 回目の衝突：［それでも上書き］がある', first.some((l) => /それでも上書き/.test(l)), first.join('|'));
  await topModal(page).locator('footer button:has-text("それでも上書き")').click();
  await page.waitForTimeout(500);
  const second = await labelsOf();
  check('2 回目の衝突：［それでも上書き］がある', second.some((l) => /それでも上書き/.test(l)), second.join('|'));
  await topModal(page).locator('footer button:has-text("それでも上書き")').click();
  await page.waitForTimeout(500);
  const third = await labelsOf();
  const msg = await topModal(page).locator('.modal-message').textContent();
  check('3 回目の衝突：［それでも上書き］は出ず、［別のアイコンとして保存］と［保存しない］だけ', !third.some((l) => /それでも上書き/.test(l)) && third.some((l) => /別のアイコン/.test(l)) && third.some((l) => /保存しない/.test(l)) && /また変更/.test(msg ?? ''), `${third.join('|')} / ${msg}`);
  await page.screenshot({ path: `${SHOTS}/80-third-conflict.png` });
  await topModal(page).locator('footer button:has-text("保存しない")').click();
  await page.waitForTimeout(400);
  check('保存しないを選ぶと、ライブラリのアイコンは書き換わらない', (await libPng(page, id)) === png0);
  await lib(page, 'hook.conflictAlways(false);');

  // 回復待ち：一覧の前の版は「準備中」で押せず、開くと回復の方法を選べる
  await lib(page, `hook.setPending('${id}');`);
  await openLibraryManager(page);
  await topModal(page).locator('.library-grid .library-item').first().hover();
  const prep = await page.evaluate(() => { const b = document.querySelector('.library-item .recover'); return { recover: b ? { disabled: b.disabled, title: b.title } : null, restore: document.querySelectorAll('.library-item .restore').length }; });
  check('回復待ちのアイコンは、［前の版に戻す］の代わりに［回復］が出て、前の版は準備中と分かる', prep.recover !== null && !prep.recover.disabled && /準備中/.test(prep.recover.title) && prep.restore === 0, JSON.stringify(prep));
  await page.screenshot({ path: `${SHOTS}/81-preparing.png` });
  // 管理の一覧（ツール）から、回復の方法を選べる（説明に、何が残るかが書いてある）
  await topModal(page).locator('.library-item .recover').click();
  await page.waitForTimeout(300);
  const mt = await topModal(page).locator('h2').first().textContent();
  const mm = await topModal(page).locator('.modal-message').textContent();
  check('管理の一覧からも回復の方法を選べ、どれを選んでも何が残るかが書いてある', /途中で止まっています/.test(mt ?? '') && /消えません/.test(mm ?? '') && /quarantine/.test(mm ?? '') && /最後の手段は、アイコンの削除/.test(mm ?? '') && /\.quarantine へ残ります/.test(mm ?? ''), `${mt} / ${mm}`);
  await page.screenshot({ path: `${SHOTS}/84-manager-recover.png` });
  const optsNormal = await topModal(page).locator('footer button').allTextContents();
  check('出口が使えるときは、「保存前の版に戻す」だけが出る（「今の状態を使う」は無い）', optsNormal.some((o) => /保存前の版/.test(o)) && !optsNormal.some((o) => /今の状態/.test(o)), optsNormal.join('|'));
  await topModal(page).locator('footer button:has-text("キャンセル")').click();
  await page.waitForTimeout(300);
  // 一覧を開いたあとに状態が変わっていた場合：回復の選択肢の前に、状態を分けて知らせる（一覧の［回復］を押した時点で取り直す）
  const toasts = async () => (await page.locator('.toast, [role=status]').allTextContents()).join('');
  await lib(page, `hook.setPending('${id}', false);`);
  await topModal(page).locator('.library-grid .library-item').first().hover();
  await topModal(page).locator('.library-item .recover').click();
  await page.waitForTimeout(500);
  check('回復待ちが解けたあとの［回復］は、選択肢を出さず「回復されました」と知らせ、一覧を取り直す', (await toasts()).includes('回復されました') && (await page.locator('.library-item .recover').count()) === 0 && (await topModal(page).locator('footer button:has-text("保存前の版に戻す")').count()) === 0);
  await lib(page, `hook.setPending('${id}');`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await openLibraryManager(page);
  await lib(page, `hook.setBusy('${id}');`);
  await topModal(page).locator('.library-grid .library-item').first().hover();
  await topModal(page).locator('.library-item .recover').click();
  await page.waitForTimeout(500);
  check('ほかで保存中のときの［回復］は、選択肢を出さず「ほかで保存中です」と知らせ、回復待ちのまま', (await toasts()).includes('ほかで保存中です') && (await page.locator('.library-item .recover').count()) === 1 && (await topModal(page).locator('footer button:has-text("保存前の版に戻す")').count()) === 0);
  await lib(page, `hook.setBusy('${id}', false);`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await openLibraryManager(page);
  // 退避が壊れている・journal が読めないとき：出口は出さず、フォルダを手で確かめてもらう
  await lib(page, `hook.setPending('${id}', true, true);`);
  await topModal(page).locator('.library-grid .library-item').first().hover();
  await topModal(page).locator('.library-item .recover').click();
  await page.waitForTimeout(400);
  const optsNo = await topModal(page).locator('footer button').allTextContents();
  const msgNo = await topModal(page).locator('.modal-message').textContent();
  check('出口が使えないときは、出口の操作が出ず、フォルダと残す・消すの案内が出る', !optsNo.some((o) => /保存前の版|今の状態/.test(o)) && /自動では回復できません/.test(msgNo ?? '') && /次のフォルダを手で確認/.test(msgNo ?? '') && /\.next/.test(msgNo ?? '') && /\.previous/.test(msgNo ?? '') && /quarantine/.test(msgNo ?? ''), `${optsNo.join('|')} / ${msgNo}`);
  await page.screenshot({ path: `${SHOTS}/85-no-exit.png` });
  await topModal(page).locator('footer button:has-text("閉じる")').click();
  await page.waitForTimeout(300);
  check('出口が使えないときに閉じても、回復待ちのまま（勝手に変わらない）', (await page.locator('.library-item .recover').count()) === 1);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await lib(page, `hook.setPending('${id}');`);
  await openLibraryManager(page);
  await topModal(page).locator('.library-grid .library-item').first().hover();
  await topModal(page).locator('.library-item .recover').click();
  await page.waitForTimeout(400);
  // ［回復を試みる］は、回復できなければ回復待ちのまま（本物のホストと同じ）。失敗の通知が出る
  await topModal(page).locator('footer button.primary').click();
  await page.waitForTimeout(500);
  check('［回復を試みる］で回復できないときは、失敗を知らせ、回復待ちのまま', (await page.locator('.library-item .recover').count()) === 1 && (await page.locator('.toast, [role=status]').allTextContents()).join('').includes('まだ回復できませんでした'));
  // ［保存前の版に戻す］で抜ける
  await topModal(page).locator('.library-grid .library-item').first().hover();
  await topModal(page).locator('.library-item .recover').click();
  await page.waitForTimeout(300);
  await topModal(page).locator('footer button:has-text("保存前の版に戻す")').click();
  await page.waitForTimeout(500);
  check('［保存前の版に戻す］で、準備中の表示が消え、前の版の操作が戻る', (await page.locator('.library-item .recover').count()) === 0);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await lib(page, `hook.setPending('${id}');`);
  await openFromLibrary(page);
  const ttl = await topModal(page).locator('h2').first().textContent();
  const opts = await topModal(page).locator('footer button').allTextContents();
  check('回復待ちのアイコンを選ぶと、回復の方法（回復を試みる・保存前の版に戻す）を選べる', /途中で止まっています/.test(ttl ?? '') && opts.some((o) => /回復を試みる/.test(o)) && opts.some((o) => /保存前の版/.test(o)) && !opts.some((o) => /今の状態/.test(o)), `${ttl} / ${opts.join('|')}`);
  await page.screenshot({ path: `${SHOTS}/82-pending-choice.png` });
  await topModal(page).locator('footer button:has-text("保存前の版に戻す")').click();
  await page.waitForTimeout(900);
  check('［保存前の版に戻す］のあと、アイコンエディタで開ける', (await page.locator('.library-mode').count()) === 1);
  await page.context().close();

  // 回復待ちの一覧を開いたあとに、アイコンが消えていた場合：「見つかりません」と知らせ、選択肢は出さない
  const gone = await newPage();
  const gid = await seedLibraryIcon(gone);
  await lib(gone, `hook.setPending('${gid}');`);
  await openLibraryManager(gone);
  await lib(gone, `hook.remove('${gid}');`);
  await topModal(gone).locator('.library-grid .library-item').first().hover();
  await topModal(gone).locator('.library-item .recover').click();
  await gone.waitForTimeout(500);
  check('回復待ちのアイコンが消えていたときの［回復］は、「見つかりません」と知らせ、選択肢を出さず、一覧から外す', (await gone.locator('.toast, [role=status]').allTextContents()).join('').includes('見つかりません') && (await topModal(gone).locator('footer button:has-text("保存前の版に戻す")').count()) === 0 && (await topModal(gone).locator('.library-grid .library-item').count()) === 0);
  await gone.context().close();

  // English
  const en = await newPage({ en: true });
  const eid = await seedLibraryIcon(en);
  await lib(en, `hook.setPending('${eid}');`);
  await openFromLibrary(en);
  const et = await topModal(en).locator('h2').first().textContent();
  check('English：回復待ちの選択', /The last save stopped halfway/.test(et ?? ''), et ?? '');
  await en.screenshot({ path: `${SHOTS}/83-en-pending-choice.png` });
  await en.context().close();
}

// ---------------------------------------------------------------------------------------------
// 0.5.0 第 2 回：グラデーション・縁取り・影（SPEC §27）
async function setSecondary(page, hex) {
  await page.locator('#paint-tab-colors').click();
  await page.locator('.paint-swatch[data-which="secondary"]').click();
  const input = page.locator('.paint-side .cp-hex');
  await input.fill(hex);
  await input.press('Enter');
  await page.locator('.paint-swatch[data-which="primary"]').click();
  await page.locator('.paint-stage').focus();
}
const decodeUrl = (page, url) => page.evaluate(async (u) => { const i = new Image(); i.src = u; await i.decode(); const c = document.createElement('canvas'); c.width = i.naturalWidth; c.height = i.naturalHeight; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(i, 0, 0); return { width: c.width, height: c.height, data: Array.from(x.getImageData(0, 0, c.width, c.height).data) }; }, url);
/** ペイント画面の実寸プレビュー（見た目。縁取り・影のプレビューも含む）の画素。 */
const paintPreview = async (page) => {
  // 実寸プレビューは、変更のあと少し遅れて（60ms の間引き）作り直される。最初の文字を描くときは、システムのフォントを読み込むので、さらに遅れることがある
  await page.waitForFunction(() => !![...document.querySelectorAll('.modal-backdrop')].at(-1)?.querySelector('.paint-previews img'), undefined, { polling: 100, timeout: 15000 });
  return decodeUrl(page, await page.evaluate(() => [...document.querySelectorAll('.modal-backdrop')].at(-1).querySelector('.paint-previews img').src));
};

console.log('== 31. グラデーション：灰色のアイコンを焼き込み → 透明部分を守る → 前景色 → 背景色 → 形の外は透明のまま');
{
  const page = await newPage();
  await openIconEditor(page);
  // アイコン集の灰色のアイコンに見立てた、灰色の丸（外は透明）
  const png = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = c.height = 48;
    const x = c.getContext('2d'); x.fillStyle = '#424242'; x.beginPath(); x.arc(24, 24, 20, 0, Math.PI * 2); x.fill();
    return c.toDataURL('image/png').split(',')[1];
  });
  await page.locator('.icon-sources input[type=file]:not([webkitdirectory])').setInputFiles({ name: 'gray.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await page.waitForTimeout(700);
  await page.click('.icon-paint-edit');
  await page.waitForSelector('.paint-canvas');
  await page.waitForTimeout(600);
  const N = Number((await page.locator('.paint-info').textContent()).match(/キャンバス (\d+)/)?.[1]);
  await setPrimary(page, '#ff0000');
  await setSecondary(page, '#0000ff');
  await page.keyboard.press('/');
  await page.keyboard.press('Shift+G');
  check('Shift+G でグラデーションのツールになる', (await page.locator('.paint-stage').getAttribute('data-tool')) === 'gradient');
  check('道具の行に、種類・色・段の選択欄が出る', (await page.locator('[data-gradient-kind]:visible').count()) === 1 && (await page.locator('[data-gradient-end]:visible').count()) === 1 && (await page.locator('[data-gradient-dither]:visible').count()) === 1);
  // ドラッグの途中：プレビューが出て、線のつまみ（canvas の上）がある。離すまでは履歴に積まれない
  const a = await cell(page, 0, Math.floor(N / 2), N);
  const b = await cell(page, N - 1, Math.floor(N / 2), N);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 4 });
  const mid = await paintPreview(page);
  await page.screenshot({ path: `${SHOTS}/90-gradient-drag.png` });
  check('ドラッグ中から、絵にグラデーションが見える（プレビュー）', (() => { const k = mid.width / N; const l = rgbaAt(mid, Math.round(0.25 * N) * k, Math.floor(N / 2) * k); return l[3] > 0; })());
  await page.mouse.up();
  await page.screenshot({ path: `${SHOTS}/91-gradient-done.png` });
  await finishPaint(page);
  await apply(page);
  const out = await storedPixels(page);
  const k = out.width / N;
  const at = (fx, fy) => rgbaAt(out, Math.floor(fx * N) * k, Math.floor(fy * N) * k);
  const left = at(0.25, 0.5);
  const right = at(0.75, 0.5);
  check('形の中：左は赤寄り、右は青寄り（前景色 → 背景色）', left[0] > left[2] && right[2] > right[0] && left[3] === 255 && right[3] === 255, `${left} ${right}`);
  check('形の外は透明のまま（透明部分を守る）', at(0.02, 0.5)[3] === 0 && at(0.98, 0.5)[3] === 0 && at(0.5, 0.02)[3] === 0 && at(0.02, 0.02)[3] === 0, `${at(0.02, 0.5)} ${at(0.5, 0.02)}`);
  await page.close();
}

console.log('== 32. 縁取り 1 と影 (1,1)：プレビュー → 適用 → 完了 → ブックの画像');
{
  const page = await newPage();
  await selectImageButton(page);
  await openIconEditor(page);
  await drawNew(page, 16);
  const S = 16;
  await setPrimary(page, '#ff0000');
  await page.keyboard.press('p');
  await click(page, S, 8, 8);
  await page.locator('#paint-tab-image').click();
  check('［画像］タブに「縁取り・影」の区画が出る（既定は閉じている）', (await page.locator('.paint-fx:visible').count()) === 1 && (await page.locator('.paint-fx').getAttribute('open')) === null);
  // :visible は、スクロールで隠れていても真になる。要素の矩形が、タブの中身の枠に入っているかを確かめる
  const inFrame = (what) => page.evaluate((w) => { const el = w === 'summary' ? document.querySelector('.paint-fx > summary') : [...document.querySelectorAll('.paint-image button')].find((e) => e.textContent.trim() === w); if (!el) return false; const h = el.getBoundingClientRect(); const b = document.querySelector('.paint-tabbody').getBoundingClientRect(); return h.height > 0 && h.top >= b.top - 1 && h.bottom <= b.bottom + 1; }, what);
  check('閉じた状態でも、［すべて選択］と、最後の行の［余白をカット］が表示領域に入っている（1366×700。押し出されない）', (await inFrame('すべて選択')) && (await inFrame('余白をカット')));
  await page.locator('.paint-fx > summary').click();
  // この節は、作業中のレイヤーの中に直接書く動き（0.5.1 から変わらない）を確かめる：新しいレイヤーに作る（0.6.0 の既定）は切る。新しいレイヤーに作る動きは 54e
  await page.locator('[data-fx="new-layer"]').uncheck();
  check('見出しを押すと開く', (await page.locator('.paint-fx').getAttribute('open')) !== null && (await page.locator('[data-fx="outline-preview"]:visible').count()) === 1);
  const px0 = await paintPreview(page);
  const k = px0.width / S;
  const cellAt = (px, x, y) => rgbaAt(px, x * k, y * k);
  check('プレビューの前：まわりは透明', cellAt(px0, 7, 8)[3] === 0);
  await page.locator('[data-fx="outline-preview"]:visible').click();
  await page.waitForTimeout(250);
  const pv = await paintPreview(page);
  check('縁取りのプレビュー：まわりが白になる（絵そのものは、まだ変わらない）', same(cellAt(pv, 7, 8), [255, 255, 255, 255]) && same(cellAt(pv, 8, 8), [255, 0, 0, 255]));
  // Esc でプレビューを捨てる（ダイアログは閉じない）
  await page.locator('.paint-stage').focus();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  check('Esc でプレビューを捨てる（ダイアログは開いたまま）', (await page.locator('.paint-canvas').count()) === 1 && cellAt(await paintPreview(page), 7, 8)[3] === 0);
  await page.locator('[data-fx="outline-apply"]:visible').click();
  await page.waitForTimeout(250);
  const undoTitle = await page.locator('.paint-undo').getAttribute('title');
  check('［適用］で縁取りが付く（元に戻すの表示が「縁取り」になる＝履歴が 1 つ増えた）', same(cellAt(await paintPreview(page), 7, 8), [255, 255, 255, 255]) && /縁取り/.test(undoTitle ?? ''), undoTitle ?? '');
  await page.locator('[data-fx="shadow-preview"]:visible').click();
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${SHOTS}/92-fx-preview.png` });
  const sp = await paintPreview(page);
  check('影のプレビュー：右下に黒（不透明度 40%）が出る', cellAt(sp, 10, 10)[3] > 90 && cellAt(sp, 10, 10)[3] < 115 && cellAt(sp, 10, 10)[0] === 0, `${cellAt(sp, 10, 10)}`);
  // プレビューしたまま［完了］：確認が出て、［適用して完了］で影が付く
  await topModal(page).locator('footer button.primary').click();
  await page.waitForTimeout(400);
  const title = await topModal(page).locator('h2').first().textContent();
  check('プレビュー中の［完了］は、縁取り・影の確認を出す', /縁取り・影をプレビューしたまま/.test(title ?? ''), title ?? '');
  await page.screenshot({ path: `${SHOTS}/93-fx-confirm.png` });
  await topModal(page).locator('footer button:has-text("適用して完了")').click();
  await page.waitForTimeout(500);
  await apply(page);
  const out = await storedPixels(page);
  const ko = out.width / S;
  const o = (x, y) => rgbaAt(out, x * ko, y * ko);
  check('ブックの画像：中身は赤のまま', same(o(8, 8), [255, 0, 0, 255]), `${o(8, 8)}`);
  check('ブックの画像：縁取り（白）が 1 画素ぶん外側に付く', same(o(7, 8), [255, 255, 255, 255]) && same(o(9, 9), [255, 255, 255, 255]) && o(6, 8)[3] === 0, `${o(7, 8)} ${o(6, 8)}`);
  check('ブックの画像：影（黒・不透明度 40%）が右下にずれて付く', o(10, 10)[3] >= 100 && o(10, 10)[3] <= 104 && o(10, 10)[0] === 0 && o(11, 11)[3] === 0, `${o(10, 10)} ${o(11, 11)}`);
  await page.close();
}

console.log('== 33. 英語の画面：グラデーション・縁取り・影');
{
  const page = await newPage({ en: true });
  await openIconEditor(page);
  await drawNew(page, 16);
  await page.keyboard.press('Shift+G');
  const labels = await page.locator('[data-gradient-kind]:visible option, [data-gradient-end]:visible option, [data-gradient-dither]:visible option').allTextContents();
  check('English：グラデーションの選択肢が英語', labels.join('|') === 'Linear|Radial|Primary → Secondary|Primary → Transparent|Smooth|Dither (for pixel art)', labels.join('|'));
  await page.screenshot({ path: `${SHOTS}/94-en-gradient.png` });
  await page.locator('#paint-tab-image').click();
  const h3 = await page.locator('.paint-fx:visible > summary').textContent();
  check('English：「縁取り・影」の区画', h3 === 'Outline / Shadow', h3 ?? '');
  await page.locator('.paint-fx > summary').click();
  const clipped = await page.evaluate(() => [...document.querySelectorAll('.paint-fx .paint-slider-label')].filter((e) => e.scrollWidth > e.clientWidth + 0.5).map((e) => e.textContent));
  check('English：縁取り・影のラベルが列からはみ出さない', clipped.length === 0, clipped.join(','));
  const inView = await page.evaluate(() => { const h = document.querySelector('.paint-fx > summary').getBoundingClientRect(); const b = document.querySelector('.paint-tabbody').getBoundingClientRect(); return h.top >= b.top - 1 && h.bottom <= b.bottom + 1; });
  check('English：見出しが見える', inView);
  await page.screenshot({ path: `${SHOTS}/95-en-fx.png` });
  await page.close();
}

console.log('== 34. 縁取り・影：選択が絵の外のときの［適用］は見える形で断る／区画を閉じるとプレビューを捨てる／ダイアログを開いた直後は閉じている');
{
  const page = await newPage();
  await openIconEditor(page);
  await drawNew(page, 16);
  const S = 16;
  await setPrimary(page, '#ff0000');
  await page.keyboard.press('p');
  await drag(page, S, [[7, 7], [9, 9]]);
  await page.keyboard.press('m');
  await drag(page, S, [[6, 6], [10, 10]]);
  // 選択の中をつかんで、絵の外（右）へ動かす
  await drag(page, S, [[8, 8], [26, 8]]);
  await page.locator('#paint-tab-image').click();
  check('ダイアログを開いた直後の区画は閉じている', (await page.locator('.paint-fx').getAttribute('open')) === null);
  await page.locator('.paint-fx > summary').click();
  await page.locator('[data-fx="outline-apply"]:visible').click();
  await page.waitForTimeout(300);
  const live = (await page.locator('.modal-backdrop').last().locator('.paint-editor > .sr-only[aria-live]').textContent()) ?? '';
  check('断られたとき、画面に見える表示が出る', (await page.locator('.paint-fx-refused:visible').count()) === 1 && /絵の外/.test((await page.locator('.paint-fx-refused').textContent()) ?? ''));
  check('断られたとき、読み上げに「付けました」は出ない', !/付けました/.test(live) && /絵の外/.test(live), live);
  await page.screenshot({ path: `${SHOTS}/96-fx-refused.png` });
  // 状況が変われば、警告もそれに合わせて消える／出る（そのときの状態から決める）
  const refusedShown = () => page.locator('.paint-fx-refused').evaluate((e) => !e.hidden);
  check('警告は 1 つの区画に 1 つで、role="alert" ではない（読み上げが二重にならない）', (await page.locator('.paint-fx-refused').getAttribute('role')) === null);
  await page.locator('[data-fx="cancel"]:visible').click();
  check('［プレビューをやめる］のあとも、まだ絵の外なので警告は残る', await refusedShown());
  await page.locator('#paint-tab-colors').click();
  await page.locator('#paint-tab-image').click();
  check('タブを行き来しても、状態（まだ絵の外）に合わせて警告が出る', await refusedShown());
  await page.locator('.paint-stage').focus();
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(250);
  check('Ctrl+Z で選択が絵の中に戻ると、警告が消える', !(await refusedShown()));
  await page.keyboard.press('Control+y');
  await page.waitForTimeout(250);
  check('Ctrl+Y でまた絵の外へ出ると、警告が出る', await refusedShown());
  await page.close();

  const p2 = await newPage();
  await openIconEditor(p2);
  await drawNew(p2, 16);
  await setPrimary(p2, '#ff0000');
  await p2.keyboard.press('p');
  await click(p2, 16, 8, 8);
  await p2.locator('#paint-tab-image').click();
  await p2.locator('.paint-fx > summary').click();
  await p2.locator('[data-fx="outline-preview"]:visible').click();
  await p2.waitForTimeout(250);
  const k = (await paintPreview(p2)).width / 16;
  check('プレビューが出る', (await paintPreview(p2)).data[((8 * k * (16 * k)) + 7 * k) * 4 + 3] === 255);
  await p2.locator('.paint-fx > summary').click();
  await p2.waitForTimeout(250);
  const px = await paintPreview(p2);
  check('区画を閉じると、プレビューを捨てる', px.data[((8 * k * (16 * k)) + 7 * k) * 4 + 3] === 0);
  await p2.keyboard.press('Escape');
  await p2.close();
}

// ---------------------------------------------------------------------------------------------
// 0.5.2 第 3 回：スタンプ・文字（SPEC §28）
/** 書類に見立てた、灰色の絵（外は透明）を取り込んで、ペイント画面を開く。キャンバスの大きさを返す。 */
async function openPaintOnDocument(page) {
  await openIconEditor(page);
  const png = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = c.height = 32;
    const x = c.getContext('2d'); x.fillStyle = '#9a9a9a'; x.fillRect(5, 2, 22, 28); x.fillStyle = '#6a6a6a'; x.fillRect(9, 8, 14, 2); x.fillRect(9, 13, 14, 2); x.fillRect(9, 18, 14, 2);
    return c.toDataURL('image/png').split(',')[1];
  });
  await page.locator('.icon-sources input[type=file]:not([webkitdirectory])').setInputFiles({ name: 'doc.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await page.waitForTimeout(700);
  await page.click('.icon-paint-edit');
  await page.waitForSelector('.paint-canvas');
  await page.waitForTimeout(600);
  return Number((await page.locator('.paint-info').textContent()).match(/キャンバス (\d+)|Canvas (\d+)/)?.slice(1).find(Boolean));
}
const placedAt = async (page) => (await page.locator('.paint-stage').getAttribute('data-placed-at')).split(',').map(Number);
const placedKind = (page) => page.locator('.paint-stage').getAttribute('data-placed');
const liveText = async (page) => (await page.locator('.paint-editor > .sr-only[aria-live]').textContent()) ?? '';
/** キャンバスの上の小数の座標（画素の左上が整数）の、画面上の位置。 */
const ptF = (page, S, fx, fy) => cell(page, fx - 0.5, fy - 0.5, S);
const undoTitle = (page) => page.locator('.paint-undo').getAttribute('title');
/** アイコン集のダイアログを開いて、最初の検索結果のアイコンをスタンプに置く（スタンプのツールを選んでいる状態から）。 */
async function pickIconStamp(page, query = 'settings') {
  await page.waitForSelector('.fluent-search');
  await page.locator('.fluent-search').fill(query);
  await page.waitForTimeout(900);
  await page.locator('.fluent-item').first().click();
  await page.locator('.modal-backdrop').last().locator('button.primary:has-text("置く")').click();
  await page.waitForTimeout(900);
}
const inkBox = (px, pred) => {
  let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1, n = 0;
  for (let y = 0; y < px.height; y++) for (let x = 0; x < px.width; x++) { if (pred(rgbaAt(px, x, y))) { n++; x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); } }
  return { n, x0, y0, x1, y1 };
};

console.log('== 35. スタンプ：書類のアイコンを焼き込み → アイコン集の歯車（右下・すき間 1）→ ドラッグ・つまみ・数値・色 → Enter → Ctrl+Z → Ctrl+Y → 完了');
{
  const page = await newPage();
  const N = await openPaintOnDocument(page);
  const before = await paintPreview(page);
  await page.keyboard.press('s');
  await page.waitForSelector('.fluent-search');
  const note = (await page.locator('.fluent-preview p.muted').first().textContent()) ?? '';
  check('スタンプのツールを選ぶと、アイコン集が開く（説明はスタンプ用：「置く」）', /置く/.test(note) && !/アイコンエディタが開き/.test(note), note);
  await pickIconStamp(page);
  check('置くと、置いているスタンプになる（ツールはスタンプ）', (await placedKind(page)) === 'stamp' && (await page.locator('.paint-stage').getAttribute('data-tool')) === 'stamp');
  check('スタンプの注意の欄は、読み上げる欄（role）ではない（読み上げは 1 つだけ。二重にならない）', (await page.locator('.paint-place-note').evaluateAll((els) => els.every((e) => e.getAttribute('role') === null))) === true);
  const size0 = Math.round(N * 0.55);
  const [x0, y0, s0, a0] = await placedAt(page);
  check('既定：大きさはキャンバスの 55%、位置は右下、角度 0', s0 === size0 && x0 === N - size0 && y0 === N - size0 && a0 === 0, `${x0},${y0},${s0},${a0}`);
  check('道具の行：大きさ・回転の数値が出て、すき間は 1 画素', (await page.locator('[data-place="size"]:visible').inputValue()) === String(size0) && (await page.locator('[data-place="angle"]:visible').inputValue()) === '0' && (await page.locator('select[data-place="gap"]:visible').inputValue()) === '1');
  const afterPlace = await paintPreview(page);
  check('置いている間は、実寸プレビューに出る（絵は変わって見える）が、取り消し履歴は「スタンプを置く」の 1 手', !same(afterPlace.data, before.data) && /スタンプを置く/.test((await undoTitle(page)) ?? ''), (await undoTitle(page)) ?? '');
  await page.screenshot({ path: `${SHOTS}/100-stamp-placed.png` });

  // 中をドラッグして動かす（2 画素左・1 画素上）
  const cx = x0 + s0 / 2;
  const cy = y0 + s0 / 2;
  const from = await ptF(page, N, cx, cy);
  const to = await ptF(page, N, cx - 2, cy - 1);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
  const [x1, y1] = await placedAt(page);
  check('中をドラッグすると動く（2 画素左・1 画素上）', x1 === x0 - 2 && y1 === y0 - 1, `${x1},${y1}`);
  // 右下の隅のつまみを外へドラッグ：大きくなる（中心は保つ）
  const corner = await ptF(page, N, x1 + s0, y1 + s0);
  const outer = await ptF(page, N, x1 + s0 + 2, y1 + s0 + 2);
  await page.mouse.move(corner.x, corner.y);
  await page.mouse.down();
  await page.mouse.move(outer.x, outer.y, { steps: 4 });
  await page.mouse.up();
  const [x2, y2, s2] = await placedAt(page);
  check('隅のつまみで大きくなる。中心は動かない', s2 > s0 && Math.abs(x2 + s2 / 2 - (x1 + s0 / 2)) <= 1 && Math.abs(y2 + s2 / 2 - (y1 + s0 / 2)) <= 1, `${x2},${y2},${s2}`);
  // 回転のつまみを、真右へ（Shift なしでも 90°：中心から水平）
  const c2x = x2 + s2 / 2;
  const c2y = y2 + s2 / 2;
  const handle = await ptF(page, N, c2x, c2y - (s2 / 2 + 2));
  const right = await ptF(page, N, c2x + 8, c2y);
  await page.mouse.move(handle.x, handle.y);
  await page.mouse.down();
  await page.mouse.move(right.x, right.y, { steps: 4 });
  await page.mouse.up();
  const [, , , a3] = await placedAt(page);
  check('回転のつまみで回る（真右＝90°）', a3 === 90, `${a3}`);
  // 数値で直す：大きさ 12・回転 -45
  await page.locator('[data-place="size"]:visible').fill('12');
  await page.locator('[data-place="angle"]:visible').fill('-45');
  await page.waitForTimeout(150);
  const [, , s4, a4] = await placedAt(page);
  check('数値の欄で、大きさと回転を直せる', s4 === 12 && a4 === -45, `${s4},${a4}`);
  await page.locator('.paint-stage').focus();
  await page.keyboard.press('.');
  const [, , , a5] = await placedAt(page);
  check('. キーで 15° 回る（-45 → -30）', a5 === -30, `${a5}`);
  await page.locator('[data-place="center"]:visible').click();
  await page.locator('[data-place="angle"]:visible').fill('0');
  await page.locator('[data-place="size"]:visible').fill('14');
  await page.waitForTimeout(100);
  // 色：前景色を赤にして［前景色にする］
  await setPrimary(page, '#ff0000');
  check('前景色を変えただけでは、スタンプの色は変わらない（元の色）', (await page.locator('[data-place="original"]:visible').getAttribute('aria-pressed')) === 'true');
  await page.locator('[data-place="tint"]:visible').click();
  await page.waitForTimeout(150);
  const tinted = await paintPreview(page);
  const red = inkBox(tinted, (c) => c[3] === 255 && c[0] === 255 && c[1] === 0 && c[2] === 0);
  check('［前景色にする］で、スタンプが前景色（赤）の 1 色になる', red.n > 20, `${red.n}`);
  await page.screenshot({ path: `${SHOTS}/101-stamp-edited.png` });
  const preCommitHistoryTitle = (await undoTitle(page)) ?? '';

  // 確定（Enter）→ 元に戻す 1 回で、置く前の絵に戻る → やり直し
  await page.locator('.paint-stage').focus();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  check('Enter で確定する（置いているものはなくなる）。元に戻すの表示は「スタンプの確定」', (await placedKind(page)) === '' && /スタンプの確定/.test((await undoTitle(page)) ?? ''), `${await placedKind(page)} ${await undoTitle(page)} / ${preCommitHistoryTitle}`);
  const committed = await paintPreview(page);
  check('確定した絵は、置いている間の見た目と同じ', same(committed.data, tinted.data));
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(200);
  const undone = await paintPreview(page);
  check('確定のあとの元に戻すは 1 回で、置く前の絵に戻る（置き方の手を何度も戻さない）', same(undone.data, before.data) && (await placedKind(page)) === '' && (await page.locator('.paint-undo').isDisabled()));
  await page.keyboard.press('Control+y');
  await page.waitForTimeout(200);
  check('やり直しで、確定した絵に戻る', same((await paintPreview(page)).data, committed.data));
  // すき間：スタンプの形の 1 画素外側の、書類の画素が消えている
  const k = committed.width / N;
  let carved = 0;
  for (let y = 0; y < committed.height; y++) for (let x = 0; x < committed.width; x++) if (before.data[(y * before.width + x) * 4 + 3] === 255 && committed.data[(y * committed.width + x) * 4 + 3] === 0) carved++;
  check('すき間 1：スタンプのまわりの書類の画素が、透明になっている', carved > 8, `${carved}`);
  await finishPaint(page);
  await apply(page);
  const out = await storedPixels(page);
  const outRed = inkBox(out, (c) => c[3] === 255 && c[0] === 255 && c[1] === 0 && c[2] === 0);
  check('ブックの画像：赤いスタンプが、書類の上（中央）に入っている', outRed.n > 20 && outRed.x0 >= out.width * 0.2 && outRed.x1 <= out.width * 0.8, JSON.stringify(outRed));
  check('ブックの画像：書類のほかの部分（スタンプから離れた所）は残っている', rgbaAt(out, Math.round(out.width * 0.2), Math.round(out.height * 0.12))[3] === 255);
  await page.close();
}

console.log('== 35b. スタンプ：ライブラリのアイコンを（元の色で）置く／ライブラリが空のときは選べず、置いたと知らせない');
{
  const empty = await newPage();
  await openPaintOnDocument(empty);
  await empty.keyboard.press('s');
  await empty.waitForSelector('.fluent-search');
  await empty.keyboard.press('Escape');
  await empty.waitForTimeout(500);
  check('アイコン集を選ばずに閉じると、スタンプは置かれない。見える表示と読み上げで知らせる', (await placedKind(empty)) === '' && /選んでください/.test((await empty.locator('.paint-place-note:visible').first().textContent()) ?? '') && /選びませんでした/.test(await liveText(empty)), await liveText(empty));
  await empty.locator('[data-place="pick-library"]:visible').click();
  await empty.waitForTimeout(700);
  check('ライブラリが空のときは、空の案内（「ライブラリは空です」）が出る', (await topModal(empty).locator('.library-empty').count()) === 1);
  await empty.keyboard.press('Escape');
  await empty.waitForTimeout(500);
  check('ライブラリを選ばずに閉じても、置いたと知らせない（スタンプは置かれない）', (await placedKind(empty)) === '' && !/置きました/.test(await liveText(empty)), await liveText(empty));
  await empty.context().close();

  const page = await newPage();
  const id = await seedLibraryIcon(page, '#ff0000');
  check('（準備）ライブラリに赤いアイコンを 1 つ登録', !!id);
  const N = await openPaintOnDocument(page);
  await page.keyboard.press('s');
  await page.waitForSelector('.fluent-search');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  await page.locator('[data-place="pick-library"]:visible').click();
  await page.waitForSelector('.library-grid .library-item');
  await page.locator('.library-grid .library-item').first().click({ position: { x: 14, y: 20 } });
  await page.waitForTimeout(900);
  check('ライブラリのアイコンを選ぶと、スタンプとして置かれる（元の色のまま）', (await placedKind(page)) === 'stamp' && (await page.locator('[data-place="original"]:visible').getAttribute('aria-pressed')) === 'true' && /置きました/.test(await liveText(page)), await liveText(page));
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  const px = await paintPreview(page);
  check('置いたスタンプに、ライブラリのアイコンの赤が入っている', inkBox(px, (c) => c[3] > 0 && c[0] > 200 && c[1] < 60 && c[2] < 60).n > 5);
  await page.keyboard.press('Escape');
  await page.context().close();
}

console.log('== 36. 文字：16px に「済」（なめらか なし・縁取り 1）→ 2 値の画素・インクの左上がクリックした位置／なめらか・太字・長い文字・空・フォント');
{
  const page = await newPage();
  await openIconEditor(page);
  await drawNew(page, 16);
  const S = 16;
  check('フォントの判定：この PC にある IPAGothic は「ある」、ない Yu Gothic UI は「ない」', await page.evaluate(async () => { const m = await import('/src/icon/paint/text.ts'); return m.systemFontAvailable('IPAGothic') && !m.systemFontAvailable('Yu Gothic UI') && m.systemFontAvailable(''); }));
  await page.keyboard.press('t');
  const fontSel = page.locator('select[data-text="font"]:visible');
  check('フォントの選択欄：この PC にない Yu Gothic UI は選べず、「（この PC にありません）」と出る。既定は、あるもの（システムの既定）', (await fontSel.locator('option[value="Yu Gothic UI"]').isDisabled()) && /この PC にありません/.test((await fontSel.locator('option[value="Yu Gothic UI"]').textContent()) ?? '') && (await fontSel.inputValue()) === '');
  await click(page, S, 2, 2);
  await page.waitForTimeout(250);
  check('文字のツールでキャンバスを押すと、入力欄が出てフォーカスが入る', (await page.locator('.paint-text-input').isVisible()) && (await page.evaluate(() => document.activeElement?.className)) === 'paint-text-input');
  await page.keyboard.type('済');
  await page.waitForTimeout(250);
  await page.locator('select[data-text="outline"]:visible').selectOption('1');
  await page.waitForTimeout(200);
  const pv = await paintPreview(page);
  const kk = pv.width / S;
  // 実寸プレビューは出力（16 → 出力 32）の画素。アルファは 0 か 255 だけ（なめらか なし）
  const alphas = new Set(); for (let i = 3; i < pv.data.length; i += 4) alphas.add(pv.data[i]);
  check('なめらか「なし」＋縁取り 1：画素のアルファは 0 と 255 だけ', alphas.size === 2 && alphas.has(0) && alphas.has(255), [...alphas].join(','));
  const gray = inkBox(pv, (c) => c[3] === 255 && c[0] === 0x42 && c[1] === 0x42 && c[2] === 0x42);
  const white = inkBox(pv, (c) => c[3] === 255 && c[0] === 255 && c[1] === 255 && c[2] === 255);
  check('文字は前景色（灰色）で、インクの左上がクリックした位置 (2, 2)', gray.n > 10 && Math.floor(gray.x0 / kk) === 2 && Math.floor(gray.y0 / kk) === 2, JSON.stringify(gray));
  check('縁取り（白）が、文字の外側 1 画素に付く', white.n > 10 && Math.floor(white.x0 / kk) === 1 && Math.floor(white.y0 / kk) === 1, JSON.stringify(white));
  await page.screenshot({ path: `${SHOTS}/102-text-kanji.png` });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  check('Enter で確定：入力欄が消え、取り消し履歴は「文字の確定」の 1 手', !(await page.locator('.paint-text-input').isVisible()) && /文字の確定/.test((await undoTitle(page)) ?? ''), (await undoTitle(page)) ?? '');
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(150);
  check('元に戻す 1 回で、文字を置く前の（空の）絵に戻る', inkBox(await paintPreview(page), (c) => c[3] > 0).n === 0 && (await page.locator('.paint-undo').isDisabled()));
  await page.keyboard.press('Control+y');
  await page.waitForTimeout(150);
  await finishPaint(page);
  await apply(page);
  const out = await storedPixels(page);
  const oa = new Set(); for (let i = 3; i < out.data.length; i += 4) oa.add(out.data[i]);
  check('ブックの画像：なめらか「なし」の文字は、アルファが 0 と 255 だけ（画素のまま）', oa.size === 2, [...oa].join(','));
  await page.close();

  // なめらか（中）・太字・文字数・空
  const p2 = await newPage();
  await openIconEditor(p2);
  await drawNew(p2, 32);
  await p2.keyboard.press('t');
  await click(p2, 32, 3, 3);
  await p2.keyboard.type('CSV');
  await p2.waitForTimeout(250);
  const alphaSet = async () => { const q = await paintPreview(p2); const s = new Set(); let n = 0; for (let i = 3; i < q.data.length; i += 4) { s.add(q.data[i]); if (q.data[i]) n++; } return { s, n }; };
  // 最初の文字を描くときは、システムのフォントを読み込むので、実寸プレビューが出るまで待つ
  await p2.waitForSelector('.paint-previews img');
  await p2.waitForTimeout(300);
  const hard = await alphaSet();
  check('32px の「CSV」：なめらか「なし」は 2 値', hard.s.size === 2, [...hard.s].join(','));
  await p2.locator('.paint-smooth:visible .paint-smooth-btn').nth(2).click();
  await p2.waitForTimeout(250);
  const soft = await alphaSet();
  check('なめらか「中」にすると、アンチエイリアスの中間のアルファが出る（置いている文字にも効く）', soft.s.size > 2, [...soft.s].join(','));
  await p2.locator('.paint-smooth:visible .paint-smooth-btn').nth(0).click();
  await p2.waitForTimeout(250);
  const hard2 = await alphaSet();
  check('なめらか「なし」に戻すと、また 2 値（0 のときはドット）', hard2.s.size === 2 && hard2.n === hard.n);
  await p2.locator('input[data-text="bold"]:visible').check();
  await p2.waitForTimeout(250);
  const bold = await alphaSet();
  check('太字にすると、インクの画素が増える', bold.n > hard.n, `${hard.n} → ${bold.n}`);
  await p2.locator('input[data-text="bold"]:visible').uncheck();
  await p2.locator('input[data-place="px"]:visible').fill('9999');
  await p2.waitForTimeout(150);
  await p2.keyboard.press('Tab');
  await p2.waitForTimeout(150);
  const px1 = await p2.locator('input[data-place="px"]:visible').inputValue();
  check('文字の大きさに 9999 と打って欄を離れると、キャンバスの大きさ（32）に収まった値に戻る（欄に 9999 が残らない）', px1 === '32', px1);
  await p2.locator('input[data-place="px"]:visible').fill('16');
  await p2.locator('.paint-text-input').fill('あ'.repeat(40));
  await p2.waitForTimeout(250);
  const len = await p2.locator('.paint-text-input').evaluate((e) => Array.from(e.value).length);
  check('文字は 32 文字まで（入力欄の maxlength）', len <= 32, `${len}`);
  const note = (await p2.locator('.paint-place-note.warn:visible').first().textContent().catch(() => '')) ?? '';
  check('長い文字は絵からはみ出すので、見える注意が出る（確定すると切れる）', /はみ出した/.test(note), note);
  await p2.screenshot({ path: `${SHOTS}/103-text-long.png` });
  await p2.keyboard.press('Escape');
  await p2.waitForTimeout(250);
  check('Esc で確定する（ダイアログは閉じない）。はみ出した分は切れて、絵の中に収まる', (await placedKind(p2)) === '' && (await p2.locator('.paint-canvas').count()) === 1 && /文字の確定/.test((await undoTitle(p2)) ?? ''));
  await p2.close();

  const p3 = await newPage();
  await openIconEditor(p3);
  await drawNew(p3, 16);
  await p3.keyboard.press('t');
  await click(p3, 16, 4, 4);
  await p3.waitForTimeout(200);
  await p3.keyboard.press('Enter');
  await p3.waitForTimeout(250);
  check('何も打たずに Enter：何も付かず、取り消し履歴を作らず、「確定しました」とは言わない', (await p3.locator('.paint-undo').isDisabled()) && !/確定しました/.test(await liveText(p3)) && /入っていない/.test(await liveText(p3)), await liveText(p3));
  await p3.close();
}

console.log('== 37. 文字：日本語の変換中の Enter・Esc は変換のもの／入力欄の中で P・E などを押してもツールが替わらない／閉じる確認');
{
  const page = await newPage();
  await openIconEditor(page);
  await drawNew(page, 32);
  await page.keyboard.press('t');
  await click(page, 32, 4, 4);
  await page.waitForTimeout(250);
  await page.keyboard.type('pe');
  await page.waitForTimeout(150);
  check('入力欄の中で P・E を押しても、ツールは替わらず、文字として入る', (await page.locator('.paint-stage').getAttribute('data-tool')) === 'text' && (await page.locator('.paint-text-input').inputValue()) === 'pe');
  const modalsBefore = await page.locator('.modal-backdrop').count();
  await page.evaluate(() => {
    const el = document.querySelector('.paint-text-input');
    el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
  });
  check('変換中は、変換中の文字が見える（composing の見た目）', await page.locator('.paint-text-input.composing').count() === 1);
  await page.evaluate(() => {
    const el = document.querySelector('.paint-text-input');
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true, bubbles: true, cancelable: true }));
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 229, isComposing: true, bubbles: true, cancelable: true }));
  });
  await page.waitForTimeout(250);
  check('変換中の Enter・Esc では、確定せず、閉じる確認も出ない（文字は置いたまま・ダイアログも増えない）', (await placedKind(page)) === 'text' && (await page.locator('.modal-backdrop').count()) === modalsBefore && (await page.locator('.paint-canvas').count()) === 1);
  // 変換中の Esc は、isComposing が付かなくても（compositionstart〜compositionend の間なら）確定しない
  await page.evaluate(() => {
    const el = document.querySelector('.paint-text-input');
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  await page.waitForTimeout(200);
  check('compositionstart〜compositionend の間の Esc は、確定しない', (await placedKind(page)) === 'text');
  await page.evaluate(() => {
    const el = document.querySelector('.paint-text-input');
    el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: 'pe' }));
  });
  await page.waitForTimeout(100);
  check('変換が終わると、変換中の見た目が消える', await page.locator('.paint-text-input.composing').count() === 0);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
  check('変換が終わったあとの Enter で確定する', (await placedKind(page)) === '' && /文字の確定/.test((await undoTitle(page)) ?? ''));

  // 置いているものがあるまま × で閉じる：確認が出る
  await page.keyboard.press('t');
  await click(page, 32, 10, 10);
  await page.waitForTimeout(200);
  await page.keyboard.type('x');
  await page.waitForTimeout(150);
  await page.locator('.modal-backdrop').last().locator('.modal-close').click();
  await page.waitForTimeout(400);
  const title = (await page.locator('.modal-backdrop').last().locator('h2').first().textContent()) ?? '';
  check('置いている文字があるまま × で閉じようとすると、「描いた内容を捨てますか？」が出る', /捨てますか/.test(title), title);
  await page.locator('.modal-backdrop').last().locator('footer button:has-text("戻る")').click();
  await page.waitForTimeout(300);
  check('［戻る］で、置いている文字はそのまま', (await placedKind(page)) === 'text' && (await page.locator('.paint-canvas').count()) === 1);
  await page.close();
}

console.log('== 38. 置いているものの状態：元に戻す・やり直し・Esc・タブ・完了の確認・カーソル・開き直しで、注意・履歴・プレビューがそのときの状態から決まる');
{
  const page = await newPage();
  const N = await openPaintOnDocument(page);
  await page.keyboard.press('s');
  await pickIconStamp(page);
  const warn = () => page.locator('.paint-place-settings[data-place-for="stamp"] .paint-place-note.warn').count();
  check('置いた直後は、注意なし', (await warn()) === 0);
  await page.locator('.paint-stage').focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press('Shift+ArrowRight');
  await page.waitForTimeout(150);
  check('絵の外まで動かすと、「絵の外にあります」と見える注意が出る', (await warn()) === 1);
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(150);
  check('Ctrl+Z で絵の中へ戻ると、注意が消える（そのときの状態から決まる）', (await warn()) === 0);
  await page.keyboard.press('Control+y');
  await page.waitForTimeout(150);
  check('Ctrl+Y で絵の外へ戻ると、また出る', (await warn()) === 1);
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(100);
  check('置いている間の元に戻すは、置き方を 1 手ずつ戻す（置いたものは消えない）', (await placedKind(page)) === 'stamp');
  // タブを行き来しても置いたまま。画像の操作を始めると確定する
  await page.locator('#paint-tab-image').click();
  await page.locator('#paint-tab-colors').click();
  check('タブを行き来しても、置いているものはそのまま', (await placedKind(page)) === 'stamp');
  await page.locator('#paint-tab-image').click();
  await page.locator('.paint-image button:has-text("すべて選択")').click();
  await page.waitForTimeout(250);
  check('［画像］タブの操作（すべて選択）を始めると、先に確定する', (await placedKind(page)) === '' && (await page.locator('.paint-undo').getAttribute('title'))?.includes('すべて選択'));
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(200);
  check('その確定も 1 手で、戻せる', (await placedKind(page)) === '');
  await page.close();

  // 縁取りのプレビュー中の［完了］：スタンプは先に確定し、確認で適用する
  const p2 = await newPage();
  await openPaintOnDocument(p2);
  await p2.keyboard.press('s');
  await pickIconStamp(p2);
  await p2.locator('[data-place="center"]:visible').click();
  await p2.locator('#paint-tab-image').click();
  await p2.locator('.paint-fx > summary').click();
  await p2.locator('[data-fx="outline-preview"]:visible').click();
  await p2.waitForTimeout(250);
  check('縁取りのプレビューを出すと、スタンプは確定し、プレビューは残る（確定でプレビューが消えない）', (await placedKind(p2)) === '' && (await p2.locator('[data-fx="cancel"]:visible').count()) === 1);
  const pv = await paintPreview(p2);
  check('プレビューには縁取り（白）が出ている', inkBox(pv, (c) => c[3] === 255 && c[0] === 255 && c[1] === 255 && c[2] === 255).n > 5);
  await topModal(p2).locator('footer button.primary').click();
  await p2.waitForTimeout(400);
  check('プレビュー中の［完了］は確認を出す', /縁取り・影をプレビューしたまま/.test((await topModal(p2).locator('h2').first().textContent()) ?? ''));
  await topModal(p2).locator('footer button:has-text("適用して完了")').click();
  await p2.waitForTimeout(500);
  await apply(p2);
  const so = await storedPixels(p2);
  check('ブックの画像：スタンプと縁取りの両方が入っている', inkBox(so, (c) => c[3] === 255 && c[0] === 255 && c[1] === 255 && c[2] === 255).n > 5 && inkBox(so, (c) => c[3] === 255 && c[0] < 0x60).n > 5);
  await p2.close();

  // 置いたまま［完了］：スタンプが出力に入り、開き直すと置いているものはない
  const p3 = await newPage();
  await openPaintOnDocument(p3);
  await p3.keyboard.press('s');
  await pickIconStamp(p3);
  await finishPaint(p3);
  await p3.locator('.icon-paint-edit').click();
  await p3.waitForSelector('.paint-canvas');
  await p3.waitForTimeout(600);
  check('置いたまま［完了］：スタンプは確定して絵に入り、開き直したペイント画面には、置いているものも注意もない', (await placedKind(p3)) === '' && (await p3.locator('.paint-place-note.warn').count()) === 0 && inkBox(await paintPreview(p3), (c) => c[3] === 255 && c[0] < 0x50).n > 10);
  await p3.keyboard.press('s');
  await p3.waitForSelector('.fluent-search');
  await p3.keyboard.press('Escape');
  await p3.waitForTimeout(300);
  check('開き直したあと、スタンプのツールは、まだ何も選んでいない状態から始まる（前のスタンプを引きずらない）', /選んでください/.test((await p3.locator('.paint-place-note:visible').first().textContent()) ?? ''));
  await finishPaint(p3);
  await apply(p3);
  const so3 = await storedPixels(p3);
  check('ブックの画像：置いたまま［完了］したスタンプが出力に入っている', inkBox(so3, (c) => c[3] === 255 && c[0] < 0x50).n > 10 && so3.width > 0);
  await p3.close();

  // キーボードのカーソル：文字の入力を始めるとカーソルは消え、矢印で出さない
  const p4 = await newPage();
  await openIconEditor(p4);
  await drawNew(p4, 16);
  await p4.keyboard.press('t');
  await p4.keyboard.press('Control+ArrowRight');
  check('Ctrl＋矢印でカーソルが出る', (await p4.locator('.paint-stage').getAttribute('data-cursor')) !== '');
  await p4.keyboard.press('Enter');
  await p4.waitForTimeout(250);
  check('カーソルの位置で Enter：文字の入力欄が出て、カーソルは消える', (await placedKind(p4)) === 'text' && (await p4.locator('.paint-stage').getAttribute('data-cursor')) === '');
  await p4.keyboard.type('a');
  await p4.keyboard.press('Escape');
  await p4.waitForTimeout(250);
  check('Esc で確定してもカーソルは出ない', (await p4.locator('.paint-stage').getAttribute('data-cursor')) === '' && (await placedKind(p4)) === '');
  await p4.close();
}

console.log('== 39. レイアウト：15 個のツール・スタンプ／文字の道具の行（日本語・英語、1366×700）で、キャンバスが動かず、既存の操作が表示領域に入る');
for (const lang of ['ja', 'en']) {
  const page = await newPage({ en: lang === 'en' });
  await openIconEditor(page);
  await drawNew(page, 32);
  const geometry = () => page.evaluate(() => {
    const top = document.querySelector('.paint-top').getBoundingClientRect();
    const cv = document.querySelector('.paint-canvas').getBoundingClientRect();
    const tools = [...document.querySelectorAll('.paint-tool')].map((b) => b.getBoundingClientRect());
    const main = document.querySelector('.paint-main').getBoundingClientRect();
    return { topH: Math.round(top.height), canvasTop: Math.round(cv.top), toolsBottom: Math.round(Math.max(...tools.map((t) => t.bottom))), mainBottom: Math.round(main.bottom), tools: tools.length, topRight: Math.round(top.right), overflow: [...document.querySelectorAll('.paint-top *')].some((e) => !e.closest('[hidden]') && e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().right > top.right + 1) };
  });
  const g0 = await geometry();
  check(`${lang}：ツールは 15 個で、最後の行まで表示領域に入る`, g0.tools === 15 && g0.toolsBottom <= g0.mainBottom, JSON.stringify(g0));
  const seen = [];
  for (const id of ['pencil', 'brush', 'eraser', 'fill', 'gradient', 'picker', 'line', 'rect', 'ellipse', 'select', 'ellipseSelect', 'lasso', 'wand', 'text', 'stamp']) {
    await page.locator(`.paint-tool[data-tool="${id}"]`).click();
    if (id === 'stamp') { await page.waitForSelector('.fluent-search'); await page.keyboard.press('Escape'); await page.waitForTimeout(400); }
    seen.push([id, await geometry()]);
  }
  const bad = seen.filter(([, g]) => g.topH !== g0.topH || g.canvasTop !== g0.canvasTop || g.overflow);
  check(`${lang}：どのツールでも、上の帯の高さとキャンバスの位置が変わらず、道具の行が横にはみ出さない`, bad.length === 0, JSON.stringify(bad.map(([id, g]) => [id, g.topH, g.canvasTop, g.overflow])));
  await page.screenshot({ path: `${SHOTS}/104-stamp-tool-row-${lang}.png` });
  await page.locator('.paint-tool[data-tool="text"]').click();
  await click(page, 32, 3, 3);
  await page.keyboard.type(lang === 'en' ? 'Hi' : '済');
  await page.waitForTimeout(200);
  const g1 = await geometry();
  check(`${lang}：文字の道具の行・注意を出しても、帯の高さとキャンバスの位置は変わらない`, g1.topH === g0.topH && g1.canvasTop === g0.canvasTop && !g1.overflow, JSON.stringify(g1));
  await page.screenshot({ path: `${SHOTS}/105-text-tool-row-${lang}.png` });
  await page.locator('#paint-tab-image').click();
  // 英語では、最後の行の［Trim margins］の下端が、この回より前から、表示領域の下端を 4px はみ出す（右の列は変えていない：同じ測り方で、この回の前の main でも 483 > 479 だった）。
  // 押し出されていない（増えていない）ことを確かめる：許す余裕は、その 4px まで
  const inFrame = (label, slack) => page.evaluate(([w, sl]) => { const el = [...document.querySelectorAll('.paint-image button')].find((e) => e.textContent.trim() === w); if (!el) return false; const h = el.getBoundingClientRect(); const b = document.querySelector('.paint-tabbody').getBoundingClientRect(); return h.height > 0 && h.top >= b.top - 1 && h.bottom <= b.bottom + 1 + sl; }, [label, slack]);
  check(`${lang}：［画像］タブの［すべて選択］と最後の［余白をカット］が、表示領域に入っている（押し出されない。英語の最後の行は、前からの 4px まで）`, (await inFrame(lang === 'en' ? 'Select all' : 'すべて選択', 0)) && (await inFrame(lang === 'en' ? 'Trim margins' : '余白をカット', lang === 'en' ? 4 : 0)));
  await page.close();
}

console.log('== 40. 英語の画面：スタンプ・文字の道具の行と注意が英語で出る');
{
  const page = await newPage({ en: true });
  await openIconEditor(page);
  await drawNew(page, 16);
  await page.locator('.paint-tool[data-tool="text"]').click();
  await click(page, 16, 2, 2);
  await page.keyboard.type('Hi');
  await page.waitForTimeout(200);
  const row = (await page.locator('.paint-place-settings[data-place-for="text"]').innerText()).replace(/\s+/g, ' ');
  check('English：文字の道具の行に日本語が残っていない', !/[ぁ-んァ-ヶ一-龥]/.test(row), row);
  check('English：ツールの名前（Stamp (S)・Text (T)）', (await page.locator('.paint-tool[data-tool="stamp"]').getAttribute('aria-label')) === 'Stamp (S)' && (await page.locator('.paint-tool[data-tool="text"]').getAttribute('aria-label')) === 'Text (T)');
  check('English：フォントの選択肢に「(not on this PC)」', /not on this PC/.test((await page.locator('select[data-text="font"]:visible option[value="Yu Gothic UI"]').textContent()) ?? ''));
  await page.keyboard.press('Escape');
  await page.locator('.paint-tool[data-tool="stamp"]').click();
  await page.waitForSelector('.fluent-search');
  const note = (await page.locator('.fluent-preview p.muted').first().textContent()) ?? '';
  check('English：アイコン集の説明がスタンプ用（Place）', /Place/.test(note) && !/icon editor/i.test(note), note);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  const srow = (await page.locator('.paint-place-settings[data-place-for="stamp"]').innerText()).replace(/\s+/g, ' ');
  check('English：スタンプの道具の行に日本語が残っていない', !/[ぁ-んァ-ヶ一-龥]/.test(srow), srow);
  check('English：選ばなかったときの注意が英語で見える', /Choose a picture/.test(srow), srow);
  await page.screenshot({ path: `${SHOTS}/106-stamp-en.png` });
  await page.close();
}

console.log('== 41. 見直し対応：文字の入力欄の背景（ライト・ダーク）・ボタンのあとのフォーカス・プレビューを出したまま置く');
for (const dark of [false, true]) {
  const page = await newPage({ dark });
  await openIconEditor(page);
  await drawNew(page, 16);
  await page.keyboard.press('t');
  await click(page, 16, 2, 2);
  await page.waitForTimeout(300);
  await page.keyboard.type('AB');
  await page.waitForTimeout(250);
  const st = await page.locator('.paint-text-input').evaluate((e) => { const c = getComputedStyle(e); const r = e.getBoundingClientRect(); return { bg: c.backgroundColor, h: Math.round(r.height), fs: parseFloat(c.fontSize), color: c.color }; });
  check(`${dark ? 'ダーク' : 'ライト'}：文字の入力欄の背景は透明で、文字も透明（打っている文字を隠さない）・高さは文字 1 行ぶん（フォントの大きさの 1.6 倍以内）`, st.bg === 'rgba(0, 0, 0, 0)' && st.color === 'rgba(0, 0, 0, 0)' && st.h <= st.fs * 1.6, JSON.stringify(st));
  await page.screenshot({ path: `${SHOTS}/107-text-input-${dark ? 'dark' : 'light'}.png` });
  if (!dark) {
    await page.locator('input[data-text="bold"]:visible').check();
    await page.waitForTimeout(100);
    await page.keyboard.type('p');
    await page.waitForTimeout(200);
    check('［太字］を触ったあとに文字キー（p）を打っても、鉛筆に替わらず、文字として入る', (await page.locator('.paint-stage').getAttribute('data-tool')) === 'text' && (await placedKind(page)) === 'text' && (await page.locator('.paint-text-input').inputValue()) === 'ABp', await page.locator('.paint-text-input').inputValue());
    await page.locator('.paint-undo').click();
    await page.waitForTimeout(100);
    await page.keyboard.type('e');
    await page.waitForTimeout(200);
    check('［元に戻す］のあとも、同じ（e で消しゴムに替わらない）', (await page.locator('.paint-stage').getAttribute('data-tool')) === 'text');
    await page.locator('input[data-place="px"]:visible').fill('14');
    await page.locator('input[data-text="bold"]:visible').click();
    await page.waitForTimeout(100);
    const v0 = await page.locator('.paint-text-input').inputValue();
    await page.keyboard.type('x');
    await page.waitForTimeout(200);
    check('文字の大きさの数値欄を直し、［太字］を押したあとも、入力欄で打てる（x が入力欄に入る）', (await page.locator('.paint-stage').getAttribute('data-tool')) === 'text' && (await page.locator('.paint-text-input').inputValue()) === `${v0}x`, await page.locator('.paint-text-input').inputValue());

    // 次に触った欄を、文字の入力欄に奪われない
    const active = () => page.evaluate(() => `${document.activeElement?.tagName}:${document.activeElement?.getAttribute('data-place') ?? document.activeElement?.getAttribute('data-text') ?? document.activeElement?.className}`);
    const hex = page.locator('.paint-place-settings[data-place-for="text"] .paint-hex');
    await hex.click();
    await page.keyboard.type('#ff0000');
    await page.locator('input[data-place="px"]:visible').click();
    await page.waitForTimeout(150);
    const before = await page.locator('.paint-text-input').inputValue();
    await page.keyboard.type('9');
    await page.waitForTimeout(150);
    check('縁取りの色の欄に打ったあと、文字の大きさの欄を押して 9 を打つと、9 は大きさの欄に入る（入力欄に奪われない）', (await page.locator('.paint-text-input').inputValue()) === before && /9/.test(await page.locator('input[data-place="px"]:visible').inputValue()), `${await active()} ${before}`);
    await page.locator('input[data-place="px"]:visible').fill('14');
    await page.keyboard.press('Tab');
    await page.waitForTimeout(150);
    check('大きさの欄で Tab：フォーカスは次の欄（［太字］）へ進み、入力欄に引き戻されない', (await active()) === 'INPUT:bold', await active());
    const sel = page.locator('select[data-text="outline"]:visible');
    await sel.focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(150);
    check('縁取りの選択欄で矢印を 2 回：フォーカスは選択欄に残り、2 回とも変わる', (await active()) === 'SELECT:outline' && (await sel.inputValue()) === '2', `${await active()} ${await sel.inputValue()}`);
  }
  await page.close();
}
{
  const page = await newPage();
  await openIconEditor(page);
  await drawNew(page, 32);
  await page.keyboard.press('t');
  await click(page, 32, 2, 2);
  await page.waitForTimeout(300);
  const inp = page.locator('.paint-text-input');
  const run = (n) => 'abcdefghij'.repeat(Math.ceil(n / 10)).slice(0, n);
  await inp.fill(run(32));
  await page.keyboard.type('XYZ');
  await page.waitForTimeout(200);
  check('32 文字に達したあとに打ち足しても、入力欄は 32 文字のまま（超えた分が見えないまま残らない）', (await inp.inputValue()).length === 32, `${(await inp.inputValue()).length}`);
  await inp.fill(run(1000));
  await page.waitForTimeout(150);
  await inp.fill(run(1000) + 'Q');
  await page.waitForTimeout(150);
  const w = await inp.evaluate((e) => ({ n: e.value.length, w: e.getBoundingClientRect().width }));
  check('1000 文字の貼り付けを 2 回しても、入力欄は 32 文字のまま（幅は、32 文字ぶんまで）', w.n === 32, JSON.stringify(w));
  await inp.fill('');
  await inp.evaluate((e, v) => { e.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })); e.value = v; e.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })); }, run(40));
  await page.waitForTimeout(150);
  check('変換が終わったとき（compositionend）に 33 文字以上でも、入力欄は 32 文字に戻る', (await inp.inputValue()).length === 32);
  await page.close();
}
{
  const page = await newPage();
  await openIconEditor(page);
  await drawNew(page, 32);
  await setPrimary(page, '#424242');
  await page.keyboard.press('p');
  await drag(page, 32, [[4, 16], [26, 16]]);
  await page.locator('#paint-tab-adjust').click();
  const light = page.locator('.paint-adjust input[type=range][aria-label="明るさ"]').first();
  await light.fill('60');
  await page.waitForTimeout(250);
  const lit = await paintPreview(page);
  check('（準備）明るさのプレビューで、線が明るくなって見える', rgbaAt(lit, Math.round(10 * lit.width / 32), Math.round(16 * lit.width / 32))[0] > 120);
  await page.locator('.paint-stage').focus();
  await page.keyboard.press('t');
  await click(page, 32, 8, 4);
  await page.waitForTimeout(250);
  check('プレビューを出したまま文字を置くと、プレビューは先に捨てられ、スライダーも 0 に戻る', (await light.inputValue()) === '0' && rgbaAt(await paintPreview(page), Math.round(10 * lit.width / 32), Math.round(16 * lit.width / 32))[0] < 100);
  await page.keyboard.type('H');
  await page.waitForTimeout(200);
  await finishPaint(page);
  await apply(page);
  const out = await storedPixels(page);
  const k = out.width / 32;
  const c = rgbaAt(out, Math.round(10 * k), Math.round(16 * k));
  check('［完了］：線は灰色（66,66,66）のまま（プレビューが黙って焼かれていない）・文字は入っている', c[0] === 66 && c[1] === 66 && c[2] === 66 && inkBox(out, (q) => q[3] === 255 && q[0] === 66).n > 30, `${c}`);
  await page.close();
}

// ---------------------------------------------------------------------------------------------
// 0.5.3：ライブラリの色の一括変更（SPEC §29）。ダミーのホストのライブラリに、描いた絵・SVG・写真を入れて、実際に操作して確かめる。

/** ダミーのホストのライブラリに、アイコンを入れる（kind：paint＝16×16 の描いた絵・svg・photo）。入れた id の並びを返す。 */
async function seedLibrary(page, specs) {
  return page.evaluate(async (specs) => {
    const { invoke } = await window.__mod('bridge.ts');
    const { process: proc, defaultIconOptions } = await import('/src/icon/render.ts');
    const { encodePng } = await import('/src/icon/paint/png.ts');
    const { upscaleNearest } = await import('/src/icon/paint/transform.ts');
    const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
    const out = (src, o) => { const c = document.createElement('canvas'); proc(src, o, c); return c.toDataURL('image/png').split(',')[1]; };
    const ids = [];
    for (const { kind, name, tags } of specs) {
      let body;
      if (kind === 'paint') {
        const pic = { width: 16, height: 16, data: new Uint8ClampedArray(16 * 16 * 4) };
        const put = (x, y, r, g, b, a = 255) => pic.data.set([r, g, b, a], (y * 16 + x) * 4);
        for (let y = 2; y < 9; y++) for (let x = 2; x < 9; x++) put(x, y, 200, 40, 40);
        for (let y = 8; y < 14; y++) for (let x = 8; x < 14; x++) put(x, y, 128, 128, 128, 128);
        const src = encodePng(upscaleNearest(pic, 2));
        const bmp = await createImageBitmap(new Blob([src], { type: 'image/png' }));
        const o = { ...defaultIconOptions(32), padding: 2, trim: false, badge: 'plus', paint: { v: 1, canvas: 16 } };
        body = { png: out({ image: bmp, isSvg: false, width: 32, height: 32 }, o), source: b64(src), sourceName: 'p.png', sourceContentType: 'image/png', options: o };
      } else if (kind === 'keyed') {
        // 白地に赤と青で、白を透過する色にした描いた絵（透過する色が効いている）
        const pic = { width: 16, height: 16, data: new Uint8ClampedArray(16 * 16 * 4).fill(255) };
        const put = (x, y, r, g, b) => pic.data.set([r, g, b, 255], (y * 16 + x) * 4);
        for (let y = 2; y < 8; y++) for (let x = 2; x < 8; x++) put(x, y, 220, 30, 30);
        for (let y = 9; y < 14; y++) for (let x = 9; x < 14; x++) put(x, y, 30, 30, 220);
        const src = encodePng(upscaleNearest(pic, 2));
        const bmp = await createImageBitmap(new Blob([src], { type: 'image/png' }));
        const o = { ...defaultIconOptions(32), padding: 0, trim: false, transparent: true, key: { r: 255, g: 255, b: 255 }, tolerance: 12, paint: { v: 1, canvas: 16 } };
        body = { png: out({ image: bmp, isSvg: false, width: 32, height: 32 }, o), source: b64(src), sourceName: 'k.png', sourceContentType: 'image/png', options: o };
      } else if (kind === 'svg') {
        const svgText = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="40" viewBox="0 0 64 40"><rect x="4" y="6" width="40" height="26" rx="5" fill="#0a7"/><circle cx="48" cy="12" r="9" fill="#e60"/></svg>';
        const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(new Blob([svgText], { type: 'image/svg+xml' })); });
        const o = defaultIconOptions(32);
        body = { png: out({ image: img, isSvg: true, width: 64, height: 40 }, o), source: b64(new TextEncoder().encode(svgText)), sourceName: 's.svg', sourceContentType: 'image/svg+xml', options: o };
      } else if (kind === 'photo') {
        const pc = document.createElement('canvas'); pc.width = 80; pc.height = 60; const px = pc.getContext('2d');
        const g = px.createLinearGradient(0, 0, 80, 60); g.addColorStop(0, '#123'); g.addColorStop(1, '#fa0'); px.fillStyle = '#fff'; px.fillRect(0, 0, 80, 60); px.fillStyle = g; px.fillRect(10, 8, 52, 40);
        const blob = await new Promise((r) => pc.toBlob(r, 'image/png'));
        const bmp = await createImageBitmap(blob);
        const o = defaultIconOptions(32);
        body = { png: out({ image: bmp, isSvg: false, width: 80, height: 60 }, o), source: b64(new Uint8Array(await blob.arrayBuffer())), sourceName: 'x.png', sourceContentType: 'image/png', options: o };
      } else {
        // 件数の上限の確認用：画素を持たない軽いアイコン（1×1 の透明 PNG）
        body = { png: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==' };
      }
      ids.push((await invoke('library.save', { name, tags: tags ?? [], ...body })).id);
    }
    return ids;
  }, specs);
}

const libGet = (page, id) => page.evaluate(async (id) => { const { invoke } = await window.__mod('bridge.ts'); return invoke('library.get', { id }); }, id);
const libIds = (page) => page.evaluate(async () => { const { invoke } = await window.__mod('bridge.ts'); return (await invoke('library.list')).icons.map((i) => i.id); });
const mockLib = (page, fn, ...args) => page.evaluate(([fn, args]) => window.__sashMockLibrary[fn](...args), [fn, args]);

/** PNG（base64）の画素。 */
const b64Pixels = (page, b64) => page.evaluate(async (b64) => {
  const i = new Image(); i.src = `data:image/png;base64,${b64}`; await i.decode();
  const c = document.createElement('canvas'); c.width = i.naturalWidth; c.height = i.naturalHeight;
  const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(i, 0, 0);
  return { width: c.width, height: c.height, data: Array.from(x.getImageData(0, 0, c.width, c.height).data) };
}, b64);

/** ツールメニューから、管理のためにライブラリを開く。 */
async function openLibraryManage(page) {
  await page.locator('.menubar button, .menu-title, [role=menubar] *').filter({ hasText: /ツール|Tools/ }).first().click();
  await page.waitForTimeout(250);
  await page.locator('text=/アイコンライブラリ…|Icon library…/').first().click();
  await page.waitForSelector('.library-grid .library-item');
  await page.waitForTimeout(300);
}

/** 色をそろえるダイアログのプレビューが出そろい、［そろえる］が押せる（または理由が出る）まで待つ。 */
async function waitPreview(page) {
  await page.waitForSelector('.recolor-apply');
  await page.waitForFunction(() => { const h = document.querySelector('.recolor-hint'); return h && !/プレビューを作っています|Building the preview/.test(h.textContent) && !document.querySelector('.recolor-progresstext')?.textContent; }, null, { timeout: 15000 });
}

const modalCount = (page) => page.locator('.modal-backdrop').count();

/** 開いているダイアログを、Esc で順に閉じる（捨てる確認が出たら、捨てる）。 */
async function closeAllModals(page) {
  for (let n = 0; n < 8 && (await modalCount(page)) > 0; n++) {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
    const top = page.locator('.modal-backdrop').last();
    if ((await top.count()) > 0 && /捨てますか|Discard/.test(await top.textContent())) await top.locator('button:has-text("捨てる"), button:has-text("Discard")').first().click();
  }
}

// ---------------------------------------------------------------------------------------------
console.log('== 42. 一括変更：描いた絵・SVG・写真 → 選ぶ（Ctrl+A）→ 色調をそろえる → 一覧の画像 → アイコンエディタで開き直して見た目が一致する／0.3.1 の手順とも一致する');
{
  const page = await newPage();
  const ids = await seedLibrary(page, [{ kind: 'paint', name: '描いた絵' }, { kind: 'svg', name: 'SVG' }, { kind: 'photo', name: '写真' }]);
  const before = {};
  for (const id of ids) before[id] = await libGet(page, id);
  await openLibraryManage(page);
  check('管理のために開いたとき、［選んでまとめて変える］がある', (await page.locator('.library-select-start').count()) === 1);
  check('ふだんは、格子に role も選びの印もなく、アイコンの操作（お気に入りなど）はそのまま', (await page.locator('.library-grid').getAttribute('role')) === null && (await page.locator('.library-check').count()) === 0);
  await page.locator('.library-select-start').click();
  await page.waitForSelector('.library-grid.selecting');
  check('選ぶモード：格子は listbox・aria-multiselectable、各アイコンは option・aria-selected=false', (await page.locator('.library-grid').getAttribute('role')) === 'listbox' && (await page.locator('.library-grid').getAttribute('aria-multiselectable')) === 'true' && (await page.locator('.library-item[role=option][aria-selected=false]').count()) === 3);
  check('選ぶモード：［選んでまとめて変える］は隠れ、帯に 0 件の案内と、押せない［色をそろえる…］', !(await page.locator('.library-select-start').isVisible()) && /クリックか Space/.test(await page.locator('.library-selcount').textContent()) && (await page.locator('.library-recolor-open').isDisabled()));
  check('選ぶモードの間、アイコンごとの操作ボタン（お気に入り・削除など）は出ない', (await page.locator('.library-grid .library-actions').first().evaluate((e) => getComputedStyle(e).display)) === 'none');
  await page.locator('.library-item').first().focus();
  await page.keyboard.press('Control+a');
  check('格子の中の Ctrl+A で、見えているものがすべて選ばれ、件数が出る', (await page.locator('.library-selcount').textContent()) === '3 件を選んでいます' && (await page.locator('.library-item[aria-selected=true]').count()) === 3);
  await page.locator('.library-recolor-open').click();
  await page.waitForSelector('.recolor');
  await waitPreview(page);
  await page.screenshot({ path: `${SHOTS}/110-recolor-dialog.png` });
  check('ダイアログ：全件の前後が並び（3 行）、変わるものの後の絵が出る', (await page.locator('.recolor-row').count()) === 3 && (await page.locator('.recolor-row .recolor-after:not([hidden])').count()) === 6);
  check('描いた絵でないもの（SVG・写真）の 2 件が、描いた絵として保存し直す警告に数えられる', /2 件は、描いた絵として保存し直します/.test(await page.locator('.recolor-summary').textContent()) && (await page.locator('.recolor-note.warn').count()) === 2);
  check('保存のしかたの既定は「上書き（前の版を残す）」', await page.locator('input[name=recolor-save][value=overwrite]').isChecked());
  // 変え方を替えると、プレビューが作り直される（グレースケールでは、後の絵が灰色になる）
  await page.locator('input[name=recolor-mode][value=gray]').check();
  await waitPreview(page);
  const grayAfter = await page.locator('.recolor-row').first().locator('.recolor-after').first().evaluate(async (img) => {
    const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data; let colorful = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0 && !(d[i] === d[i + 1] && d[i + 1] === d[i + 2])) colorful++; return colorful;
  });
  check('グレースケールのプレビューは、後の絵が灰色（バッジの赤と白を除いた絵の部分）', grayAfter < 400, String(grayAfter));
  await page.locator('input[name=recolor-mode][value=colorize]').check();
  await page.locator('.recolor-hex').first().fill('#0000ff');
  await page.locator('.recolor-hex').first().press('Tab');
  await waitPreview(page);
  const rev0 = Object.fromEntries(await Promise.all(ids.map(async (id) => [id, (await libGet(page, id)).revision])));
  await page.locator('.recolor-apply').click();
  await page.waitForSelector('.recolor-result-title');
  await page.screenshot({ path: `${SHOTS}/111-recolor-result.png` });
  const titleText = await page.locator('.recolor-result-title').textContent();
  check('結果：3 件を変えました（飛ばしたものがないので、警告の見た目ではない）', /^3 件を変えました。$/.test(titleText) && !(await page.locator('.recolor-result-title.warn').count()), titleText);
  check('結果の見出しにフォーカスが移り、知らせは 1 か所（通知とライブ領域が二重にならない：トーストなし・role=status の結果なし）', (await page.evaluate(() => document.activeElement?.className)) === 'recolor-result-title' && (await page.locator('.toast').count()) === 0 && (await page.locator('.recolor-result [role=status], .recolor-result [aria-live]').count()) === 0);
  const after = {};
  for (const id of ids) after[id] = await libGet(page, id);
  check('3 件とも、revision が進み、前の版が残る', ids.every((id) => after[id].revision !== rev0[id] && after[id].hasPrevious));
  // 一覧の画像が、ライブラリの画像と同じ（読み直されている）
  await page.locator('.modal-backdrop').last().locator('footer button', { hasText: '閉じる' }).click();
  await page.waitForTimeout(400);
  const listPngs = await page.evaluate(() => [...document.querySelectorAll('.library-item img')].map((i) => i.src.split(',')[1]));
  check('閉じたあと：選ぶモードが終わり、一覧の画像が新しい画像になる', (await page.locator('.library-grid.selecting').count()) === 0 && ids.every((id) => listPngs.includes(after[id].png)) && ids.every((id) => !listPngs.includes(before[id].png)));
  check('閉じたあと：フォーカスは［選んでまとめて変える］に戻る', await page.evaluate(() => document.activeElement?.classList.contains('library-select-start')));
  // 描いた絵：絵の色が青系になり、アルファが保たれ、バッジの色は変わらず、options（仕上げ）はそのまま
  const paintId = ids[0];
  const a = after[paintId];
  check('描いた絵：options は、paint と仕上げ（padding 2・バッジ plus・バッジの色）がそのまま', a.options.paint.canvas === 16 && a.options.padding === 2 && a.options.badge === 'plus' && a.options.badgeColor === '#c42b1c', JSON.stringify(a.options));
  const recovered = await page.evaluate(async (src) => {
    const { decodePng } = await import('/src/icon/paint/png.ts'); const { recoverFromSource } = await import('/src/icon/paint/transform.ts');
    const { colorize, rgbToHsl } = await import('/src/icon/paint/adjust.ts');
    const bytes = Uint8Array.from(atob(src), (c) => c.charCodeAt(0));
    const px = recoverFromSource(decodePng(bytes), 16);
    const probe = { data: new Uint8ClampedArray([200, 40, 40, 255]), width: 1, height: 1 };
    const [hue, s] = rgbToHsl(0, 0, 255); colorize(probe, null, { hue, saturation: s * 100, lightness: 0 });
    return { ok: !!px, red: px ? Array.from(px.data.slice((4 * 16 + 4) * 4, (4 * 16 + 4) * 4 + 4)) : null, grey: px ? Array.from(px.data.slice((11 * 16 + 11) * 4, (11 * 16 + 11) * 4 + 4)) : null, empty: px ? Array.from(px.data.slice(0, 4)) : null, want: Array.from(probe.data) };
  }, a.source);
  check('描いた絵：元画像は絵に戻せて、赤は colorize した色（青系）・半透明の灰色はアルファ 128 のまま・透明は透明', recovered.ok && recovered.red.every((v, i) => v === recovered.want[i]) && recovered.grey[3] === 128 && recovered.empty[3] === 0, JSON.stringify(recovered));
  const px0 = await b64Pixels(page, before[paintId].png);
  const px1 = await b64Pixels(page, a.png);
  const at = (p, x, y) => p.data.slice((y * p.width + x) * 4, (y * p.width + x) * 4 + 4);
  check('描いた絵：バッジの赤は変わらない（バッジは仕上げで描く）・絵の部分は変わっている', same(at(px0, 22, 19), at(px1, 22, 19)) && at(px1, 22, 19)[0] > 150 && !same(at(px0, 8, 8), at(px1, 8, 8)), `${at(px0, 22, 19)} ${at(px1, 22, 19)} ${at(px0, 8, 8)} ${at(px1, 8, 8)}`);
  // SVG・写真：描いた絵として保存し直されている（中立の設定・paint.canvas 32・元画像は image/png）
  for (const id of [ids[1], ids[2]]) {
    const o = after[id].options;
    check(`${before[id].name}：描いた絵として保存し直された（中立の設定・canvas 32・source は image/png）`, o.paint?.v === 1 && o.paint.canvas === 32 && o.padding === 0 && o.trim === false && o.badge === 'none' && o.mono === false && after[id].sourceContentType === 'image/png', JSON.stringify(o));
  }
  // 旧版（0.3.1）の process() の手順（中立の設定）に、保存し直した元画像を通すと、保存した画像と画素が一致する
  for (const id of [ids[1], ids[2]]) {
    const legacy = await page.evaluate(async ({ src, size }) => {
      const { fitRect, adjustBrightness, shapeMask } = await import('/src/icon/process.ts');
      const bmp = await createImageBitmap(new Blob([Uint8Array.from(atob(src), (c) => c.charCodeAt(0))], { type: 'image/png' }));
      const r = document.createElement('canvas'); r.width = bmp.width; r.height = bmp.height;
      const rc = r.getContext('2d', { willReadFrequently: true }); rc.drawImage(bmp, 0, 0, r.width, r.height);
      const px = rc.getImageData(0, 0, r.width, r.height);
      const tmp = document.createElement('canvas'); tmp.width = px.width; tmp.height = px.height; tmp.getContext('2d').putImageData(px, 0, 0);
      let step = document.createElement('canvas'); step.width = px.width; step.height = px.height; step.getContext('2d').drawImage(tmp, 0, 0);
      const fit = fitRect(step.width, step.height, size, 0);
      while (step.width / 2 >= fit.width && step.height / 2 >= fit.height) { const half = document.createElement('canvas'); half.width = Math.ceil(step.width / 2); half.height = Math.ceil(step.height / 2); const hc = half.getContext('2d'); hc.imageSmoothingQuality = 'high'; hc.drawImage(step, 0, 0, half.width, half.height); step = half; }
      const o = document.createElement('canvas'); o.width = o.height = size;
      const oc = o.getContext('2d', { willReadFrequently: true }); oc.clearRect(0, 0, size, size); oc.imageSmoothingQuality = 'high'; oc.drawImage(step, fit.x, fit.y, fit.width, fit.height);
      const result = oc.getImageData(0, 0, size, size); adjustBrightness(result, 0); shapeMask(result, 'none', 20); oc.putImageData(result, 0, 0);
      return Array.from(oc.getImageData(0, 0, size, size).data);
    }, { src: after[id].source, size: 32 });
    const saved = await b64Pixels(page, after[id].png);
    check(`${before[id].name}：旧版（0.3.1）の process() の手順に通した出力が、保存した画像と画素まで一致する`, same(legacy, saved.data));
    // 今の出力に色調をそろえたものと同じ見た目（色相は青系）：灰色でない画素の多くが青寄り
    let blueish = 0; let total = 0;
    for (let i = 0; i < saved.data.length; i += 4) if (saved.data[i + 3] > 200) { total++; if (saved.data[i + 2] >= saved.data[i] && saved.data[i + 2] >= saved.data[i + 1]) blueish++; }
    check(`${before[id].name}：保存した画像は、青の色調（不透明な画素の 9 割以上で、青の成分が最大）`, total > 0 && blueish / total > 0.9, `${blueish}/${total}`);
  }
  // 1 件ずつ、アイコンエディタで開き直して、見た目が一覧の画像と一致する
  await closeAllModals(page);
  for (const id of ids) {
    await openIconEditor(page);
    await page.locator('.icon-sources button:has-text("ライブラリ"), .icon-sources button:has-text("Library")').click();
    await page.waitForSelector('.library-grid .library-item');
    check('選ぶために開いたライブラリには、［選んでまとめて変える］を出さない', (await page.locator('.library-select-start').count()) === 0);
    // 項目の中央には、マウスを乗せたときの操作ボタン（お気に入りなど）が重なることがあるので、絵の上を押す
    await page.locator(`.library-item[data-id="${id}"]`).click({ position: { x: 16, y: 20 } });
    await page.waitForTimeout(900);
    const shown = await page.evaluate(() => [...document.querySelectorAll('.modal-backdrop')].at(-1).querySelector('.icon-preview img').src.split(',')[1]);
    const a2 = await b64Pixels(page, shown);
    const b2 = await b64Pixels(page, after[id].png);
    check(`${before[id].name}：アイコンエディタで開き直した見た目が、ライブラリの画像と画素まで一致する`, a2.width === b2.width && same(a2.data, b2.data));
    await closeAllModals(page);
  }
  await page.close();
}

// ---------------------------------------------------------------------------------------------
console.log('== 43. 元に戻す：前の中身（画像・元画像・設定）に書き直す／あとからのアイコンごとの［前の版に戻す］でも戻せる');
{
  const page = await newPage();
  const ids = await seedLibrary(page, [{ kind: 'paint', name: '甲' }, { kind: 'svg', name: '乙' }, { kind: 'photo', name: '丙' }]);
  const before = {};
  for (const id of ids) before[id] = await libGet(page, id);
  await openLibraryManage(page);
  await page.locator('.library-select-start').click();
  await page.locator('.library-select-all').click();
  await page.locator('.library-recolor-open').click();
  await waitPreview(page);
  await page.locator('.recolor-apply').click();
  await page.waitForSelector('.recolor-result-title');
  check('結果の画面に［元に戻す］が出る（上書きのとき）', await page.locator('.recolor-undo').isVisible());
  await page.locator('.recolor-undo').click();
  await page.waitForFunction(() => /元に戻しました/.test(document.querySelector('.recolor-result-title')?.textContent ?? ''));
  check('元に戻した結果：3 件を元に戻しました（警告の見た目ではない）・［元に戻す］は消える', /^3 件を元に戻しました。$/.test(await page.locator('.recolor-result-title').textContent()) && !(await page.locator('.recolor-undo').isVisible()));
  let same3 = true; const diffs = [];
  for (const id of ids) {
    const d = await libGet(page, id);
    const ok = d.png === before[id].png && d.source === before[id].source && JSON.stringify(d.options) === JSON.stringify(before[id].options) && d.sourceName === before[id].sourceName && d.sourceContentType === before[id].sourceContentType;
    if (!ok) { same3 = false; diffs.push(id); }
  }
  check('3 件とも、画像・元画像（SVG・写真の元のまま）・設定・元画像の名前と種類が、一括変更の前と一致する', same3, diffs.join(','));
  check('ホストの前の版には、色を変えた版が残る（［前の版に戻す］で行き来できる）', (await libGet(page, ids[0])).hasPrevious);
  await page.locator('.modal-backdrop').last().locator('footer button', { hasText: '閉じる' }).click();
  await page.waitForTimeout(400);
  check('閉じたあと：選ぶモードが終わり、一覧の画像が、元に戻った画像になる', (await page.locator('.library-grid.selecting').count()) === 0 && (await page.evaluate(() => [...document.querySelectorAll('.library-item img')].map((i) => i.src.split(',')[1]))).includes(before[ids[1]].png));
  await page.close();
}

// ---------------------------------------------------------------------------------------------
console.log('== 44. 飛ばすもの：先に変えられた（衝突）・回復待ち・保存中・書き込めない・例外 → 上書きせず、理由と名前を出し、成功の言い方をしない');
{
  const page = await newPage();
  const names = ['正常', '衝突', '回復待ち', '権限なし', '保存中', '切断'];
  const ids = await seedLibrary(page, names.map((name) => ({ kind: 'paint', name })));
  const before = {};
  for (const id of ids) before[id] = await libGet(page, id);
  await openLibraryManage(page);
  await page.locator('.library-select-start').click();
  await page.locator('.library-select-all').click();
  await page.locator('.library-recolor-open').click();
  await waitPreview(page);
  // プレビューを見たあとに、ほかの人が変えた状況を作る
  await mockLib(page, 'touch', ids[1]);
  await mockLib(page, 'setPending', ids[2], true, false);
  await mockLib(page, 'deny', ids[3], true);
  await mockLib(page, 'setBusy', ids[4], true);
  await mockLib(page, 'throwOnReplace', ids[5], true);
  await page.locator('.recolor-apply').click();
  await page.waitForSelector('.recolor-result-title');
  const t0 = await page.locator('.recolor-result-title').textContent();
  const body = await page.locator('.recolor-result').textContent();
  check('結果：1 件を変え、5 件を飛ばした（見出しは警告の見た目・成功の言い方ではない）', /^1 件を変えました。5 件は飛ばしました。$/.test(t0) && (await page.locator('.recolor-result-title.warn').count()) === 1, t0);
  check('飛ばした理由が、種類ごとに、名前つきで出る（衝突・回復待ち・保存中・書き込めない・失敗）', /ほかの人が先に変えていた.*衝突/s.test(body) && /前の保存が途中で止まっている.*回復待ち/s.test(body) && /ほかで保存中.*保存中/s.test(body) && /書き込めなかった.*権限なし/s.test(body) && /失敗したため.*切断（共有フォルダにつながりません）/s.test(body), body);
  check('トーストは出ない（成功の通知を出さず、結果の見出し 1 か所で知らせる）', (await page.locator('.toast').count()) === 0);
  const after = {};
  for (const id of ids) after[id] = await libGet(page, id);
  check('変えたのは「正常」だけ。飛ばしたものは、画像・元画像・設定がそのまま', after[ids[0]].png !== before[ids[0]].png && ids.slice(1).every((id) => after[id].png === before[id].png && after[id].source === before[id].source && JSON.stringify(after[id].options) === JSON.stringify(before[id].options)));
  check('上書きしていないので、飛ばしたものに前の版は付かない', ids.slice(1).every((id) => !after[id].hasPrevious));
  await mockLib(page, 'touch', ids[0]); // 書いたあとに、ほかの人がさらに変えた
  await page.locator('.recolor-undo').click();
  await page.waitForFunction(() => /元に戻し/.test(document.querySelector('.recolor-result-title')?.textContent ?? ''));
  const u = await page.locator('.recolor-result').textContent();
  check('元に戻す：書いたあとにほかの人が変えたものは、上書きせず、戻せなかったと知らせる', /0 件を元に戻しました。1 件は戻せませんでした/.test(u) && /ほかの人が先に変えていた.*正常/s.test(u), u);
  check('戻せなかったものは、いまのまま（ほかの人の変更を消していない）', (await libGet(page, ids[0])).png === after[ids[0]].png);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  check('Esc でダイアログを閉じる（書き換えがあったので、選ぶモードも終わる）', (await modalCount(page)) === 1 && (await page.locator('.library-grid.selecting').count()) === 0);
  await page.close();
}

// ---------------------------------------------------------------------------------------------
console.log('== 44b. プレビューのとき保存中だったものは、そのあと保存中でなくなっても、書かない（プレビューで見せていないものを書かない）');
{
  const page = await newPage();
  const ids = await seedLibrary(page, [{ kind: 'paint', name: '保存中だった' }, { kind: 'paint', name: '普通' }]);
  const before = {};
  for (const id of ids) before[id] = await libGet(page, id);
  await mockLib(page, 'setBusy', ids[0], true);
  await openLibraryManage(page);
  await page.locator('.library-select-start').click();
  await page.locator('.library-select-all').click();
  await page.locator('.library-recolor-open').click();
  await waitPreview(page);
  check('プレビュー：保存中だった行は「変えません」と出て、後の絵がない', /ほかで保存中のため、変えません/.test(await page.locator('.recolor-row').first().textContent()) && (await page.locator('.recolor-row').first().locator('.recolor-after:not([hidden])').count()) === 0);
  await mockLib(page, 'setBusy', ids[0], false); // そのあと、保存中でなくなった
  await page.locator('.recolor-apply').click();
  await page.waitForSelector('.recolor-result-title');
  const after = {};
  for (const id of ids) after[id] = await libGet(page, id);
  const body = await page.locator('.recolor-result').textContent();
  check('保存中だったものは、画像・元画像・設定がそのまま（書かれていない）', after[ids[0]].png === before[ids[0]].png && after[ids[0]].source === before[ids[0]].source && JSON.stringify(after[ids[0]].options) === JSON.stringify(before[ids[0]].options) && !after[ids[0]].hasPrevious);
  check('結果は、プレビューのまとめと一致する（1 件を変え、1 件は保存中として飛ばした）', /^1 件を変えました。1 件は飛ばしました。$/.test(await page.locator('.recolor-result-title').textContent()) && /ほかで保存中.*保存中だった/s.test(body) && after[ids[1]].png !== before[ids[1]].png, body);
  await page.close();
}

// ---------------------------------------------------------------------------------------------
console.log('== 45. 書き込めない保存先・共有フォルダ：理由を出し、書き込めないときは［そろえる］を押せなくする');
{
  const page = await newPage({ query: '&libraryReadonly' });
  const ids = await seedLibrary(page, [{ kind: 'paint', name: '読み取り専用' }]);
  const before = await libGet(page, ids[0]);
  await openLibraryManage(page);
  await page.locator('.library-select-start').click();
  await page.locator('.library-item').first().click();
  check('1 件を選ぶと、件数が出て、［色をそろえる…］が押せる', (await page.locator('.library-selcount').textContent()) === '1 件を選んでいます' && (await page.locator('.library-recolor-open').isEnabled()));
  await page.locator('.library-recolor-open').click();
  await waitPreview(page);
  check('書き込めない保存先：［そろえる］は押せず、理由がボタンのそばに出る', (await page.locator('.recolor-apply').isDisabled()) && /書き込めない/.test(await page.locator('.recolor-hint').textContent()), await page.locator('.recolor-hint').textContent());
  check('書き込めない保存先：保存のしかたの選択肢は無効で、注意が警告の見た目で出る（プレビューは見られる）', (await page.locator('input[name=recolor-save]:disabled').count()) === 2 && (await page.locator('.recolor-savenote.warn').count()) === 1 && (await page.locator('.recolor-row .recolor-after:not([hidden])').count()) > 0);
  await page.screenshot({ path: `${SHOTS}/112-recolor-readonly.png` });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  check('Esc で閉じると、書き換えていないので、選ぶモードと選びが残る', (await page.locator('.library-grid.selecting').count()) === 1 && (await page.locator('.library-selcount').textContent()) === '1 件を選んでいます' && (await libGet(page, ids[0])).png === before.png);
  check('閉じたあと、フォーカスは［色をそろえる…］に戻る', await page.evaluate(() => document.activeElement?.classList.contains('library-recolor-open')));
  await page.close();
  const shared = await newPage({ query: '&libraryShared' });
  const sid = await seedLibrary(shared, [{ kind: 'paint', name: '共有' }]);
  await openLibraryManage(shared);
  await shared.locator('.library-select-start').click();
  await shared.locator('.library-item').first().click();
  await shared.locator('.library-recolor-open').click();
  await waitPreview(shared);
  check('共有フォルダ：既定は上書きのまま（利用者の決定）で、ほかの人のライブラリでも変わる注意が出る', (await shared.locator('input[name=recolor-save][value=overwrite]').isChecked()) && /ほかの人のライブラリでも変わります/.test(await shared.locator('.recolor-savenote').textContent()) && (await shared.locator('.recolor-apply').isEnabled()), String(sid));
  await shared.close();
}

// ---------------------------------------------------------------------------------------------
console.log('== 46. 元を残して、新しいアイコンとして保存：元は変わらず、新しいものが増え、元に戻すは出さない');
{
  const page = await newPage();
  const ids = await seedLibrary(page, [{ kind: 'paint', name: '原本' }, { kind: 'svg', name: '図' }]);
  const before = {};
  for (const id of ids) before[id] = await libGet(page, id);
  await openLibraryManage(page);
  await page.locator('.library-select-start').click();
  await page.locator('.library-select-all').click();
  await page.locator('.library-recolor-open').click();
  await waitPreview(page);
  await page.locator('input[name=recolor-save][value=new]').check();
  await page.waitForTimeout(100);
  check('新しいアイコンとして保存：警告の文が「元のアイコンは変わりません」になる', /1 件は、描いた絵として新しく保存します（元のアイコンは変わりません）/.test(await page.locator('.recolor-summary').textContent()));
  await page.locator('.recolor-apply').click();
  await page.waitForSelector('.recolor-result-title');
  const all = await libIds(page);
  check('元のアイコンは変わらず、新しいアイコンが 2 件増える（名前に（色違い）が付く）', all.length === 4 && (await Promise.all(ids.map(async (id) => (await libGet(page, id)).png === before[id].png))).every(Boolean) && all.filter((i) => /色違い/.test(i)).length === 2, all.join(','));
  check('［元に戻す］は出さず、元は変わっていないと知らせる', !(await page.locator('.recolor-undo').isVisible()) && /元のアイコンは、変わっていません/.test(await page.locator('.recolor-result').textContent()));
  await page.close();
}

// ---------------------------------------------------------------------------------------------
console.log('== 47. 選ぶモードの操作：Space・Shift＋クリック・検索で見えなくなったものは外れる・検索欄の Ctrl+A・Esc の順番');
{
  const page = await newPage();
  const names = ['りんご', 'みかん', 'ぶどう', 'もも', 'すいか'];
  const ids = await seedLibrary(page, names.map((name) => ({ kind: 'paint', name })));
  await openLibraryManage(page);
  const count = () => page.locator('.library-selcount').textContent();
  await page.locator('.library-select-start').click();
  await page.waitForSelector('.library-grid.selecting');
  check('選ぶモードに入ると、先頭のアイコンにフォーカスが移る', await page.evaluate(() => document.activeElement?.classList.contains('library-item')));
  check('選ぶモードの格子は、Tab が止まるのが 1 件だけ（roving tabindex）', (await page.locator('.library-item[tabindex="0"]').count()) === 1 && (await page.locator('.library-item[tabindex="-1"]').count()) === 4);
  await page.keyboard.press(' ');
  check('Space で、フォーカスのあるアイコンを選ぶ（件数が読み上げ領域に出る）', (await count()) === '1 件を選んでいます' && (await page.locator('.library-item').first().getAttribute('aria-selected')) === 'true' && (await page.locator('.library-selcount').getAttribute('role')) === 'status');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ ');
  check('Shift＋Space で、起点から範囲を選ぶ（1〜3 番目）', (await count()) === '3 件を選んでいます');
  await page.keyboard.press(' ');
  check('Space をもう一度で、外れる', (await count()) === '2 件を選んでいます' && (await page.locator('.library-item').nth(2).getAttribute('aria-selected')) === 'false');
  // Shift＋クリックの範囲
  await page.locator('.library-item').nth(4).click({ modifiers: ['Shift'] });
  check('Shift＋クリックで、起点から範囲を足す', (await page.locator('.library-item[aria-selected=true]').count()) >= 4, await count());
  // 検索：見えなくなったものは選びから外れる
  await page.locator('.catalog input[type=search]').fill('りんご');
  await page.waitForTimeout(400);
  check('検索で見えなくなったものは、選びから外れる（件数は、見えているものだけ）', (await page.locator('.library-item').count()) === 1 && (await count()) === '1 件を選んでいます', await count());
  await page.locator('.catalog input[type=search]').fill('');
  await page.waitForTimeout(400);
  check('検索を戻しても、外れたものは選ばれ直さない', (await count()) === '1 件を選んでいます');
  // 検索欄の Ctrl+A は、文字の全選択のまま
  await page.locator('.catalog input[type=search]').focus();
  await page.keyboard.press('Control+a');
  check('検索欄の中の Ctrl+A は、アイコンを選ばない（件数が増えない）', (await count()) === '1 件を選んでいます');
  await page.keyboard.press('Enter');
  check('選ぶモードの検索欄の Enter は、先頭のアイコンを選ばない', (await count()) === '1 件を選んでいます');
  await page.locator('.library-item').first().focus();
  await page.keyboard.press('Control+a');
  check('格子の中の Ctrl+A で、すべて選ばれ、［すべて選ぶ］は［すべて外す］になる', (await count()) === '5 件を選んでいます' && /すべて外す/.test(await page.locator('.library-select-all').textContent()));
  await page.locator('.library-select-all').click();
  check('［すべて外す］で、選びが空になる', (await count()) !== undefined && /クリックか Space/.test(await count()) && (await page.locator('.library-recolor-open').isDisabled()));
  // Esc の順番：選ぶモード → ライブラリ
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  check('Esc 1 回目：選ぶモードを終える（ライブラリは閉じない）・フォーカスは［選んでまとめて変える］', (await page.locator('.library-grid.selecting').count()) === 0 && (await modalCount(page)) === 1 && (await page.locator('.library-grid').getAttribute('role')) === null && await page.evaluate(() => document.activeElement?.classList.contains('library-select-start')));
  check('終えたあと、格子に選びの印（チェック・aria-selected）が残らない', (await page.locator('.library-check').count()) === 0 && (await page.locator('.library-item[aria-selected]').count()) === 0);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  check('Esc 2 回目：ライブラリが閉じる', (await modalCount(page)) === 0);
  await page.close();
}

// ---------------------------------------------------------------------------------------------
console.log('== 48. キーボードだけで：選ぶ → そろえる → 結果を見る → 元に戻す → 閉じる');
{
  const page = await newPage();
  const ids = await seedLibrary(page, [{ kind: 'paint', name: 'キー甲' }, { kind: 'svg', name: 'キー乙' }]);
  const before = {};
  for (const id of ids) before[id] = await libGet(page, id);
  await openLibraryManage(page);
  const tabTo = async (cls) => { for (let n = 0; n < 30; n++) { if (await page.evaluate((c) => document.activeElement?.classList.contains(c), cls)) return true; await page.keyboard.press('Tab'); } return false; };
  await page.locator('.library-select-start').focus();
  await page.keyboard.press('Enter');
  await page.waitForSelector('.library-grid.selecting');
  await page.keyboard.press('Control+a');
  check('キーボード：選ぶモードに入り、Ctrl+A で選べる', (await page.locator('.library-selcount').textContent()) === '2 件を選んでいます');
  check('キーボード：Tab で［色をそろえる…］に着く', await tabTo('library-recolor-open'));
  await page.keyboard.press('Enter');
  await page.waitForSelector('.recolor');
  await waitPreview(page);
  check('ダイアログを開くと、最初の入力（変え方のラジオ）にフォーカスがある', await page.evaluate(() => document.activeElement?.getAttribute('name') === 'recolor-mode'));
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(100);
  check('矢印キーで変え方（ラジオ）を替えられる（2 番目＝色相・彩度・明るさ）', await page.locator('input[name=recolor-mode][value=hsl]').isChecked());
  await page.keyboard.press('ArrowUp');
  await waitPreview(page);
  check('Enter はスライダー・ラジオの上では何も書き込まない（書き込みは［そろえる］だけ）', (await modalCount(page)) === 2 && !(await page.locator('.recolor-result-title').count()));
  check('キーボード：Tab で［そろえる］に着く', await tabTo('recolor-apply'));
  await page.keyboard.press('Enter');
  await page.waitForSelector('.recolor-result-title');
  check('結果の見出しにフォーカスが移る（読み上げられる）', await page.evaluate(() => document.activeElement?.className === 'recolor-result-title'));
  check('キーボード：Tab で［元に戻す］に着いて Enter', await tabTo('recolor-undo'));
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => /元に戻しました/.test(document.querySelector('.recolor-result-title')?.textContent ?? ''));
  check('元に戻した：書く前の画像に一致する', (await Promise.all(ids.map(async (id) => (await libGet(page, id)).png === before[id].png))).every(Boolean));
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  check('閉じると、選ぶモードが終わり、フォーカスは［選んでまとめて変える］に戻る', (await modalCount(page)) === 1 && await page.evaluate(() => document.activeElement?.classList.contains('library-select-start')));
  await page.close();
}

// ---------------------------------------------------------------------------------------------
console.log('== 49. 件数の上限：201 件を選ぶと、200 件までにするよう出し、進ませない（黙って切り捨てない）');
{
  const page = await newPage();
  await seedLibrary(page, Array.from({ length: 201 }, (_, i) => ({ kind: 'plain', name: `n${String(i).padStart(3, '0')}` })));
  await openLibraryManage(page);
  await page.locator('.library-select-start').click();
  await page.waitForSelector('.library-grid.selecting');
  await page.locator('.library-item').first().focus();
  await page.keyboard.press('Control+a');
  const txt = await page.locator('.library-selcount').textContent();
  check('201 件を選ぶと、「200 件までにしてください」が警告の見た目で出る', /201 件を選んでいます。200 件までにしてください/.test(txt) && (await page.locator('.library-selcount.warn').count()) === 1, txt);
  check('上限を超えている間は、［色をそろえる…］が押せず、理由が出る', (await page.locator('.library-recolor-open').isDisabled()) && /200 件まで/.test((await page.locator('.library-recolor-open').getAttribute('title')) ?? ''));
  await page.locator('.library-item').nth(200).click();
  check('1 件外すと、200 件になり、押せる', (await page.locator('.library-selcount').textContent()) === '200 件を選んでいます' && (await page.locator('.library-recolor-open').isEnabled()));
  await page.close();
}

// ---------------------------------------------------------------------------------------------
console.log('== 50. レイアウト（1366×700）：選ぶモードの帯・ダイアログのすべての部品が表示領域に入り、既存の操作が押し出されない');
{
  for (const lang of ['ja', 'en']) {
    const page = await newPage({ en: lang === 'en' });
    const en = lang === 'en';
    await seedLibrary(page, [{ kind: 'paint', name: 'Alpha' }, { kind: 'svg', name: 'Beta' }, { kind: 'photo', name: 'Gamma' }]);
    await page.locator('.menubar button, .menu-title, [role=menubar] *').filter({ hasText: /ツール|Tools/ }).first().click();
    await page.waitForTimeout(250);
    await page.locator('text=/アイコンライブラリ…|Icon library…/').first().click();
    await page.waitForSelector('.library-grid .library-item');
    await page.waitForTimeout(300);
    const geo = () => page.evaluate(() => {
      const m = document.querySelector('.modal-backdrop:last-child .modal').getBoundingClientRect();
      const r = (sel) => { const e = document.querySelector(`.modal-backdrop:last-child ${sel}`); if (!e) return null; const b = e.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), left: Math.round(b.left), right: Math.round(b.right), h: Math.round(b.height) }; };
      const body = document.querySelector('.modal-backdrop:last-child .modal-body');
      return { modal: { top: Math.round(m.top), bottom: Math.round(m.bottom) }, search: r('.library-top input'), start: r('.library-select-start'), grid: r('.library-grid'), selbar: r('.library-selbar'), status: r('.catalog-status'), footer: r('footer'), list: r('.recolor-list'), apply: r('.recolor-apply'), save: r('.recolor-save'), body: { sw: body.scrollWidth, cw: body.clientWidth, sh: body.scrollHeight, ch: body.clientHeight } };
    });
    const g0 = await geo();
    check(`${lang}：ふだんの一覧（選ぶモードの前）：検索・［選んでまとめて変える］・格子・場所の行が、ダイアログの中にあり、検索と同じ高さに並ぶ`, g0.search && g0.start && g0.grid.h > 120 && g0.status.bottom <= g0.modal.bottom && Math.abs(g0.search.top - g0.start.top) <= 6 && g0.start.right <= 1366, JSON.stringify(g0));
    await page.locator('.library-select-start').click();
    await page.locator('.library-select-all').click();
    const g1 = await geo();
    check(`${lang}：選ぶモード：帯と場所の行が、ダイアログの中にあり、格子が潰れない（高さ 120px 以上）・検索欄の位置は変わらない`, g1.selbar.bottom <= g1.status.top + 1 && g1.status.bottom <= g1.modal.bottom && g1.grid.h > 120 && g1.search.top === g0.search.top && g1.body.sw <= g1.body.cw, JSON.stringify(g1));
    await page.screenshot({ path: `${SHOTS}/113-select-mode-${lang}.png` });
    await page.locator('.library-recolor-open').click();
    await waitPreview(page);
    for (const mode of ['colorize', 'hsl', 'mono', 'replace', 'gray']) {
      await page.locator(`input[name=recolor-mode][value=${mode}]`).check();
      await page.waitForTimeout(200);
      const g = await geo();
      check(`${lang}：色をそろえる（${mode}）：［そろえる］・保存のしかた・プレビューの一覧が表示領域に入り、本文が縦にも横にもあふれない`, g.footer.bottom <= 700 && g.modal.bottom <= 700 && g.apply.bottom <= 700 && g.save.bottom <= g.footer.top + 1 && g.list.h >= 60 && g.body.sw <= g.body.cw && g.body.sh <= g.body.ch + 1, JSON.stringify(g));
    }
    await page.screenshot({ path: `${SHOTS}/114-recolor-dialog-${lang}.png` });
    if (en) {
      const jp = await page.evaluate(() => [...document.querySelectorAll('.modal-backdrop:last-child .recolor, .modal-backdrop:last-child header h2, .modal-backdrop:last-child footer')].map((e) => e.textContent).join('\n').match(/[぀-ヿ一-鿿]+/g));
      check('英語：色をそろえるダイアログに、日本語が残らない', !jp, String(jp));
      const bar = await page.evaluate(() => document.querySelector('.library-selbar')?.parentElement?.querySelector('.library-selbar') ? [...document.querySelectorAll('.library-selbar')].map((e) => e.textContent) : []);
      check('英語：選ぶモードの帯にも、日本語が残らない（背面のダイアログ）', !/[぀-ヿ一-鿿]/.test(bar.join('')), bar.join('|'));
      await page.locator('.recolor-apply').click();
      await page.waitForSelector('.recolor-result-title');
      const res = await page.locator('.recolor-result').textContent();
      check('英語：結果の画面も英語（日本語が残らない）', !/[぀-ヿ一-鿿]/.test(res) && /Changed 3/.test(res), res);
    }
    await page.close();
  }
}

// ---------------------------------------------------------------------------------------------
console.log('== 51. ダイアログを閉じる各場面：開いた直後の Esc・変え方を動かしている最中の閉じる・書き込み中の閉じる（中止）で、状態が残らない');
{
  const page = await newPage();
  const ids = await seedLibrary(page, Array.from({ length: 6 }, (_, i) => ({ kind: i % 2 ? 'svg' : 'paint', name: `場面${i}` })));
  const before = {};
  for (const id of ids) before[id] = await libGet(page, id);
  await openLibraryManage(page);
  await page.locator('.library-select-start').click();
  await page.locator('.library-select-all').click();
  // ① 開いた直後に Esc（読み込みの途中）
  await page.locator('.library-recolor-open').click();
  await page.waitForSelector('.recolor');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(600);
  check('開いた直後の Esc：ダイアログが閉じ、エラーも出ず、選ぶモードと選び（6 件）が残る', (await modalCount(page)) === 1 && (await page.locator('.library-selcount').textContent()) === '6 件を選んでいます');
  // ② 変え方を動かしている最中に閉じる
  await page.locator('.library-recolor-open').click();
  await waitPreview(page);
  await page.locator('input[name=recolor-mode][value=gray]').check();
  await page.locator('input[name=recolor-mode][value=colorize]').check();
  await page.locator('.modal-backdrop').last().locator('footer button', { hasText: 'キャンセル' }).click();
  await page.waitForTimeout(600);
  check('プレビューを作っている最中に［キャンセル］：閉じて、何も書き換わらない', (await modalCount(page)) === 1 && (await Promise.all(ids.map(async (id) => (await libGet(page, id)).png === before[id].png))).every(Boolean));
  // ③ 書き込み中に Esc：閉じずに中止になる（いまの 1 件が終わって止まり、書いた分は戻せる）
  await page.locator('.library-recolor-open').click();
  await waitPreview(page);
  await page.locator('.recolor-apply').click();
  check('書き込みを始めても、フォーカスが body に落ちない（進み具合の要素か、結果の見出しにある）', await page.evaluate(() => document.activeElement?.tagName !== 'BODY'));
  await page.keyboard.press('Escape');
  await page.waitForSelector('.recolor-result-title');
  const r = await page.locator('.recolor-result-title').textContent();
  const written = (await Promise.all(ids.map(async (id) => (await libGet(page, id)).png !== before[id].png))).filter(Boolean).length;
  const m = /^(中止しました。)?(?:(\d+) 件を変えました|変えたものはありません)/.exec(r);
  check('書き込み中の Esc：ダイアログは閉じず、中止して結果を出す（見出しの件数が、実際に書いた件数と一致し、全件でなければ「中止しました」が付く）', (await modalCount(page)) === 2 && !!m && Number(m[2] ?? 0) === written && (written === 6 || !!m[1]), `${written} ${r}`);
  if (written > 0 && written < 6) check('中止した分は「行っていません」として名前が出る', /中止したため、行っていません/.test(await page.locator('.recolor-result').textContent()));
  await page.close();
}

// ---------------------------------------------------------------------------------------------
console.log('== 52. 見直し対応：透過する色が効いている絵を単色・グレースケールにしても消えない／2 回目は「前の版が置き換わります」を警告する');
{
  const page = await newPage();
  const ids = await seedLibrary(page, [{ kind: 'keyed', name: '白抜き' }]);
  const before = await libGet(page, ids[0]);
  const opaqueOf = async (b64) => { const p = await b64Pixels(page, b64); let n = 0; for (let i = 3; i < p.data.length; i += 4) if (p.data[i] >= 128) n++; return n; };
  const n0 = await opaqueOf(before.png);
  await openLibraryManage(page);
  await page.locator('.library-select-start').click();
  await page.locator('.library-select-all').click();
  await page.locator('.library-recolor-open').click();
  await waitPreview(page);
  await page.locator('input[name=recolor-mode][value=mono]').check();
  await waitPreview(page);
  const previewOpaque = await page.locator('.recolor-row .recolor-after').first().evaluate((img) => { const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0); const d = x.getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] >= 128) n++; return n; });
  check('白抜きの絵を単色にするプレビューは、変えたあとの画像の不透明な画素が、変える前と同じ数だけ残る（焼き込みがないと、白に近い色が抜かれて減る）', previewOpaque === n0 && n0 > 0 && !/消えて/.test(await page.locator('.recolor-row').first().textContent()), `${previewOpaque} ${n0}`);
  check('1 回目（前の版がないアイコン）には、前の版が置き換わる警告は出ない', !/いまある前の版が置き換わります/.test(await page.locator('.recolor-summary').textContent()));
  await page.locator('.recolor-apply').click();
  await page.waitForSelector('.recolor-result-title');
  const after = await libGet(page, ids[0]);
  check('単色にしたあとも、不透明な画素の数が同じ（絵が消えていない）・透過する色は焼き込まれて options では効かない', (await opaqueOf(after.png)) === n0 && n0 > 0 && after.options.transparent === false, `${n0} ${await opaqueOf(after.png)}`);
  await closeAllModals(page);
  // 2 回目：前の版を持つので、警告が出る
  await openLibraryManage(page);
  await page.locator('.library-select-start').click();
  await page.locator('.library-select-all').click();
  await page.locator('.library-recolor-open').click();
  await page.locator('input[name=recolor-mode][value=hsl]').check();
  await page.locator('.recolor-pane:not([hidden]) input[type=range]').first().fill('90');
  await waitPreview(page);
  check('2 回目：いまある前の版が置き換わる警告が出る（元に戻せなくなる旨）', /いまある前の版が置き換わります/.test(await page.locator('.recolor-summary').textContent()));
  await page.locator('input[name=recolor-save][value=new]').check();
  check('「新しいアイコンとして保存」に替えると、その警告は出ない', !/いまある前の版が置き換わります/.test(await page.locator('.recolor-summary').textContent()));
  await page.close();
}

// ---------------------------------------------------------------------------------------------
// 0.6.0：レイヤーの保存形式（元画像の補助チャンク saSH。SPEC §31）。ブラウザ（createImageBitmap・<img>）が、チャンク入りの PNG を、
// チャンクなしの同じ絵と同じ画素で読むこと／ダミーのホストのライブラリで、読み込み・出力の大きさの変更・保存・一括変更でチャンクがどうなるか。
// 旧版の decodePng・recoverFromSource の読み方は、Vitest（paintLegacyRead.test.ts・paintLayerPaths.test.ts）が旧版の実物で確かめる。

/** ページの中で使う部品：レイヤーを作る・PNG にチャンクを差し込む・ブラウザで読む。 */
const LAYER_KIT = `
  const pngMod = await import('/src/icon/paint/png.ts');
  const srcMod = await import('/src/icon/paint/paintSource.ts');
  const chunkMod = await import('/src/icon/paint/layerChunk.ts');
  const layersMod = await import('/src/icon/paint/layers.ts');
  const transform = await import('/src/icon/paint/transform.ts');
  const rng = (seed) => { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 0x100000000; }; };
  const makeLayers = (canvas, n, seed) => {
    const r = rng(seed); const layers = [];
    for (let i = 0; i < n; i++) {
      const data = new Uint8ClampedArray(canvas * canvas * 4);
      for (let k = 0; k < canvas * canvas; k++) { const v = r(); data.set([Math.floor(r() * 256), Math.floor(r() * 256), Math.floor(r() * 256), v < 0.55 ? 0 : v < 0.75 ? 1 + Math.floor(r() * 254) : 255], k * 4); }
      layers.push({ name: i === 0 ? '下絵' : 'レイヤー ' + (i + 1), visible: i !== 2, opacity: i % 3 === 1 ? 60 : 100, recipe: null, pixels: { data, width: canvas, height: canvas } });
    }
    return { active: n - 1, layers };
  };
  const crcTable = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = (b) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const mkChunk = (type, data, crcOk = true) => { const o = new Uint8Array(12 + data.length); const v = new DataView(o.buffer); v.setUint32(0, data.length); for (let i = 0; i < 4; i++) o[4 + i] = type.charCodeAt(i); o.set(data, 8); v.setUint32(8 + data.length, crcOk ? crc32(o.subarray(4, 8 + data.length)) : 0xdeadbeef); return o; };
  const insertAt = (png, at, chunk) => { const o = new Uint8Array(png.length + chunk.length); o.set(png.subarray(0, at)); o.set(chunk, at); o.set(png.subarray(at), at + chunk.length); return o; };
  const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const toCanvasPixels = (src, w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(src, 0, 0); return { w, h, d: Array.from(x.getImageData(0, 0, w, h).data) }; };
  const readers = {
    createImageBitmap: async (bytes) => { const b = await createImageBitmap(new Blob([bytes], { type: 'image/png' })); const r = toCanvasPixels(b, b.width, b.height); b.close(); return r; },
    img: async (bytes) => { const url = URL.createObjectURL(new Blob([bytes], { type: 'image/png' })); try { const i = new Image(); i.src = url; await i.decode(); return toCanvasPixels(i, i.naturalWidth, i.naturalHeight); } finally { URL.revokeObjectURL(url); } },
  };
  const samePx = (a, b) => a.w === b.w && a.h === b.h && a.d.length === b.d.length && a.d.every((v, i) => v === b.d[i]);
`;
const kitEval = (page, body, arg = null) => page.evaluate(`(async () => { const arg = ${JSON.stringify(arg)}; ${LAYER_KIT} ${body} })()`);

console.log('== 53a. ブラウザ（createImageBitmap・<img>）が、チャンク入りの PNG を、チャンクなしの同じ絵と同じ画素で読む（書く経路 × ブラウザの読む経路）');
{
  const page = await newPage();
  const res = await kitEval(page, `
    const rows = [];
    const both = async (name, withChunk, plain) => {
      for (const [rn, rd] of Object.entries(readers)) {
        let a = null, b = null, why = '';
        try { a = await rd(withChunk); } catch (e) { why = 'チャンク入りが読めない：' + e; }
        try { b = await rd(plain); } catch (e) { why += ' チャンクなしが読めない：' + e; }
        rows.push({ name, reader: rn, ok: !!a && !!b && samePx(a, b), why });
      }
    };
    // 書く経路：paintedSource（レイヤーあり）・出力の大きさの変更（rebuild）・倍率が合わない元画像の作り直し。キャンバス 16・32・64、枚数 1・3・8
    for (const canvas of [16, 32, 64]) for (const n of [1, 3, 8]) {
      const l = makeLayers(canvas, n, canvas * 31 + n);
      const flat = layersMod.compositeLayers(l.layers, canvas, canvas);
      const withLayers = srcMod.paintSourceBytes(flat, canvas, 32, l);
      const plain = srcMod.paintSourceBytes(flat, canvas, 32, null);
      if (!withLayers.carried) rows.push({ name: 'チャンクを書けない ' + canvas + '/' + n, reader: '-', ok: false, why: '' });
      await both('paintedSource ' + canvas + 'px ' + n + ' 枚（出力 32）', withLayers.bytes, plain.bytes);
      for (const out of [64, 16]) {
        const found = chunkMod.readLayers(withLayers.bytes, canvas);
        const px = transform.recoverFromSource(pngMod.decodePng(withLayers.bytes), canvas);
        const re = srcMod.paintSourceBytes(px, canvas, out, found.kind === 'layers' ? found.value : null);
        await both('rebuild ' + canvas + 'px ' + n + ' 枚（出力 32→' + out + '）', re.bytes, srcMod.paintSourceBytes(px, canvas, out, null).bytes);
        if (found.kind !== 'layers') rows.push({ name: 'rebuild でレイヤーが読めない', reader: '-', ok: false, why: '' });
      }
    }
    // 壊れた・変なチャンク（ブラウザは、どれも無視して読めるはず）：CRC 違い・長さ 0・1MB・2 つ・IDAT のあと・種類が大文字（決まり上は「重要」ではなく、知らないものは…）
    const l = makeLayers(16, 3, 5); const flat = layersMod.compositeLayers(l.layers, 16, 16);
    const good = srcMod.paintSourceBytes(flat, 16, 32, l).bytes; const plain = srcMod.paintSourceBytes(flat, 16, 32, null).bytes;
    const payload = pngMod.readSaShChunk(good).data;
    const at = 8 + 25;
    await both('CRC 違い', insertAt(plain, at, mkChunk('saSH', payload, false)), plain);
    await both('長さ 0', insertAt(plain, at, mkChunk('saSH', new Uint8Array(0))), plain);
    await both('1MB', insertAt(plain, at, mkChunk('saSH', new Uint8Array(1024 * 1024).fill(9))), plain);
    await both('2 つ', insertAt(insertAt(plain, at, mkChunk('saSH', payload)), at, mkChunk('saSH', payload)), plain);
    await both('IDAT のあと', insertAt(plain, plain.length - 12, mkChunk('saSH', payload)), plain);
    // 大きな 64px・8 枚（約 140KB）
    const l8 = makeLayers(64, 8, 77); const f8 = layersMod.compositeLayers(l8.layers, 64, 64);
    const big = srcMod.paintSourceBytes(f8, 64, 64, l8);
    await both('64px・8 枚（チャンク約 140KB）', big.bytes, srcMod.paintSourceBytes(f8, 64, 64, null).bytes);
    return { rows, chunkBytes: pngMod.readSaShChunk(big.bytes).data.length };
  `);
  const bad = res.rows.filter((r) => !r.ok);
  check(`53a：チャンク入りの PNG を createImageBitmap・<img> で読んだ画素が、チャンクなしと 1 バイトも違わない（${res.rows.length} 通り：書く経路 × 読む経路 2 種。64px・8 枚のチャンクは ${res.chunkBytes} バイト）`, bad.length === 0 && res.rows.length >= 60, JSON.stringify(bad.slice(0, 3)));
  await page.close();
}

/** ダミーのホストのライブラリに、レイヤー付きの描いた絵（16×16・3 枚）を入れる。kind：layered＝正しいもの、stale＝古いチャンクが新しい絵に付いたもの、broken＝CRC が壊れたもの。 */
async function seedLayered(page, kind = 'layered', name = 'レイヤー') {
  return kitEval(page, `
    const { process: proc, defaultIconOptions } = await import('/src/icon/render.ts');
    const { invoke } = await window.__mod('bridge.ts');
    const l = makeLayers(16, 3, 4242); const flat = layersMod.compositeLayers(l.layers, 16, 16);
    let bytes = srcMod.paintSourceBytes(flat, 16, 32, l).bytes;
    if (arg.kind === 'stale') {
      // 絵だけを新しい絵に差し替え、古いチャンクを残した元画像（古い版が IDAT だけ書き直した形）
      const other = layersMod.compositeLayers(makeLayers(16, 2, 99).layers, 16, 16);
      bytes = pngMod.encodePng(transform.upscaleNearest(other, 2), { saSH: pngMod.readSaShChunk(bytes).data });
    } else if (arg.kind === 'v2') {
      // 新しい版（2）のチャンク：中身は版 1 のままでも、版の 1 バイト目が 2 なら、この版は使わず、そのまま残す
      const payload = pngMod.readSaShChunk(bytes).data.slice(); payload[0] = 2;
      bytes = pngMod.encodePng(transform.upscaleNearest(flat, 2), { saSH: payload });
    } else if (arg.kind === 'broken') { bytes = new Uint8Array(bytes); bytes[8 + 25 + 8 + 30] ^= 0xff; }
    const o = { ...defaultIconOptions(32), padding: 2, trim: false, badge: 'plus', paint: { v: 1, canvas: 16 } };
    const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const c = document.createElement('canvas'); proc({ image: bmp, isSvg: false, width: 32, height: 32 }, o, c);
    const res = await invoke('library.save', { name: arg.name, tags: [], png: c.toDataURL('image/png').split(',')[1], source: b64(bytes), sourceName: 'layered.png', sourceContentType: 'image/png', options: o });
    return { id: res.id, flatB64: b64(new Uint8Array(flat.data)) };
  `, { kind, name });
}

/** ライブラリのアイコンの元画像（PNG）を読んで、レイヤーの状況を返す。 */
const layerStatus = (page, id, flatB64) => kitEval(page, `
  const { invoke } = await window.__mod('bridge.ts');
  const d = await invoke('library.get', { id: arg.id });
  const bytes = unb64(d.source);
  const px = pngMod.decodePng(bytes);
  const r = chunkMod.readLayers(bytes, 16);
  const chunk = pngMod.readSaShChunk(bytes).kind;
  let composite = null;
  if (r.kind === 'layers') { const c = layersMod.compositeLayers(r.value.layers, 16, 16); const flat = transform.recoverFromSource(px, 16); composite = c.data.every((v, i) => v === flat.data[i]); }
  const outHasChunk = pngMod.readSaShChunk(unb64(d.png)).kind;
  const flatNow = px ? transform.recoverFromSource(px, 16) : null;
  const sameAsSeed = flatNow && arg.flat ? Array.from(flatNow.data).every((v, i) => v === unb64(arg.flat)[i]) : null;
  return { kind: r.kind, reason: r.reason ?? null, count: r.kind === 'layers' ? r.value.layers.length : 0, composite, chunk, width: px?.width ?? 0, options: d.options, outHasChunk, revision: d.revision, sameAsSeed };
`, { id, flat: flatB64 });

console.log('== 53b. ダミーのホストのライブラリ：レイヤー付きの絵を開く → 出力の大きさを変える → 保存すると、チャンクが書き直されて残る（options は {v:1, canvas} のまま・出力の画像にチャンクなし）');
{
  const page = await newPage();
  const { id, flatB64 } = await seedLayered(page);
  const before = await layerStatus(page, id, flatB64);
  check('53b 前提：ライブラリの元画像に、レイヤー 3 枚のチャンクがあり、読める（合成が絵と一致）', before.kind === 'layers' && before.count === 3 && before.composite === true && before.width === 32, JSON.stringify(before));
  await openFromLibrary(page);
  const toastText = async () => (await page.locator('.toast, [role=status]').allTextContents()).join('|');
  check('53b ライブラリから開いても、「レイヤーの情報が絵と合わない」とは出ない（正しいチャンクは黙って通る）', !/レイヤーの情報が絵と合わない/.test(await toastText()), await toastText());
  check('53b 描いた絵として開く（［描いて編集…］が出る）', await page.locator('.icon-paint-edit').isVisible());
  const shotBefore = await page.locator('.icon-preview img').first().evaluate((i) => i.src);
  await page.screenshot({ path: `${SHOTS}/80-layered-open.png` });
  // 出力の大きさを 32 → 64 に変える（rebuildPaintSource：描いた絵から元画像を作り直す。チャンクは書き直す）
  await page.locator('select[data-opt="size"]').selectOption('64');
  await page.waitForTimeout(900);
  await page.locator('.icon-options input[type=checkbox]').last().check();
  check('53b 保存のしかたは、自分のフォルダなので上書き', await page.locator('[data-lib-mode=overwrite]').isChecked());
  await apply(page);
  await page.waitForTimeout(800);
  const after = await layerStatus(page, id, flatB64);
  check('53b 出力の大きさを変えて上書き保存しても、チャンクが残る（枚数 3・合成が絵と一致・元画像は 64px に作り直された）', after.kind === 'layers' && after.count === 3 && after.composite === true && after.width === 64 && after.revision !== before.revision, JSON.stringify(after));
  check('53b 絵そのものは、保存の前後で 1 バイトも変わらない', after.sameAsSeed === true, JSON.stringify(after));
  check('53b options は {paint:{v:1,canvas:16}}（v を上げない・キーを足さない）で、出力の画像にチャンクはない', JSON.stringify(after.options.paint) === '{"v":1,"canvas":16}' && after.options.size === 64 && after.outHasChunk === 'none', JSON.stringify(after.options));
  check('53b 書き込んだ options に、レイヤー・レシピの跡がない', !/saSH|layers|recipe/i.test(JSON.stringify(after.options)));
  // 何も変えずに、もう一度開いて保存しても同じ（バイト列をそのまま運ぶ経路）
  await openFromLibrary(page);
  await page.locator('.icon-options input[type=checkbox]').last().check();
  await apply(page);
  await page.waitForTimeout(600);
  const again = await layerStatus(page, id, flatB64);
  check('53b 開き直して保存し直しても、チャンクが残る', again.kind === 'layers' && again.count === 3 && again.composite === true, JSON.stringify(again));
  void shotBefore;
  await page.context().close();
}

console.log('== 53c. 古いチャンク・壊れたチャンク：開くと「1 枚の絵として開きます」と知らせ、レイヤーは使わない。保存し直すと、チャンクのない 1 枚の絵になる');
{
  for (const kind of ['stale', 'broken']) {
    const page = await newPage();
    const { id, flatB64 } = await seedLayered(page, kind);
    const pre = await layerStatus(page, id, flatB64);
    check(`53c(${kind}) 前提：チャンクは元画像に残っていて、検査では弾かれる`, pre.kind === 'rejected' && pre.reason === (kind === 'stale' ? 'mismatch' : 'broken'), JSON.stringify(pre));
    await openFromLibrary(page);
    const t = (await page.locator('.toast, [role=status]').allTextContents()).join('|');
    check(`53c(${kind}) 「レイヤーの情報が絵と合わないため、1 枚の絵として開きます」と知らせる`, /レイヤーの情報が絵と合わないため、1 枚の絵として開きます/.test(t), t);
    check(`53c(${kind}) 描いた絵として開く（描き直せる）`, await page.locator('.icon-paint-edit').isVisible());
    await page.click('.icon-paint-edit');
    await page.waitForSelector('.paint-canvas');
    check(`53c(${kind}) ペイント画面が 16 × 16 の 1 枚の絵で開く（例外なし）`, /16 × 16/.test(await page.locator('.paint-info').textContent()));
    await finishPaint(page);
    await page.locator('.icon-options input[type=checkbox]').last().check();
    await apply(page);
    await page.waitForTimeout(700);
    const post = await layerStatus(page, id, flatB64);
    check(`53c(${kind}) ペイント画面で［完了］して保存し直すと、チャンクのない 1 枚の絵になる`, post.kind === 'none' && post.chunk === 'none', JSON.stringify(post));
    await page.context().close();
  }
  // 新しい版（2）のチャンク：「新しい版」の知らせ（絵と合わない、とは別）。何も変えずに［完了］して保存し直すと、チャンクがバイト列のまま残る。絵を変えると落ちて知らせる
  for (const [label, kind, changeIt] of [['v2・変えない', 'v2', false], ['v2・変える', 'v2', true], ['版 1・変えない', 'layered', false], ['版 1・変える', 'layered', true]]) {
    const page = await newPage();
    const { id, flatB64 } = await seedLayered(page, kind);
    const pre = await layerStatus(page, id, flatB64);
    const rawBefore = await kitEval(page, `const { invoke } = await window.__mod('bridge.ts'); const d = await invoke('library.get', { id: arg }); return Array.from(pngMod.readSaShChunk(unb64(d.source)).data ?? []);`, id);
    await openFromLibrary(page);
    const t0 = (await page.locator('.toast, [role=status]').allTextContents()).join('|');
    if (kind === 'v2') check(`53c(${label}) 「新しい版の Sash で作られたため、この版では使えません」と知らせる（絵と合わない、とは言わない）`, /新しい版の Sash で作られたため/.test(t0) && !/絵と合わない/.test(t0), t0);
    else check(`53c(${label}) 正しい版 1 は、開くときに知らせない`, !/レイヤーの情報|新しい版の Sash で作られた/.test(t0), t0);
    await page.click('.icon-paint-edit');
    await page.waitForSelector('.paint-canvas');
    if (changeIt) { await setPrimary(page, '#00aa00'); await click(page, 16, 7, 7); }
    await finishPaint(page);
    const t1 = (await page.locator('.toast, [role=status]').allTextContents()).join('|');
    await page.locator('.icon-options input[type=checkbox]').last().check();
    await apply(page);
    await page.waitForTimeout(700);
    const post = await layerStatus(page, id, flatB64);
    const rawAfter = await kitEval(page, `const { invoke } = await window.__mod('bridge.ts'); const d = await invoke('library.get', { id: arg }); return Array.from(pngMod.readSaShChunk(unb64(d.source)).data ?? []);`, id);
    // 0.6.0 第 2 段階：ペイント画面がレイヤーを扱うので、版 1 は、絵を変えても、レイヤーごと書き直されて残る（落ちるのは、使えない新しい版の情報だけ）
    if (changeIt && kind === 'layered') check(`53c(${label}) 絵（作業中の、非表示のレイヤー）を変えると、レイヤー 3 枚のチャンクが書き直されて残る（バイト列は変わる。落ちたとは言わない）`, post.kind === 'layers' && post.count === 3 && post.composite === true && rawAfter.length > 0 && !(rawBefore.length === rawAfter.length && rawBefore.every((v, i) => v === rawAfter[i])) && !/レイヤーの情報は残りませんでした/.test(t1), JSON.stringify({ post, t1 }));
    else if (changeIt) check(`53c(${label}) 絵を変えると、使えなかった新しい版のチャンクが落ちて、落ちたと知らせる`, post.chunk === 'none' && /レイヤーの情報は残りませんでした/.test(t1), JSON.stringify({ post, t1 }));
    else check(`53c(${label}) 何も変えずに［完了］して保存し直すと、チャンクがバイト列のまま残る（絵は変わらない）`, pre.chunk === 'ok' && post.chunk === 'ok' && post.kind === (kind === 'v2' ? 'newer' : 'layers') && rawBefore.length > 0 && rawBefore.length === rawAfter.length && rawBefore.every((v, i) => v === rawAfter[i]) && post.sameAsSeed === true, JSON.stringify({ pre, post }));
    await page.context().close();
  }
  // ペイント画面でキャンバスの大きさを変えて［完了］すると、全レイヤーが同じ大きさになり、チャンクは書き直されて残る（0.6.0 第 2 段階）
  {
    const page = await newPage();
    const { id, flatB64 } = await seedLayered(page);
    await openFromLibrary(page);
    await page.click('.icon-paint-edit');
    await page.waitForSelector('.paint-canvas');
    await page.locator('#paint-tab-image').click();
    await page.locator('.paint-image select[aria-label="キャンバスの大きさ"]').selectOption('32');
    await page.locator('.paint-image button:has-text("大きさを変える"), .paint-image button:has-text("Resize")').click();
    await page.waitForTimeout(300);
    await finishPaint(page);
    const t3 = (await page.locator('.toast, [role=status]').allTextContents()).join('|');
    await page.locator('.icon-options input[type=checkbox]').last().check();
    await apply(page);
    await page.waitForTimeout(700);
    const st = await kitEval(page, `const { invoke } = await window.__mod('bridge.ts'); const d = await invoke('library.get', { id: arg }); const b = unb64(d.source); const r = chunkMod.readLayers(b, d.options.paint.canvas); return { kind: r.kind, count: r.kind === 'layers' ? r.value.layers.length : 0, canvas: d.options.paint.canvas };`, id);
    check('53c キャンバスの大きさを変えて［完了］すると、全レイヤーが 32 になり、レイヤー 3 枚のチャンクが残る（落ちたとは言わない）', st.kind === 'layers' && st.count === 3 && st.canvas === 32 && !/レイヤーの情報は残りませんでした/.test(t3), `${JSON.stringify(st)} ${t3}`);
    void flatB64;
    await page.context().close();
  }
  // レイヤー付きの正しい絵は、ペイント画面でレイヤーごと開く（0.6.0 第 2 段階。知らせは要らない）。新しい版（2）の情報は、使えないと知らせて 1 枚の絵として開く
  const page = await newPage();
  const { id } = await seedLayered(page);
  await openFromLibrary(page);
  await page.click('.icon-paint-edit');
  await page.waitForSelector('.paint-canvas');
  await page.locator('#paint-tab-layers').click();
  const t2 = (await page.locator('.toast, [role=status]').allTextContents()).join('|');
  check('53c レイヤー付きの絵を、ペイント画面で開くと、レイヤー 3 枚のまま開く（扱えないという知らせは出ない）', (await page.locator('.paint-layer-row').count()) === 3 && !/扱えません/.test(t2), t2);
  const pv2 = await newPage();
  await seedLayered(pv2, 'v2');
  await openFromLibrary(pv2);
  await pv2.click('.icon-paint-edit');
  await pv2.waitForSelector('.paint-canvas');
  await pv2.locator('#paint-tab-layers').click();
  const t2v = (await pv2.locator('.toast, [role=status]').allTextContents()).join('|');
  check('53c 新しい版（2）のレイヤー情報は、1 枚の絵として開き、使えないと知らせる', (await pv2.locator('.paint-layer-row').count()) === 1 && /新しい版の Sash で作られたため、この版では扱えません/.test(t2v), t2v);
  await pv2.context().close();
  void id;
  await page.context().close();
}

console.log('== 53d. 色の一括変更：レイヤー付きの絵は、1 枚にまとめた絵に色をかけて保存し、チャンクは書かない。プレビューに件数を警告で出す（日本語・English）');
{
  for (const en of [false, true]) {
    const page = await newPage({ en });
    const lay = await seedLayered(page, 'layered', en ? 'Layered' : 'レイヤー付き');
    const broken = await seedLayered(page, 'broken', en ? 'Broken' : '壊れたもの');
    const plain = (await seedLibrary(page, [{ kind: 'paint', name: en ? 'Plain' : '普通の絵' }]))[0];
    await openLibraryManage(page);
    await page.locator('.library-select-start').click();
    await page.locator('.library-select-all').click();
    await page.locator('.library-recolor-open').click();
    await waitPreview(page);
    const rows = await page.locator('.recolor-row').evaluateAll((els) => els.map((e) => ({ name: e.querySelector('.recolor-name')?.textContent ?? e.textContent, note: e.querySelector('.recolor-note')?.textContent ?? '' })));
    const noteOf = (re) => rows.find((r) => re.test(r.name))?.note ?? '';
    const layerNote = en ? /3 layers will be merged into one/ : /レイヤー 3 枚を 1 枚にまとめて保存します/;
    check(`53d${en ? '(en)' : ''} レイヤー付きの行に、レイヤーが失われる警告が出る`, layerNote.test(noteOf(en ? /Layered/ : /レイヤー付き/)), JSON.stringify(rows));
    check(`53d${en ? '(en)' : ''} 壊れたチャンクの行・普通の絵の行には、出ない（読み込み側も 1 枚の絵として開くので、失われるものがない）`, !/レイヤー|merged into one/.test(noteOf(en ? /Broken/ : /壊れた/)) && !/レイヤー|merged into one/.test(noteOf(en ? /Plain/ : /普通/)), JSON.stringify(rows));
    const summary = await page.locator('.recolor-summary').textContent();
    check(`53d${en ? '(en)' : ''} まとめに「1 件」の警告が出る`, en ? /1 will have their layers merged into one/.test(summary) : /1 件は、レイヤーを 1 枚にまとめて保存します/.test(summary), summary);
    await page.screenshot({ path: `${SHOTS}/81-recolor-layers-${en ? 'en' : 'ja'}.png` });
    if (!en) {
      const before = await layerStatus(page, lay.id, lay.flatB64);
      await page.locator('.recolor-apply').click();
      await page.waitForSelector('.recolor-result-title');
      const after = await layerStatus(page, lay.id, lay.flatB64);
      check('53d 書き込んだ元画像にチャンクはなく、絵は色が変わっている（1 枚にまとめた絵に色をかけた）', before.kind === 'layers' && after.chunk === 'none' && after.kind === 'none' && after.sameAsSeed === false && after.width === 32, JSON.stringify({ before, after }));
      check('53d options は {paint:{v:1,canvas:16}} のまま・出力の画像にチャンクなし', JSON.stringify(after.options.paint) === '{"v":1,"canvas":16}' && after.outHasChunk === 'none', JSON.stringify(after.options));
      const brokenAfter = await layerStatus(page, broken.id, broken.flatB64);
      check('53d 壊れたチャンクのアイコンも、書き直したあとは、チャンクがない', brokenAfter.chunk === 'none', JSON.stringify(brokenAfter));
      void plain;
    }
    await page.context().close();
  }
}


// ---------------------------------------------------------------------------------------------
// 0.6.0 第 2 段階：レイヤーの画面と操作（SPEC §31.12〜）。パネル・キーボード・保存して開き直す・縁取り／影・スタンプ／文字の置き先・レイアウト・英語。
// ペイント画面の stage の data-flat は、いま見せている絵（合成）の FNV-1a（検査のためだけの属性。保存した元画像の絵と突き合わせる）。

/** マウスを枠の外へ出して、描き直しを待ってから、絵の上の画素の色を読む。 */
const seenL = async (page, size, x, y) => { await away(page); await page.waitForTimeout(150); return seen(page, size, x, y); };
const layersTab = (page) => page.locator('#paint-tab-layers').click();
/** 一覧（上が前面）の行。 */
const layerRows = (page) => page.locator('.paint-layer-row').evaluateAll((els) => els.map((e) => ({
  name: e.querySelector('.paint-layer-name')?.textContent ?? e.querySelector('.paint-layer-name-input')?.value ?? '',
  selected: e.getAttribute('aria-selected') === 'true',
  visible: e.querySelector('.paint-layer-eye')?.getAttribute('aria-pressed') === 'true',
  tab: e.tabIndex,
  meta: e.querySelector('.paint-layer-meta')?.textContent ?? '',
})));
const layerNames = async (page) => (await layerRows(page)).map((r) => r.name);
const flatHash = async (page) => { await page.waitForTimeout(160); return page.locator('.paint-stage').getAttribute('data-flat'); };
const lact = (page, key) => page.locator(`[data-layer-action=${key}]`).click();
const undoLabel = async (page) => (await undoTitle(page)) ?? '';
const rowByName = (page, name) => page.locator('.paint-layer-row', { has: page.locator('.paint-layer-name', { hasText: name }) });
/** ペイント画面を新しく開いて、レイヤーのタブにする。 */
async function openNewPaint(page, size = 16) {
  await openIconEditor(page);
  await drawNew(page, size);
}
/** 3 枚のレイヤー（レイヤー 1 に赤・2 に緑・3 に青の点）の絵をペイント画面の中で作る（16×16）。 */
async function buildThree(page) {
  await setPrimary(page, '#ff0000');
  await click(page, 16, 2, 2);
  await page.keyboard.press('Control+Shift+N');
  await setPrimary(page, '#00ff00');
  await click(page, 16, 5, 2);
  await page.keyboard.press('Control+Shift+N');
  await setPrimary(page, '#0000ff');
  await click(page, 16, 8, 2);
}
/** ライブラリの元画像から、レイヤーの状況（チャンクの有無・枚数・名前・表示・不透明度・作業中・絵の FNV・合成の一致・options.paint.canvas）を読む。 */
const layerInfo = (page, id) => kitEval(page, `
  const { invoke } = await window.__mod('bridge.ts');
  const d = await invoke('library.get', { id: arg.id });
  const bytes = unb64(d.source);
  const canvas = d.options?.paint?.canvas ?? 16;
  const dec = pngMod.decodePng(bytes);
  const flat = dec ? transform.recoverFromSource(dec, canvas) : null;
  const fnv = (a) => { let h = 0x811c9dc5; for (let i = 0; i < a.length; i++) { h ^= a[i]; h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(16); };
  const r = chunkMod.readLayers(bytes, canvas);
  const chunk = pngMod.readSaShChunk(bytes).kind;
  const out = { chunk, kind: r.kind, canvas, flat: flat ? fnv(flat.data) : null, outChunk: pngMod.readSaShChunk(unb64(d.png)).kind, options: d.options };
  if (r.kind === 'layers') {
    const comp = layersMod.compositeLayers(r.value.layers, canvas, canvas);
    out.composite = fnv(comp.data) === out.flat;
    out.count = r.value.layers.length;
    out.active = r.value.active;
    out.layers = r.value.layers.map((l) => ({ name: l.name, visible: l.visible, opacity: l.opacity, alpha: Array.from({ length: canvas * canvas }, (_, i) => l.pixels.data[i * 4 + 3]).reduce((n, v) => n + (v ? 1 : 0), 0) }));
  }
  return out;
`, { id });

console.log('== 54a. レイヤーのパネル（マウス）：追加・描く・表示・不透明度・名前・複製・削除・並べ替え・結合。どれも 1 手で、元に戻す・やり直すで戻る');
{
  const page = await newPage();
  await openNewPaint(page);
  await setPrimary(page, '#ff0000');
  await click(page, 16, 2, 2);
  const h0 = await flatHash(page);
  await layersTab(page);
  let rows = await layerRows(page);
  check('54a 右の列に 4 つ目のタブ［レイヤー］。最初は 1 枚（レイヤー 1）で、作業中', (await page.locator('.paint-tab').count()) === 4 && rows.length === 1 && rows[0].name === 'レイヤー 1' && rows[0].selected && rows[0].visible, JSON.stringify(rows));
  check('54a 1 枚のあいだは、上の帯・下の帯に、レイヤーの切り替えは出ない', !(await page.locator('.paint-layer-switch').isVisible()));
  check('54a 1 枚のときの削除・上へ・下へ・下と結合・すべて結合は、押せない', await page.locator('[data-layer-action=delete]').isDisabled() && await page.locator('[data-layer-action=up]').isDisabled() && await page.locator('[data-layer-action=down]').isDisabled() && await page.locator('[data-layer-action=merge-down]').isDisabled() && await page.locator('[data-layer-action=merge-all]').isDisabled());
  await page.screenshot({ path: `${SHOTS}/90-layers-one.png` });
  await lact(page, 'add');
  rows = await layerRows(page);
  check('54a ［追加］：作業中のレイヤーの上に「レイヤー 2」が足され、作業中になる。履歴は 1 手', rows.length === 2 && rows[0].name === 'レイヤー 2' && rows[0].selected && !rows[1].selected && /レイヤーを追加/.test(await undoLabel(page)), JSON.stringify(rows));
  check('54a レイヤーが 2 枚になると、下の帯に作業中のレイヤーの切り替えが出る', await page.locator('.paint-layer-switch').isVisible() && (await page.locator('.paint-layer-select').inputValue()) === '1');
  check('54a 追加しても見たままの絵は変わらない（空のレイヤー）', (await flatHash(page)) === h0);
  await setPrimary(page, '#0000ff');
  await click(page, 16, 5, 2);
  await layersTab(page);
  await away(page);
  await page.waitForTimeout(150);
  const blueOn2 = await seenL(page, 16, 5, 2);
  const redStill = await seenL(page, 16, 2, 2);
  check('54a 描くのは作業中のレイヤー（2 枚目）だけ：青が見え、下の赤も見える', blueOn2[2] > 200 && blueOn2[0] < 60 && isRed(redStill), JSON.stringify({ blueOn2, redStill }));
  // 表示・非表示（下のレイヤーの目）
  await rowByName(page, 'レイヤー 1').locator('.paint-layer-eye').click();
  await away(page);
  check('54a 目のボタン：下のレイヤーを非表示にすると、赤が消える（青は残る）。履歴は 1 手', !isRed(await seenL(page, 16, 2, 2)) && (await seenL(page, 16, 5, 2))[2] > 200 && /レイヤーの表示の切り替え/.test(await undoLabel(page)));
  check('54a 非表示のレイヤーがあると、注意が出る（完了した絵に入らない）', /完了した絵に入りません/.test((await page.locator('.paint-layer-hint').textContent()) ?? '') && await page.locator('.paint-layer-hint').isVisible());
  await page.keyboard.press('Control+z');
  await away(page);
  check('54a 元に戻す：赤が戻る。非表示の注意も消える', isRed(await seenL(page, 16, 2, 2)) && !(await page.locator('.paint-layer-hint').isVisible()));
  await page.keyboard.press('Control+y');
  await page.keyboard.press('Control+z');
  // 不透明度：スライダーを離したとき 1 手
  const nBefore = await page.locator('.paint-undo').getAttribute('title');
  await page.locator('.paint-layer-opacity-range').fill('50');
  await away(page);
  const half = await seenL(page, 16, 5, 2);
  check('54a 不透明度 50：青が半透明（下の市松が混ざって、青そのものでなくなる）。履歴は 1 手', half[2] > 100 && (half[0] > 60 || half[1] > 60) && /レイヤーの不透明度/.test(await undoLabel(page)) && (await undoLabel(page)) !== nBefore, JSON.stringify(half));
  check('54a 一覧に不透明度（50%）が出る', (await layerRows(page))[0].meta === '50%');
  await page.keyboard.press('Control+z');
  check('54a 元に戻す：不透明度が 100 に戻る（スライダーの値も）', (await page.locator('.paint-layer-opacity-range').inputValue()) === '100' && (await layerRows(page))[0].meta === '');
  // 名前の変更（ダブルクリック）
  await rowByName(page, 'レイヤー 2').locator('.paint-layer-name').dblclick();
  check('54a 名前をダブルクリックすると、その場で入力欄になり、フォーカスが入る', await page.locator('.paint-layer-name-input').isVisible() && (await page.evaluate(() => document.activeElement?.className)) === 'paint-layer-name-input');
  await page.keyboard.type('青い点');
  await page.keyboard.press('Escape');
  check('54a Esc：名前の入力だけをやめる（名前は変わらず、ペイント画面は閉じない）', (await layerNames(page))[0] === 'レイヤー 2' && await page.locator('.paint-canvas').isVisible() && (await page.locator('.paint-layer-name-input').count()) === 0);
  await rowByName(page, 'レイヤー 2').locator('.paint-layer-name').dblclick();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('青い点');
  await page.keyboard.press('Enter');
  check('54a Enter：名前が「青い点」になる。履歴は 1 手', (await layerNames(page))[0] === '青い点' && /レイヤーの名前を変更/.test(await undoLabel(page)), JSON.stringify(await layerNames(page)));
  // 複製・並べ替え・結合
  await lact(page, 'duplicate');
  rows = await layerRows(page);
  check('54a ［複製］：「青い点 のコピー」が上にできて、作業中になる', rows.length === 3 && rows[0].name === '青い点 のコピー' && rows[0].selected, JSON.stringify(rows));
  await lact(page, 'down');
  check('54a ［下へ］：作業中のレイヤー（コピー）が 1 つ下へ動き、作業中のままついていく', JSON.stringify((await layerRows(page)).map((r) => [r.name, r.selected])) === JSON.stringify([['青い点', false], ['青い点 のコピー', true], ['レイヤー 1', false]]));
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  check('54a 元に戻す 2 回：複製も並べ替えも戻り、2 枚になる', (await layerRows(page)).length === 2, `${JSON.stringify(await layerRows(page))} ${await undoLabel(page)}`);
  const hMerge = await flatHash(page);
  await lact(page, 'merge-down');
  rows = await layerRows(page);
  check('54a ［下と結合］：1 枚になり、見たままの絵は変わらない（不透明で重なりなし）', rows.length === 1 && rows[0].name === 'レイヤー 1' && (await flatHash(page)) === hMerge, JSON.stringify(rows));
  await page.keyboard.press('Control+z');
  check('54a 元に戻す：2 枚に戻る', (await layerRows(page)).length === 2);
  // 中身のあるレイヤーの削除は確かめる（戻る→そのまま）。空のレイヤーは確かめない
  await lact(page, 'delete');
  const ask = topModal(page);
  check('54a ［削除］：中身があるレイヤーは、確かめる（「戻る」でそのまま）', /削除しますか/.test((await ask.textContent()) ?? ''), (await ask.textContent())?.slice(0, 80));
  await ask.locator('footer button:has-text("戻る")').click();
  await page.waitForTimeout(250);
  check('54a 「戻る」を選んだら、レイヤーは減らない', (await layerRows(page)).length === 2);
  await lact(page, 'delete');
  await topModal(page).locator('footer button:has-text("削除")').click();
  await page.waitForTimeout(250);
  rows = await layerRows(page);
  check('54a 確かめて削除：1 枚になり、下のレイヤー（レイヤー 1）が作業中。元に戻すで戻る', rows.length === 1 && rows[0].selected && rows[0].name === 'レイヤー 1');
  await page.keyboard.press('Control+z');
  check('54a 元に戻す：削除したレイヤーが戻る（青も戻る）', (await layerRows(page)).length === 2 && (await seenL(page, 16, 5, 2))[2] > 200);
  await lact(page, 'add');
  await lact(page, 'delete');
  check('54a 空のレイヤーは、確かめずに消える', (await layerRows(page)).length === 2 && (await page.locator('.modal-backdrop').count()) === 2);
  await lact(page, 'merge-all');
  check('54a ［すべて結合］：1 枚になる。元に戻すで戻る', (await layerRows(page)).length === 1);
  await page.keyboard.press('Control+z');
  check('54a 元に戻す：2 枚に戻る', (await layerRows(page)).length === 2);
  await page.screenshot({ path: `${SHOTS}/91-layers-two.png` });
  await page.context().close();
}

console.log('== 54b. レイヤーの上限（8 枚）：9 枚目は断り、理由が見える形で出る（読み上げと二重にしない）。状態が変われば消える');
{
  const page = await newPage();
  await openNewPaint(page);
  await layersTab(page);
  for (let i = 0; i < 7; i++) await lact(page, 'add');
  check('54b 8 枚まで足せる', (await layerRows(page)).length === 8);
  check('54b 8 枚で、一覧は枠の中でスクロールする（パネルが押し広げられない）', await page.locator('.paint-layer-list').evaluate((e) => e.scrollHeight > e.clientHeight && e.clientHeight <= 130));
  const undo8 = await undoLabel(page);
  await lact(page, 'add');
  const note = page.locator('.paint-layer-note');
  const text = ((await note.textContent()) ?? '').trim();
  check('54b 9 枚目：足されず、断りの理由（8 枚までです）が画面に出る', (await layerRows(page)).length === 8 && await note.isVisible() && /8 枚までです/.test(text), text);
  check('54b 履歴は増えない', (await undoLabel(page)) === undo8);
  await page.waitForTimeout(120);
  const live = (await liveText(page)).trim();
  check('54b 読み上げ（ライブ領域）には同じ理由が 1 回だけ。画面の断りの欄は、読み上げの欄ではない（role も aria-live もない）', live === text && !(await note.getAttribute('role')) && !(await note.getAttribute('aria-live')) && (await note.evaluate((e) => e.closest('[aria-live]') === null)), live);
  await lact(page, 'duplicate');
  check('54b 複製も 8 枚で断る', (await layerRows(page)).length === 8 && /8 枚まで/.test((await note.textContent()) ?? ''));
  await page.screenshot({ path: `${SHOTS}/92-layers-eight.png` });
  await rowByName(page, 'レイヤー 3').click();
  check('54b 別のレイヤーを選ぶと、古い断りは消える', !(await note.isVisible()));
  await lact(page, 'add');
  check('54b 断りが出る → 元に戻す → 消える', await note.isVisible());
  await page.keyboard.press('Control+z');
  check('54b 元に戻したら、断りは消える', !(await note.isVisible()));
  await lact(page, 'add');
  await lact(page, 'delete');
  check('54b 削除して 7 枚になったら、断りは消える', (await layerRows(page)).length === 7 && !(await note.isVisible()));
  await page.context().close();
}

console.log('== 54c. レイヤーのパネル（キーボードだけ）：ショートカット・一覧の矢印・Space・F2・Delete・Alt+矢印・Esc。一覧のキーが絵の選択に届かない');
{
  const page = await newPage();
  await openNewPaint(page);
  await setPrimary(page, '#ff0000');
  await click(page, 16, 2, 2);
  await page.locator('.paint-stage').focus();
  await page.keyboard.press('Control+Shift+N');
  check('54c Ctrl+Shift+N：レイヤーが足される', (await layerRows(page)).length === 2);
  await page.keyboard.press('Control+j');
  check('54c Ctrl+J：複製（3 枚）', (await layerRows(page)).length === 3);
  await page.keyboard.press('Alt+[');
  check('54c Alt+[：作業中が 1 つ下へ', JSON.stringify((await layerRows(page)).map((r) => r.selected)) === '[false,true,false]');
  await page.keyboard.press('Alt+]');
  await page.keyboard.press('Control+[');
  check('54c Ctrl+[：作業中のレイヤーが 1 つ下へ動く', JSON.stringify((await layerRows(page)).map((r) => r.selected)) === '[false,true,false]');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+e');
  check('54c Ctrl+E：下と結合（2 枚）', (await layerRows(page)).length === 2);
  await page.keyboard.press('Control+z');
  await layersTab(page);
  const tabs = (await layerRows(page)).map((r) => r.tab);
  check('54c 一覧は roving tabindex：Tab で止まる行は、作業中の 1 行だけ', tabs.filter((v) => v === 0).length === 1 && (await layerRows(page))[tabs.indexOf(0)].selected, JSON.stringify(tabs));
  await page.locator('.paint-layer-row[aria-selected=true]').focus();
  await page.keyboard.press('ArrowDown');
  check('54c ↓：作業中のレイヤーが 1 つ下へ替わり、フォーカスもついていく', (await layerRows(page))[1].selected && (await page.evaluate(() => document.activeElement?.getAttribute('aria-selected'))) === 'true');
  await page.keyboard.press('End');
  check('54c End：いちばん下へ', (await layerRows(page))[2].selected);
  await page.keyboard.press('Home');
  check('54c Home：いちばん上へ', (await layerRows(page))[0].selected);
  await page.keyboard.press('ArrowUp');
  check('54c いちばん上で ↑：動かない（循環しない）', (await layerRows(page))[0].selected);
  await page.keyboard.press(' ');
  const r1 = await layerRows(page);
  check('54c Space：表示の切り替え（作業中の行が非表示になる）。作業中は替わらない', !r1[0].visible && r1[0].selected && r1.length === 3);
  await page.keyboard.press(' ');
  await page.keyboard.press('F2');
  check('54c F2：名前の入力が出る。Enter は絵の描画・［完了］にならない', await page.locator('.paint-layer-name-input').isVisible());
  await page.keyboard.type('x');
  await page.keyboard.press('Enter');
  check('54c Enter で名前が確定する（ペイント画面は開いたまま・名前が変わる）', (await page.locator('.paint-canvas').isVisible()) && (await layerNames(page)).some((n) => /x$/.test(n)), JSON.stringify(await layerNames(page)));
  await page.locator('.paint-layer-row[aria-selected=true]').focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  check('54c 名前の入力中の Esc：入力だけをやめる（ペイント画面は閉じず、確認も出ない）', (await page.locator('.paint-layer-name-input').count()) === 0 && await page.locator('.paint-canvas').isVisible() && (await page.locator('.modal-backdrop').count()) === 2);
  check('54c Esc のあと、フォーカスは一覧の行に戻る', (await page.evaluate(() => document.activeElement?.className ?? '')).includes('paint-layer-row'));
  await page.keyboard.press('Alt+ArrowDown');
  check('54c Alt+↓：作業中のレイヤーが 1 つ下へ動く（並べ替え）', JSON.stringify((await layerRows(page)).map((r) => r.selected)) === '[false,true,false]');
  // 一覧の Delete は、絵の選択の削除にならない：中身のあるレイヤー（レイヤー 1）で Delete → 確認が出る（絵の削除なら確認は出ない）
  await page.locator('.paint-stage').focus();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('End');
  await page.locator('.paint-layer-row[aria-selected=true]').focus();
  await page.keyboard.press('End');
  await page.keyboard.press('Delete');
  await page.waitForTimeout(200);
  const asked = /削除しますか/.test((await topModal(page).textContent()) ?? '');
  check('54c 一覧で Delete：レイヤーの削除（中身があるので確認が出る）。選択した絵の削除にはならない', asked);
  if (asked) await topModal(page).locator('footer button:has-text("戻る")').click();
  await page.waitForTimeout(200);
  check('54c 「戻る」で、レイヤーは減らず、絵の赤は残っている', isRed(await seenL(page, 16, 2, 2)) && (await layerRows(page)).length === 3);
  const sb = await page.locator('.paint-stage').boundingBox();
  await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2);
  await page.waitForTimeout(150);
  check('54c 選択範囲（すべて選択）は、一覧の操作で消えない（座標の行に「選択 16 × 16」が出る）', /選択 16 × 16/.test((await page.locator('.paint-coords').textContent()) ?? ''), (await page.locator('.paint-coords').textContent()) ?? '');
  // 名前の入力中に、キャンバスを押して外れても、フォーカスは押した先（キャンバス）にある（一覧の行へ奪い返さない）
  await page.locator('.paint-layer-row[aria-selected=true]').focus();
  await page.keyboard.press('F2');
  await page.locator('.paint-stage').click({ position: { x: 5, y: 5 }, force: true });
  await page.waitForTimeout(150);
  check('54c 名前の入力中にキャンバスを押すと、入力は閉じ、フォーカスはキャンバスにある（一覧の行に奪われない）', (await page.locator('.paint-layer-name-input').count()) === 0 && (await page.evaluate(() => document.activeElement?.className ?? '')).includes('paint-stage'), await page.evaluate(() => document.activeElement?.className ?? ''));
  await page.context().close();
}

console.log('== 54d. 操作 × 保存して開き直す：どの操作のあとに保存して開き直しても、見える絵が一致し（FNV）、レイヤーの構成が仕様どおり戻る／戻らない');
{
  const cases = [
    { key: 'draw4', label: '4 枚目を足して描く', expect: { count: 4 }, op: async (page) => { await lact(page, 'add'); await setPrimary(page, '#ffff00'); await click(page, 16, 11, 2); } },
    { key: 'dup', label: '複製', expect: { count: 4 }, op: async (page) => { await lact(page, 'duplicate'); } },
    { key: 'del', label: '削除（中身あり）', expect: { count: 2 }, op: async (page) => { await lact(page, 'delete'); await topModal(page).locator('footer button:has-text("削除")').click(); await page.waitForTimeout(200); } },
    { key: 'move', label: '並べ替え（下へ）', expect: { count: 3, order: ['レイヤー 1', 'レイヤー 3', 'レイヤー 2'] }, op: async (page) => { await lact(page, 'down'); } },
    { key: 'mergeDown', label: '下と結合', expect: { count: 2 }, op: async (page) => { await lact(page, 'merge-down'); } },
    { key: 'mergeAll', label: 'すべて結合（チャンクなし）', expect: { count: 0 }, op: async (page) => { await lact(page, 'merge-all'); } },
    { key: 'hide', label: '2 枚目を非表示', expect: { count: 3, hidden: 'レイヤー 2' }, op: async (page) => { await rowByName(page, 'レイヤー 2').locator('.paint-layer-eye').click(); } },
    { key: 'opacity', label: '3 枚目の不透明度 50', expect: { count: 3, opacity: ['レイヤー 3', 50] }, op: async (page) => { await page.locator('.paint-layer-opacity-range').fill('50'); } },
    { key: 'rename', label: '名前の変更', expect: { count: 3, names: ['レイヤー 1', 'レイヤー 2', '青'] }, op: async (page) => { await rowByName(page, 'レイヤー 3').locator('.paint-layer-name').dblclick(); await page.keyboard.press('Control+a'); await page.keyboard.type('青'); await page.keyboard.press('Enter'); } },
    { key: 'hiddenEdit', label: '非表示のレイヤーだけを描き直す（見える絵は同じ）', expect: { count: 3, hidden: 'レイヤー 2', alphaMore: ['レイヤー 2', 1] }, op: async (page) => { await rowByName(page, 'レイヤー 2').locator('.paint-layer-eye').click(); await rowByName(page, 'レイヤー 2').click(); await setPrimary(page, '#00ff00'); await click(page, 16, 12, 12); } },
    { key: 'resize', label: 'キャンバスを 32 に（全レイヤー）', expect: { count: 3, canvas: 32 }, op: async (page) => { await page.locator('#paint-tab-image').click(); await page.locator('.paint-image select[aria-label="キャンバスの大きさ"]').selectOption('32'); await page.locator('.paint-image button:has-text("大きさを変える")').click(); await page.waitForTimeout(250); } },
    { key: 'flip', label: '左右反転（全レイヤー）', expect: { count: 3 }, op: async (page) => { await page.locator('#paint-tab-image').click(); await page.locator('.paint-image button:has-text("左右反転")').click(); } },
    { key: 'trim', label: '余白をカット（全レイヤーを同じだけ）', expect: { count: 3 }, op: async (page) => { await page.locator('#paint-tab-image').click(); await page.locator('.paint-image button:has-text("余白をカット")').click(); } },
    { key: 'outline', label: '縁取りを別のレイヤーに', expect: { count: 4, has: '縁取り' }, op: async (page) => { await page.locator('#paint-tab-image').click(); const d = page.locator('.paint-fx'); await d.locator('summary').click(); await d.locator('[data-fx=outline-apply]').click(); await page.waitForTimeout(200); } },
  ];
  const results = [];
  for (const c of cases) {
    const page = await newPage();
    await openNewPaint(page);
    await buildThree(page);
    await layersTab(page);
    await c.op(page);
    await page.locator('.paint-stage').focus();
    const flatBefore = await flatHash(page);
    const rowsBefore = await layerRows(page);
    await finishPaint(page);
    await page.locator('.icon-options input[type=checkbox]').last().check();
    await apply(page);
    await page.waitForTimeout(500);
    const id = (await lib(page, 'return hook.ids();'))[0];
    const info = await layerInfo(page, id);
    const ex = c.expect;
    const problems = [];
    if (info.flat !== flatBefore) problems.push(`保存した絵が、画面の絵と違う（${info.flat} / ${flatBefore}）`);
    if (ex.count === 0) {
      if (info.chunk !== 'none') problems.push(`チャンクが残っている（${info.chunk}）`);
    } else {
      if (info.kind !== 'layers' || info.composite !== true) problems.push(`チャンクが読めない・合成が絵と合わない（${info.kind}）`);
      if (info.count !== ex.count) problems.push(`枚数が違う（${info.count}）`);
      if (ex.canvas && info.canvas !== ex.canvas) problems.push(`キャンバスが違う（${info.canvas}）`);
      if (ex.order && JSON.stringify(info.layers?.map((l) => l.name)) !== JSON.stringify(ex.order)) problems.push(`並びが違う（${JSON.stringify(info.layers?.map((l) => l.name))}）`);
      if (ex.names && JSON.stringify(info.layers?.map((l) => l.name)) !== JSON.stringify(ex.names)) problems.push(`名前が違う（${JSON.stringify(info.layers?.map((l) => l.name))}）`);
      if (ex.hidden && info.layers?.find((l) => l.name === ex.hidden)?.visible !== false) problems.push('非表示が保存されていない');
      if (ex.opacity && info.layers?.find((l) => l.name === ex.opacity[0])?.opacity !== ex.opacity[1]) problems.push('不透明度が保存されていない');
      if (ex.has && !info.layers?.some((l) => l.name === ex.has)) problems.push(`${ex.has} がない`);
      if (ex.alphaMore && !(info.layers?.find((l) => l.name === ex.alphaMore[0])?.alpha > ex.alphaMore[1])) problems.push('非表示のレイヤーの描き足しが、チャンクに入っていない');
    }
    if (info.outChunk !== 'none' || JSON.stringify(info.options.paint) !== JSON.stringify({ v: 1, canvas: ex.canvas ?? 16 })) problems.push('出力の画像にチャンクがある、または options が変わった');
    // 開き直す：ライブラリから → ［描いて編集…］。見える絵が同じで、レイヤーの構成が仕様どおり
    await openFromLibrary(page);
    await page.click('.icon-paint-edit');
    await page.waitForSelector('.paint-canvas');
    await page.waitForTimeout(500);
    await layersTab(page);
    const rowsAfter = await layerRows(page);
    const flatAfter = await flatHash(page);
    if (flatAfter !== flatBefore) problems.push(`開き直した絵が違う（${flatAfter} / ${flatBefore}）`);
    if (ex.count === 0) {
      if (rowsAfter.length !== 1) problems.push(`開き直しで 1 枚にならない（${rowsAfter.length}）`);
    } else if (JSON.stringify(rowsAfter.map((r) => [r.name, r.visible])) !== JSON.stringify(rowsBefore.map((r) => [r.name, r.visible]))) {
      problems.push(`開き直したレイヤーの構成が違う（${JSON.stringify(rowsAfter.map((r) => [r.name, r.visible]))} / ${JSON.stringify(rowsBefore.map((r) => [r.name, r.visible]))}）`);
    }
    results.push({ key: c.key, label: c.label, problems, count: info.count ?? 0, chunk: info.chunk });
    check(`54d ${c.label}：保存して開き直すと、見える絵が一致し、構成が仕様どおり（${info.count ? info.count + ' 枚のチャンク' : 'チャンクなし・1 枚'}）`, problems.length === 0, problems.join(' / '));
    await page.context().close();
  }
  console.log('      操作 × 保存して開き直す：' + results.map((r) => `${r.key}=${r.problems.length === 0 ? 'OK' : 'NG'}(${r.count})`).join(' '));
}

console.log('== 54e. 縁取り・影を別のレイヤーに作る：既定は入。1 枚のときも使える。プレビューは合成で見せる。切れば、これまでどおり中に書く');
{
  const page = await newPage();
  await openNewPaint(page);
  await setPrimary(page, '#ff0000');
  await page.keyboard.press('r');
  await page.locator('.paint-tool-settings select').last().selectOption('fill').catch(() => undefined);
  await drag(page, 16, [[5, 5], [9, 9]]);
  await page.locator('#paint-tab-image').click();
  const fx = page.locator('.paint-fx');
  await fx.locator('summary').click();
  const box = fx.locator('[data-fx=new-layer]');
  check('54e ［新しいレイヤーに作る（下に）］のチェックがあり、既定は入', await box.isChecked() && /下に/.test((await fx.locator('.paint-fx-newlayer').textContent()) ?? ''));
  const h0 = await flatHash(page);
  await fx.locator('[data-fx=outline-preview]').click();
  const hPrev = await flatHash(page);
  check('54e プレビューは合成の段階で出る（絵が変わる）。まだレイヤーは作らない（1 枚のまま）', hPrev !== h0 && (await layerRows(page)).length === 1);
  await fx.locator('[data-fx=outline-apply]').click();
  await page.waitForTimeout(250);
  await layersTab(page);
  const rows = await layerRows(page);
  check('54e ［適用］：作業中のレイヤーの下に「縁取り」ができ、作業中は元のレイヤーのまま。履歴は 1 手', rows.length === 2 && rows[1].name === '縁取り' && rows[0].name === 'レイヤー 1' && rows[0].selected && /縁取り/.test(await undoLabel(page)), JSON.stringify(rows));
  check('54e 適用後の絵は、プレビューと同じ', (await flatHash(page)) === hPrev);
  await page.keyboard.press('Control+z');
  check('54e 元に戻す：1 枚に戻り、絵も元に戻る', (await layerRows(page)).length === 1 && (await flatHash(page)) === h0);
  // 影も
  await page.locator('#paint-tab-image').click();
  await fx.locator('[data-fx=shadow-apply]').click();
  await page.waitForTimeout(250);
  check('54e 影：「影」レイヤーができる', (await layerNames(page)).includes('影'));
  await page.keyboard.press('Control+z');
  // チェックを切ると、これまでどおり作業中のレイヤーの中に書く（レイヤーは増えない）
  await page.locator('#paint-tab-image').click();
  await box.uncheck();
  await fx.locator('[data-fx=outline-apply]').click();
  await page.waitForTimeout(250);
  check('54e チェックを切ると、レイヤーは増えない（1 枚のまま）', (await layerRows(page)).length === 1 && (await flatHash(page)) === hPrev);
  await page.keyboard.press('Control+z');
  // 中身がないレイヤーでは断る（空のレイヤーを作らない）
  await box.check();
  await page.locator('#paint-tab-layers').click();
  await lact(page, 'add');
  await page.locator('#paint-tab-image').click();
  await fx.locator('[data-fx=outline-apply]').click();
  await page.waitForTimeout(200);
  check('54e 中身のないレイヤーでは断り、理由が［画像］タブの縁取り・影の欄に出る（空のレイヤーは作らない）', (await layerRows(page)).length === 2 && await fx.locator('.paint-fx-layer-refused').isVisible() && /中身がありません/.test((await fx.locator('.paint-fx-layer-refused').textContent()) ?? ''), (await fx.locator('.paint-fx-layer-refused').textContent()) ?? '');
  await page.screenshot({ path: `${SHOTS}/93-fx-new-layer.png` });
  await page.locator('#paint-tab-layers').click();
  await page.locator('#paint-tab-image').click();
  check('54e タブを行き来しても、断りは、状態が変わるまで（まだ中身がないあいだ）出ている', await fx.locator('.paint-fx-layer-refused').isVisible());
  await page.keyboard.press('Control+z');
  check('54e 元に戻すで、断りは消える', !(await fx.locator('.paint-fx-layer-refused').isVisible()));
  await page.context().close();
}

console.log('== 54f. スタンプ・文字の確定の置き先：既定は新しいレイヤー（「スタンプ」「文字」）。切れば作業中のレイヤーに焼き込む。置いている間の見た目と確定後は同じ');
{
  const page = await newPage();
  await openNewPaint(page, 32);
  await setPrimary(page, '#ff0000');
  await click(page, 32, 2, 2);
  await page.keyboard.press('s');
  await pickIconStamp(page);
  await page.waitForTimeout(250);
  const hPlacing = await flatHash(page);
  await layersTab(page);
  check('54f ［スタンプ・文字は新しいレイヤーに置く］は既定で入', await page.locator('[data-layer=place-new]').isChecked());
  await page.locator('.paint-stage').focus();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
  let rows = await layerRows(page);
  check('54f 確定：作業中のレイヤーの上に「スタンプ」ができて、作業中になる。置いていた間の見た目と同じ', rows.length === 2 && rows[0].name === 'スタンプ' && rows[0].selected && (await flatHash(page)) === hPlacing, JSON.stringify(rows));
  check('54f 確定は履歴の 1 手で、元に戻すで置く前（1 枚）に戻る', /スタンプの確定/.test(await undoLabel(page)));
  await page.keyboard.press('Control+z');
  check('54f 元に戻す：1 枚に戻り、置いていたものも残らない', (await layerRows(page)).length === 1 && (await page.locator('.paint-stage').getAttribute('data-placed')) === '');
  // 文字
  await page.keyboard.press('t');
  const p = await cell(page, 20, 10, 32);
  await page.mouse.click(p.x, p.y);
  await page.locator('.paint-text-input').fill('あ');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
  check('54f 文字：「文字」レイヤーができる', (await layerNames(page)).includes('文字'));
  // 切ると、作業中のレイヤーに焼き込む
  await page.keyboard.press('Control+z');
  await page.locator('[data-layer=place-new]').uncheck();
  await page.keyboard.press('s');
  await page.mouse.click((await cell(page, 20, 20, 32)).x, (await cell(page, 20, 20, 32)).y);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
  check('54f チェックを切ると、レイヤーは増えない（作業中のレイヤーに焼き込む）', (await layerRows(page)).length === 1);
  await page.screenshot({ path: `${SHOTS}/94-stamp-new-layer.png` });
  await page.context().close();
}

console.log('== 54g. 切り替え・削除・結合のとき：浮いた選択・置いているもの・プレビュー・キーボードのカーソルは、先に確定／捨てる');
{
  const page = await newPage();
  await openNewPaint(page);
  await setPrimary(page, '#ff0000');
  await click(page, 16, 2, 2);
  await page.keyboard.press('Control+Shift+N');
  await layersTab(page);
  // 下のレイヤーへ移って、赤の点を選択して動かす（浮いた選択）
  await rowByName(page, 'レイヤー 1').click();
  await page.keyboard.press('m');
  await drag(page, 16, [[1, 1], [3, 3]]);
  await drag(page, 16, [[2, 2], [6, 6]]);
  const hFloat = await flatHash(page);
  // 上のレイヤーへ切り替える：浮いた選択は、元（下）のレイヤーに確定する
  await rowByName(page, 'レイヤー 2').click();
  await page.waitForTimeout(250);
  check('54g 切り替え：見た目は変わらない（浮いた選択が下のレイヤーに確定した）。選択範囲は残る', (await flatHash(page)) === hFloat);
  check('54g 切り替えのとき、キーボードのカーソルは消える', (await page.locator('.paint-stage').getAttribute('data-cursor')) === '');
  await rowByName(page, 'レイヤー 1').locator('.paint-layer-eye').click();
  await away(page);
  check('54g 動かした赤は、下のレイヤー（レイヤー 1）の中身：そのレイヤーを隠すと消える', !isRed(await seenL(page, 16, 6, 6)));
  await page.keyboard.press('Control+z');
  // キーボードのカーソルは、レイヤー操作で消える
  await page.locator('.paint-stage').focus();
  await page.keyboard.press('Control+ArrowRight');
  check('54g 前提：キーボードのカーソルが出る', (await page.locator('.paint-stage').getAttribute('data-cursor')) !== '');
  await page.keyboard.press('Control+Shift+N');
  check('54g レイヤーを足すと、キーボードのカーソルは消える', (await page.locator('.paint-stage').getAttribute('data-cursor')) === '');
  // 色の変更のプレビューは、レイヤーの操作で捨てる
  await page.locator('#paint-tab-adjust').click();
  await page.locator('.paint-adjust input[type=range]').first().fill('120');
  await page.waitForTimeout(150);
  await page.locator('#paint-tab-layers').click();
  await lact(page, 'add');
  await page.locator('#paint-tab-adjust').click();
  check('54g プレビューが出たままでも、レイヤーの操作が済むとプレビューは捨てられ、スライダーは 0 に戻る', (await page.locator('.paint-adjust input[type=range]').first().inputValue()) === '0');
  await page.context().close();
}

console.log('== 54h. 1366×700 のレイアウト（日本語・English・暗い色）：レイヤーのパネルを足しても、上の帯・下の帯・キャンバスの高さ・既存の操作が押し出されない');
{
  for (const v of [{ name: 'ja', o: {} }, { name: 'en', o: { en: true } }, { name: 'en-dark', o: { en: true, dark: true } }]) {
    const page = await newPage(v.o);
    await openNewPaint(page);
    const m = () => page.evaluate(() => ({
      top: document.querySelector('.paint-top').getBoundingClientRect().height,
      main: document.querySelector('.paint-main').getBoundingClientRect().height,
      foot: document.querySelector('.paint-status').getBoundingClientRect().height,
      stage: document.querySelector('.paint-stage').getBoundingClientRect().height,
      info: document.querySelector('.paint-info').getBoundingClientRect().top,
      tools: [...document.querySelectorAll('.paint-tool')].every((b) => { const r = b.getBoundingClientRect(); return r.bottom <= innerHeight && r.right <= innerWidth; }),
    }));
    const one = await m();
    await layersTab(page);
    for (let i = 0; i < 3; i++) await lact(page, 'add');
    await rowByName(page, v.o.en ? 'Layer 2' : 'レイヤー 2').locator('.paint-layer-name').dblclick();
    await page.keyboard.type(v.o.en ? 'A very long layer name for the layout check' : 'とても長いレイヤーの名前をつけた場合の確認');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(250);
    const four = await m();
    check(`54h(${v.name}) レイヤーが 4 枚・長い名前でも、上の帯・下の帯・メインの高さが変わらない`, one.top === four.top && one.foot === four.foot && one.main === four.main && one.stage === four.stage && one.info === four.info, JSON.stringify({ one, four }));
    const lay = await page.evaluate(() => {
      const body = document.querySelector('.paint-tabbody').getBoundingClientRect();
      const inside = (el) => { const r = el.getBoundingClientRect(); return r.top >= body.top - 1 && r.bottom <= body.bottom + 1 && r.right <= body.right + 1; };
      const tabs = [...document.querySelectorAll('.paint-tab')].map((b) => b.scrollWidth <= b.clientWidth);
      return { buttons: [...document.querySelectorAll('.paint-layer-btn')].every(inside), place: inside(document.querySelector('.paint-layer-place')), opacity: inside(document.querySelector('.paint-layer-opacity')), list: inside(document.querySelector('.paint-layer-list')), tabsFit: tabs.every(Boolean), hOverflow: document.querySelector('.paint-tabbody').scrollWidth > document.querySelector('.paint-tabbody').clientWidth + 1 };
    });
    check(`54h(${v.name}) レイヤーのタブ：4 つのタブの文字が切れず、一覧・不透明度・ボタン・置き先が、スクロールなしで表示領域の中に収まり、横にあふれない`, lay.buttons && lay.place && lay.opacity && lay.list && lay.tabsFit && !lay.hOverflow, JSON.stringify(lay));
    const others = await page.evaluate(() => {
      // 既存の区画（色・選択範囲の色・画像）の操作は、表示領域の外へ押し出されていない：プレビューの区画が見える
      const pv = document.querySelector('.paint-preview-section').getBoundingClientRect();
      const done = document.querySelector('footer button.primary').getBoundingClientRect();
      return { preview: pv.bottom <= innerHeight, done: done.bottom <= innerHeight };
    });
    check(`54h(${v.name}) プレビュー・［完了］は、表示領域の中`, others.preview && others.done, JSON.stringify(others));
    // 縁取り・影の区画を開いても、［選択］などが押し出されない（チェックが 1 行増えた分）
    await page.locator('#paint-tab-image').click();
    await page.locator('.paint-fx summary').click();
    const fxm = await page.evaluate(() => { const b = document.querySelector('.paint-tabbody'); return { w: b.scrollWidth <= b.clientWidth + 1, selectBtn: document.querySelector('.paint-image .paint-actions button').getBoundingClientRect().bottom <= b.getBoundingClientRect().bottom }; });
    check(`54h(${v.name}) ［画像］タブ：縁取り・影の区画を開いても、横にあふれず、［すべて選択］などが見える`, fxm.w && fxm.selectBtn, JSON.stringify(fxm));
    await layersTab(page);
    await page.screenshot({ path: `${SHOTS}/95-layers-${v.name}.png` });
    await page.context().close();
  }
}

console.log('== 54i. English：レイヤーのタブ・ボタン・断り・ショートカットの一覧・縁取り／影のチェック');
{
  const page = await newPage({ en: true });
  await openNewPaint(page);
  await layersTab(page);
  check('54i タブは Layers。ボタンは Add / Duplicate / Delete / Up / Down / Merge down / Merge all', (await page.locator('#paint-tab-layers').textContent()) === 'Layers' && JSON.stringify(await page.locator('.paint-layer-btn').allTextContents()) === JSON.stringify(['Add', 'Duplicate', 'Delete', 'Up', 'Down', 'Merge down', 'Merge all']), JSON.stringify(await page.locator('.paint-layer-btn').allTextContents()));
  check('54i 一覧の名前は Layer 1。不透明度は Opacity', (await layerNames(page))[0] === 'Layer 1' && /Opacity/.test((await page.locator('.paint-layer-opacity').textContent()) ?? ''));
  for (let i = 0; i < 7; i++) await lact(page, 'add');
  await lact(page, 'add');
  check('54i 8 枚で足すと、英語で断る', /at most 8 layers/.test((await page.locator('.paint-layer-note').textContent()) ?? ''), (await page.locator('.paint-layer-note').textContent()) ?? '');
  await page.keyboard.press('Control+Shift+N');
  await page.waitForTimeout(150);
  check('54i ショートカットでも、同じ英語の断り', /at most 8 layers/.test(await liveText(page)), await liveText(page));
  await page.locator('[aria-label="Keyboard shortcuts"], button[title="Keyboard shortcuts"], .paint-status .icon-button').first().click().catch(() => undefined);
  await page.waitForTimeout(250);
  const help = (await topModal(page).textContent()) ?? '';
  check('54i ショートカットの一覧に、レイヤーのキー（Ctrl+Shift+N / Ctrl+J / Ctrl+E・Ctrl+[ ]・Alt+[ ]・Ctrl+Shift+C）が英語で載る', /Ctrl\+Shift\+N/.test(help) && /Ctrl\+J/.test(help) && /Alt\+\[/.test(help) && /Ctrl\+Shift\+C/.test(help) && /layer/i.test(help) && /rename/i.test(help), help.slice(0, 200));
  check('54i 一覧の Esc の説明に、レイヤーの名前を直しているときのことが載る', /renaming a layer/.test(help));
  // ［閉じる］は主ボタンではない（見るだけのダイアログ）
  await topModal(page).locator('footer button:has-text("Close")').click();
  await page.locator('#paint-tab-image').click();
  await page.locator('.paint-fx summary').click();
  check('54i 縁取り・影のチェックは Create on a new layer (below)', /Create on a new layer \(below\)/.test((await page.locator('.paint-fx-newlayer').textContent()) ?? ''));
  await page.screenshot({ path: `${SHOTS}/96-layers-en.png` });
  await page.context().close();
}

console.log('== 54j. 置いているスタンプがあるまま、一覧・目・下の帯の切り替え・Delete を使っても、利用者が選んだレイヤーに効く（確定で入る「スタンプ」で番号がずれない）／非表示のレイヤーに描くと、見えないと知らせる');
{
  const page = await newPage();
  await openNewPaint(page, 32);
  await layersTab(page);
  await lact(page, 'add');
  await lact(page, 'add');
  let first = true;
  const stampOn1 = async () => {
    await rowByName(page, 'レイヤー 1').click();
    await page.locator('.paint-stage').focus();
    await page.keyboard.press('s');
    if (first) {
      first = false;
      await pickIconStamp(page);
    } else {
      // 2 回目からは、直前のスタンプを、キャンバスを押して置く
      const c = await cell(page, 20, 20, 32);
      await page.mouse.click(c.x, c.y);
      await page.waitForTimeout(200);
    }
    await layersTab(page);
  };
  await stampOn1();
  await rowByName(page, 'レイヤー 3').click();
  await page.waitForTimeout(200);
  let rows = await layerRows(page);
  check('54j 置いているスタンプがあるまま「レイヤー 3」を押すと、作業中になるのはレイヤー 3（「スタンプ」ができる）', rows.find((r) => r.selected)?.name === 'レイヤー 3' && rows.some((r) => r.name === 'スタンプ'), JSON.stringify(rows));
  const focused = await page.evaluate(() => { const a = document.activeElement; return { sel: a?.getAttribute('aria-selected'), name: a?.querySelector?.('.paint-layer-name')?.textContent ?? '' }; });
  check('54j マウスで「レイヤー 3」を押した直後のキーボードのフォーカスは、レイヤー 3 の行にある（確定で番号がずれても、別の行に移らない）', focused.sel === 'true' && focused.name === 'レイヤー 3', JSON.stringify(focused));
  await page.keyboard.press(' ');
  await page.waitForTimeout(200);
  rows = await layerRows(page);
  check('54j そのまま Space を押すと、非表示になるのはレイヤー 3 だけ', JSON.stringify(rows.filter((r) => !r.visible).map((r) => r.name)) === '["レイヤー 3"]', JSON.stringify(rows));
  await page.keyboard.press(' ');
  await stampOn1();
  await rowByName(page, 'レイヤー 3').locator('.paint-layer-eye').click();
  await page.waitForTimeout(200);
  rows = await layerRows(page);
  check('54j 置いているスタンプがあるまま「レイヤー 3」の目を押すと、非表示になるのはレイヤー 3 だけ', JSON.stringify(rows.filter((r) => !r.visible).map((r) => r.name)) === '["レイヤー 3"]', JSON.stringify(rows));
  await rowByName(page, 'レイヤー 3').locator('.paint-layer-eye').click();
  await stampOn1();
  await page.locator('.paint-layer-select').selectOption({ label: 'レイヤー 3' });
  await page.waitForTimeout(200);
  rows = await layerRows(page);
  check('54j 下の帯の切り替えでも、選んだレイヤー（レイヤー 3）が作業中になる', rows.find((r) => r.selected)?.name === 'レイヤー 3', JSON.stringify(rows));
  await stampOn1();
  await page.locator('.paint-layer-row', { has: page.locator('.paint-layer-name', { hasText: 'レイヤー 3' }) }).focus();
  await page.keyboard.press('Delete');
  await page.waitForTimeout(250);
  rows = await layerRows(page);
  check('54j 置いているスタンプがあるまま一覧で Delete：消えるのはレイヤー 3（空なので確認なし）', !rows.some((r) => r.name === 'レイヤー 3') && rows.some((r) => r.name === 'レイヤー 2') && (await page.locator('.modal-backdrop').count()) === 2, JSON.stringify(rows));
  // 非表示のレイヤーに描く
  await rowByName(page, 'レイヤー 2').locator('.paint-layer-eye').click();
  await rowByName(page, 'レイヤー 2').click();
  await page.locator('.paint-stage').focus();
  await page.keyboard.press('p');
  await click(page, 32, 5, 5);
  await page.waitForTimeout(150);
  check('54j 非表示のレイヤーに描き始めると、見えないと知らせる。一覧の見出しと下の帯の切り替えにも「非表示」が出る', /描いても見えません/.test(await liveText(page)) && /非表示/.test((await page.locator('.paint-layer-scope').textContent()) ?? '') && /非表示/.test((await page.locator('.paint-layer-select option:checked').textContent()) ?? ''), await liveText(page));
  await page.context().close();
}

await browser.close();
console.log(failures === 0 ? '\n全部 OK' : `\n失敗 ${failures} 件`);
process.exit(failures === 0 ? 0 : 1);
