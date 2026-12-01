'use strict';
{
const $ = s => document.querySelector(s);
const MAX_EDGE = 2160, THUMB_EDGE = 480, FPS = 30;

/* ---------- storage (IndexedDB: meta = small rows with thumbnails, full = full-size JPEG bytes) ---------- */
let db;
let photos = []; // {id, takenAt, w, h, thumb(ArrayBuffer), url}
const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const done = t => new Promise((res, rej) => { t.oncomplete = res; t.onerror = () => rej(t.error); t.onabort = () => rej(t.error || new Error('交易中止')); });

function openDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('bodylog', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('full')) d.createObjectStore('full', { keyPath: 'id' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const withUrl = m => Object.assign(m, { url: URL.createObjectURL(new Blob([m.thumb], { type: 'image/jpeg' })) });

async function loadAll() {
  const t = db.transaction('meta');
  const all = await req(t.objectStore('meta').getAll());
  photos.forEach(p => URL.revokeObjectURL(p.url));
  photos = all.map(withUrl);
  sortPhotos();
}
const sortPhotos = () => photos.sort((a, b) => a.takenAt - b.takenAt);

// tilt = phone's forward tilt in degrees when shot with the in-app camera, so the next shot can match it
const metaRow = p => { const m = { id: p.id, takenAt: p.takenAt, w: p.w, h: p.h, thumb: p.thumb }; if (Number.isFinite(p.tilt)) m.tilt = p.tilt; return m; };
async function savePhoto({ id = newId(), takenAt, w, h, thumb, full, tilt }) {
  const t = db.transaction(['meta', 'full'], 'readwrite');
  const meta = metaRow({ id, takenAt, w, h, thumb, tilt });
  t.objectStore('meta').put(meta);
  t.objectStore('full').put({ id, data: full });
  await done(t);
  photos.push(withUrl(meta));
  sortPhotos();
}
async function getFull(id) {
  const r = await req(db.transaction('full').objectStore('full').get(id));
  if (!r) throw new Error('找不到原始照片');
  return new Blob([r.data], { type: 'image/jpeg' });
}
async function deletePhoto(id) {
  const t = db.transaction(['meta', 'full'], 'readwrite');
  t.objectStore('meta').delete(id); t.objectStore('full').delete(id);
  await done(t);
  const i = photos.findIndex(p => p.id === id);
  if (i >= 0) { URL.revokeObjectURL(photos[i].url); photos.splice(i, 1); }
}
async function updateDate(id, takenAt) {
  const p = photos.find(x => x.id === id); if (!p) return;
  p.takenAt = takenAt;
  const t = db.transaction('meta', 'readwrite');
  t.objectStore('meta').put(metaRow(p));
  await done(t);
  sortPhotos();
}

/* ---------- image processing ---------- */
function loadImg(blob) {
  return new Promise((res, rej) => {
    const u = URL.createObjectURL(blob), i = new Image();
    i.onload = () => res({ img: i, free: () => URL.revokeObjectURL(u) });
    i.onerror = () => { URL.revokeObjectURL(u); rej(new Error('無法讀取這張圖片')); };
    i.src = u;
  });
}
const toJpeg = (c, q) => new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('壓縮失敗')), 'image/jpeg', q));
function scaled(src, sw, sh, edge) {
  const s = Math.min(1, edge / Math.max(sw, sh));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(sw * s)); c.height = Math.max(1, Math.round(sh * s));
  const g = c.getContext('2d'); g.imageSmoothingQuality = 'high';
  g.drawImage(src, 0, 0, c.width, c.height);
  return c;
}
async function processImage(blob) {
  const { img, free } = await loadImg(blob); // <img> applies EXIF orientation
  try {
    const c = scaled(img, img.naturalWidth, img.naturalHeight, MAX_EDGE);
    const t = scaled(c, c.width, c.height, THUMB_EDGE);
    const full = await (await toJpeg(c, 0.9)).arrayBuffer();
    const thumb = await (await toJpeg(t, 0.8)).arrayBuffer();
    const out = { full, thumb, w: c.width, h: c.height };
    c.width = c.height = t.width = t.height = 0; // release canvas memory on iOS
    return out;
  } finally { free(); }
}
// EXIF DateTimeOriginal (0x9003) or DateTimeDigitized (0x9004) from a JPEG, local time
function readExifDate(buf) {
  try {
    const v = new DataView(buf);
    if (v.getUint16(0) !== 0xFFD8) return null;
    let o = 2;
    while (o + 4 < v.byteLength) {
      const m = v.getUint16(o);
      if ((m & 0xFF00) !== 0xFF00 || m === 0xFFDA) return null;
      const len = v.getUint16(o + 2);
      if (m === 0xFFE1 && v.getUint32(o + 4) === 0x45786966) {
        const t = o + 10, le = v.getUint16(t) === 0x4949;
        const u16 = p => v.getUint16(p, le), u32 = p => v.getUint32(p, le);
        const find = (off, tag) => { const n = u16(t + off); for (let i = 0; i < n; i++) { const e = t + off + 2 + i * 12; if (u16(e) === tag) return e; } return -1; };
        const ex = find(u32(t + 4), 0x8769); if (ex < 0) return null;
        const exif = u32(ex + 8);
        for (const tag of [0x9003, 0x9004]) {
          const e = find(exif, tag); if (e < 0) continue;
          const off = t + u32(e + 8); let s = '';
          for (let i = 0; i < 19; i++) s += String.fromCharCode(v.getUint8(off + i));
          const d = s.match(/^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/);
          if (d) { const ms = new Date(+d[1], d[2] - 1, +d[3], +d[4], +d[5], +d[6]).getTime(); if (ms > 0) return ms; }
        }
        return null;
      }
      o += 2 + len;
    }
  } catch (e) { /* not a readable JPEG */ }
  return null;
}

async function addFiles(files, fromCamera) {
  const list = [...files]; if (!list.length) return;
  let ok = 0, fail = 0;
  for (const [i, f] of list.entries()) {
    toast(list.length > 1 ? `處理中 ${i + 1} / ${list.length}` : '儲存中…', 0);
    try {
      const exif = fromCamera ? null : readExifDate(await f.slice(0, 256 * 1024).arrayBuffer());
      const takenAt = fromCamera ? Date.now() : (exif || f.lastModified || Date.now());
      const p = await processImage(f);
      await savePhoto({ ...p, takenAt });
      ok++;
    } catch (e) { console.error(e); fail++; }
  }
  render();
  toast(fail ? `已存 ${ok} 張，${fail} 張失敗` : (fromCamera ? '已存進 App' : `已匯入 ${ok} 張`));
}

/* ---------- UI: gallery ---------- */
const pad = n => String(n).padStart(2, '0');
const fmtDay = ms => { const d = new Date(ms); return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`; };
const fmtShort = ms => { const d = new Date(ms); return `${pad(d.getMonth() + 1)}/${pad(d.getDate())}`; };
const isoDay = ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const isoLocal = ms => { const d = new Date(ms); return `${isoDay(ms)}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };

function render() {
  const g = $('#gallery');
  $('#summary').textContent = photos.length
    ? `${photos.length} 張 · ${fmtDay(photos[0].takenAt)} 至 ${fmtDay(photos[photos.length - 1].takenAt)}`
    : '尚無照片';
  $('#btnVideo').disabled = !photos.length;
  if (!photos.length) {
    g.className = '';
    g.innerHTML = '<div class="empty"><div><strong>拍下第一張</strong>按「拍照」會出現虛線人形框，每次照著框站好再拍，之後串成影片才會對齊。照片只存在這個 App 裡，不會出現在「照片」圖庫。</div></div>';
    return;
  }
  g.className = 'grid';
  g.innerHTML = '';
  const frag = document.createDocumentFragment();
  [...photos].reverse().forEach(p => {
    const b = document.createElement('button');
    b.className = 'cell'; b.dataset.id = p.id; b.setAttribute('aria-label', fmtDay(p.takenAt));
    const im = document.createElement('img'); im.src = p.url; im.alt = ''; im.loading = 'lazy';
    const s = document.createElement('span'); s.className = 'num'; s.textContent = fmtShort(p.takenAt);
    b.append(im, s); frag.append(b);
  });
  g.append(frag);
}

/* ---------- UI: viewer ---------- */
let vIndex = -1, vUrl = null;
async function openViewer(id) {
  vIndex = photos.findIndex(p => p.id === id); if (vIndex < 0) return;
  $('#viewer').classList.add('open');
  await showViewer();
}
async function showViewer() {
  const p = photos[vIndex]; if (!p) return closeViewer();
  $('#vImg').src = p.url; // thumbnail first, full size after
  $('#vDate').value = isoLocal(p.takenAt);
  $('#vPos').textContent = `${photos.length - vIndex} / ${photos.length}`;
  $('#vPrev').disabled = vIndex >= photos.length - 1;
  $('#vNext').disabled = vIndex <= 0;
  try {
    const blob = await getFull(p.id);
    if (photos[vIndex] !== p) return;
    if (vUrl) URL.revokeObjectURL(vUrl);
    vUrl = URL.createObjectURL(blob); $('#vImg').src = vUrl;
  } catch (e) { console.error(e); }
}
function closeViewer() {
  $('#viewer').classList.remove('open');
  if (vUrl) { URL.revokeObjectURL(vUrl); vUrl = null; }
  $('#vImg').removeAttribute('src');
  vIndex = -1;
}
const step = d => { const n = vIndex + d; if (n >= 0 && n < photos.length) { vIndex = n; showViewer(); } };

/* ---------- UI helpers ---------- */
let toastTimer;
function toast(msg, ms = 2200) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); if (ms) toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}
function confirmBox(text, yes = '確定') {
  return new Promise(res => {
    $('#confirmText').textContent = text; $('#confirmYes').textContent = yes;
    const m = $('#confirm'); m.classList.add('open');
    const end = v => { m.classList.remove('open'); $('#confirmYes').onclick = $('#confirmNo').onclick = null; res(v); };
    $('#confirmYes').onclick = () => end(true); $('#confirmNo').onclick = () => end(false);
  });
}
const segValue = id => $(`${id} [aria-pressed=true]`).dataset.v;
function bindSeg(id) {
  $(id).addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    $(id).querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b));
  });
}
async function deliver(file, title) {
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title }); return; }
    catch (e) { if (e.name === 'AbortError') return; console.warn(e); }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = file.name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

/* ---------- video ---------- */
const RATIOS = { '3:4': [1080, 1440], '9:16': [1080, 1920], '1:1': [1080, 1080] };
let videoFile = null, videoUrl = null;

function selected() {
  const f = $('#from').value, t = $('#to').value;
  return photos.filter(p => { const d = isoDay(p.takenAt); return (!f || d >= f) && (!t || d <= t); });
}
function updateVideoInfo() {
  const n = selected().length, s = +$('#secs').value;
  $('#secsOut').textContent = `${s.toFixed(1)} 秒`;
  $('#videoInfo').textContent = n ? `${n} 張，影片長度約 ${(n * s).toFixed(1)} 秒` : '這個範圍內沒有照片';
  $('#makeVideo').disabled = !n;
}
function drawFrame(g, W, H, img, fit, stamp, ms) {
  g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
  const s = fit === 'cover' ? Math.max(W / iw, H / ih) : Math.min(W / iw, H / ih);
  const w = iw * s, h = ih * s;
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
  if (stamp) {
    const fs = Math.round(W * 0.045);
    g.font = `600 ${fs}px -apple-system, "PingFang TC", "Helvetica Neue", sans-serif`;
    g.textBaseline = 'alphabetic';
    const text = fmtDay(ms), x = Math.round(W * 0.05), y = Math.round(H - W * 0.05);
    g.lineWidth = Math.max(2, fs * 0.12); g.strokeStyle = 'rgba(0,0,0,.65)'; g.lineJoin = 'round';
    g.strokeText(text, x, y); g.fillStyle = '#fff'; g.fillText(text, x, y);
  }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function pickAvc(W, H) {
  if (!('VideoEncoder' in window) || !window.Mp4Muxer) return null;
  for (const codec of ['avc1.640028', 'avc1.4d0028', 'avc1.640032', 'avc1.42003e']) {
    const cfg = { codec, width: W, height: H, bitrate: Math.round(W * H * 3), framerate: FPS, avc: { format: 'avc' } };
    try { const r = await VideoEncoder.isConfigSupported(cfg); if (r.supported) return r.config; } catch (e) { /* try next */ }
  }
  return null;
}

async function renderWebCodecs(list, opt, cfg, progress) {
  const { W, H } = opt;
  const muxer = new Mp4Muxer.Muxer({ target: new Mp4Muxer.ArrayBufferTarget(), video: { codec: 'avc', width: W, height: H, frameRate: FPS }, fastStart: 'in-memory' });
  let err = null;
  const enc = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: e => { err = e; } });
  enc.configure(cfg);
  const c = $('#stage'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  const per = Math.max(1, Math.round(opt.secs * FPS));
  let frame = 0;
  for (const [i, p] of list.entries()) {
    const { img, free } = await loadImg(await getFull(p.id));
    drawFrame(g, W, H, img, opt.fit, opt.stamp, p.takenAt); free();
    for (let k = 0; k < per; k++) {
      if (err) throw err;
      const vf = new VideoFrame(c, { timestamp: Math.round(frame * 1e6 / FPS), duration: Math.round(1e6 / FPS) });
      enc.encode(vf, { keyFrame: k === 0 });
      vf.close(); frame++;
      while (enc.encodeQueueSize > 6) { await sleep(4); if (err) throw err; }
    }
    progress((i + 1) / list.length, `第 ${i + 1} / ${list.length} 張`);
  }
  await enc.flush(); enc.close();
  if (err) throw err;
  muxer.finalize();
  return new File([muxer.target.buffer], `身形紀錄_${isoDay(Date.now())}.mp4`, { type: 'video/mp4' });
}

async function renderRecorder(list, opt, progress) {
  if (!window.MediaRecorder) throw new Error('這個瀏覽器不支援影片產生');
  const { W, H } = opt;
  const c = $('#stage'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  const type = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'].find(t => MediaRecorder.isTypeSupported(t)) || '';
  const stream = c.captureStream(FPS);
  const rec = new MediaRecorder(stream, type ? { mimeType: type, videoBitsPerSecond: W * H * 3 } : {});
  const chunks = []; rec.ondataavailable = e => e.data.size && chunks.push(e.data);
  const stopped = new Promise(r => rec.onstop = r);
  const imgs = [];
  for (const p of list) imgs.push(await loadImg(await getFull(p.id)));
  drawFrame(g, W, H, imgs[0].img, opt.fit, opt.stamp, list[0].takenAt);
  rec.start();
  const t0 = performance.now();
  for (let i = 0; i < list.length; i++) {
    const end = t0 + (i + 1) * opt.secs * 1000;
    while (performance.now() < end) {
      drawFrame(g, W, H, imgs[i].img, opt.fit, opt.stamp, list[i].takenAt);
      await sleep(1000 / FPS);
    }
    progress((i + 1) / list.length, `錄製中 第 ${i + 1} / ${list.length} 張`);
  }
  rec.stop(); await stopped;
  imgs.forEach(x => x.free()); stream.getTracks().forEach(t => t.stop());
  const mime = (rec.mimeType || type || 'video/webm').split(';')[0];
  return new File(chunks, `身形紀錄_${isoDay(Date.now())}.${mime.includes('mp4') ? 'mp4' : 'webm'}`, { type: mime });
}

async function makeVideo() {
  const list = selected(); if (!list.length) return;
  const [W, H] = RATIOS[segValue('#ratioSeg')];
  const opt = { W, H, secs: +$('#secs').value, fit: segValue('#fitSeg'), stamp: $('#stamp').getAttribute('aria-checked') === 'true' };
  $('#videoForm').classList.add('hidden'); $('#videoResult').classList.add('hidden'); $('#videoProgress').classList.remove('hidden');
  const progress = (f, text) => { $('#pbar').style.width = `${Math.round(f * 100)}%`; $('#ptext').textContent = text; };
  progress(0, '準備中…');
  try {
    const cfg = await pickAvc(W, H);
    videoFile = cfg ? await renderWebCodecs(list, opt, cfg, progress) : await renderRecorder(list, opt, progress);
    if (videoUrl) URL.revokeObjectURL(videoUrl);
    videoUrl = URL.createObjectURL(videoFile);
    $('#vOut').src = videoUrl;
    $('#videoProgress').classList.add('hidden'); $('#videoResult').classList.remove('hidden');
  } catch (e) {
    console.error(e);
    $('#videoProgress').classList.add('hidden'); $('#videoForm').classList.remove('hidden');
    toast(`影片產生失敗：${e.message || e}`, 5000);
  }
}
function openVideo() {
  if (!photos.length) return;
  $('#from').value = isoDay(photos[0].takenAt);
  $('#to').value = isoDay(photos[photos.length - 1].takenAt);
  $('#videoForm').classList.remove('hidden'); $('#videoProgress').classList.add('hidden'); $('#videoResult').classList.add('hidden');
  updateVideoInfo();
  $('#videoSheet').classList.add('open');
}
function closeVideo() {
  $('#videoSheet').classList.remove('open');
  $('#vOut').pause();
}

/* ---------- backup / restore ---------- */
async function backup() {
  if (!photos.length) return toast('還沒有照片可以備份');
  toast('打包中…', 0);
  try {
    const files = {}, manifest = { app: 'bodylog', version: 1, exportedAt: Date.now(), photos: [] };
    for (const p of photos) {
      const name = `photos/${isoDay(p.takenAt)}_${pad(new Date(p.takenAt).getHours())}${pad(new Date(p.takenAt).getMinutes())}_${p.id.slice(0, 8)}.jpg`;
      files[name] = [new Uint8Array(await (await getFull(p.id)).arrayBuffer()), { level: 0 }];
      manifest.photos.push({ id: p.id, takenAt: p.takenAt, file: name, ...(Number.isFinite(p.tilt) ? { tilt: p.tilt } : {}) });
    }
    files['manifest.json'] = fflate.strToU8(JSON.stringify(manifest, null, 1));
    const zip = fflate.zipSync(files);
    $('#toast').classList.remove('show');
    const file = new File([zip], `身形紀錄備份_${isoDay(Date.now())}.zip`, { type: 'application/zip' });
    $('#backup').onclick = () => deliver(file, '身形紀錄備份').finally(() => { $('#backup').onclick = backup; $('#backup').textContent = '匯出備份（.zip）'; });
    $('#backup').textContent = '備份已打包，點這裡存到「檔案」';
  } catch (e) { console.error(e); toast(`備份失敗：${e.message || e}`, 5000); }
}
async function restore(file) {
  if (!file) return;
  toast('讀取備份中…', 0);
  try {
    const entries = fflate.unzipSync(new Uint8Array(await file.arrayBuffer()));
    const man = entries['manifest.json'] && JSON.parse(fflate.strFromU8(entries['manifest.json']));
    if (!man || man.app !== 'bodylog' || !Array.isArray(man.photos)) throw new Error('這不是身形紀錄的備份檔');
    const have = new Set(photos.map(p => p.id));
    let added = 0;
    for (const [i, m] of man.photos.entries()) {
      if (have.has(m.id) || !entries[m.file]) continue;
      toast(`還原中 ${i + 1} / ${man.photos.length}`, 0);
      const p = await processImage(new Blob([entries[m.file]], { type: 'image/jpeg' }));
      await savePhoto({ ...p, id: String(m.id), takenAt: Number(m.takenAt) || Date.now(), tilt: Number(m.tilt) });
      added++;
    }
    render(); toast(`還原完成，新增 ${added} 張`);
  } catch (e) { console.error(e); toast(`還原失敗：${e.message || e}`, 5000); }
}
async function storageStatus() {
  try {
    const est = await navigator.storage.estimate();
    $('#storeInfo').textContent = `${photos.length} 張，約 ${(est.usage / 1048576).toFixed(1)} MB`;
  } catch (e) { $('#storeInfo').textContent = `${photos.length} 張`; }
  try {
    const p = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : false;
    $('#persistInfo').textContent = p ? '已開啟，系統不會自動清除照片' : '未取得，請從主畫面開啟 App，並定期備份';
  } catch (e) { $('#persistInfo').textContent = '無法確認，請定期備份'; }
}

/* ---------- live camera with pose guide ---------- */
// The frame on screen is 3:4 and the saved photo is exactly what the frame shows,
// so a body lined up with the dashed figure lands in the same place in every photo.
let camStream = null, ghostUrl = null, motionAsked = false, busy = false;
let tiltNow = null, rollNow = null; // smoothed degrees
const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* storage unavailable */ } };

function onMotion(e) {
  const a = e.accelerationIncludingGravity; if (!a || a.x == null) return;
  // iOS reports gravity with the opposite sign to the spec; normalise on the sign of y (upright phone)
  const s = a.y < 0 ? -1 : 1, z = a.z * s;
  const tilt = Math.atan2(z, Math.hypot(a.x, a.y)) * 180 / Math.PI;   // + = lens pointing down
  const roll = Math.abs(Math.atan2(a.x, Math.abs(a.y)) * 180 / Math.PI); // sideways lean, either way
  tiltNow = tiltNow === null ? tilt : tiltNow * 0.8 + tilt * 0.2;
  rollNow = rollNow === null ? roll : rollNow * 0.8 + roll * 0.2;
}
function refTilt() { for (let i = photos.length - 1; i >= 0; i--) if (Number.isFinite(photos[i].tilt)) return photos[i].tilt; return null; }
let levelTimer = null;
function showLevel() {
  const el = $('#camLevel');
  if (tiltNow === null) { el.textContent = ''; el.className = 'level num'; return; }
  const ref = refTilt(), t = Math.round(tiltNow), r = Math.round(rollNow);
  const okRoll = rollNow <= 2, okTilt = ref === null || Math.abs(tiltNow - ref) <= 2;
  el.className = 'level num' + (okRoll && okTilt ? ' ok' : '');
  el.textContent = `左右歪 ${r}°\n前後 ${t}°${ref === null ? '' : `（上次 ${Math.round(ref)}°）`}`;
  el.style.whiteSpace = 'pre-line';
}
function askMotion() {
  // must run inside the tap, before any await: iOS only shows the motion prompt from a user gesture
  if (motionAsked) return; motionAsked = true;
  const D = window.DeviceMotionEvent;
  if (D && typeof D.requestPermission === 'function') D.requestPermission().catch(() => {});
}

function applyGuides() {
  const fig = $('#tgFigure').getAttribute('aria-pressed') === 'true';
  const ghost = $('#tgGhost').getAttribute('aria-pressed') === 'true' && !!ghostUrl;
  $('#figLayer').style.display = fig ? '' : 'none';
  $('#camGhost').classList.toggle('hidden', !ghost);
}
async function loadGhost() {
  if (ghostUrl) { URL.revokeObjectURL(ghostUrl); ghostUrl = null; }
  const last = photos[photos.length - 1];
  $('#tgGhost').disabled = !last;
  if (!last) return applyGuides();
  try { ghostUrl = URL.createObjectURL(await getFull(last.id)); $('#camGhost').src = ghostUrl; } catch (e) { console.error(e); }
  applyGuides();
}
function camMessage(text) {
  $('#camMsgText').textContent = text;
  $('#camMsg').classList.toggle('hidden', !text);
}
async function startStream() {
  camMessage('');
  $('#camShoot').disabled = true;
  try {
    camStream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1440 }, height: { ideal: 1920 } } });
    const v = $('#camVideo'); v.srcObject = camStream;
    await v.play().catch(() => {});
    $('#camShoot').disabled = false;
  } catch (e) {
    console.error(e);
    camMessage(e && e.name === 'NotAllowedError'
      ? '沒有相機權限。請到 iPhone「設定」允許相機，或改用系統相機（系統相機不會顯示人形框）。'
      : '無法開啟相機。可以改用系統相機（不會顯示人形框）。');
  }
}
function stopStream() {
  if (camStream) camStream.getTracks().forEach(t => t.stop());
  camStream = null; $('#camVideo').srcObject = null;
}
function openCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { $('#inCamera').click(); return; }
  askMotion();
  tiltNow = rollNow = null;
  $('#tgFigure').setAttribute('aria-pressed', lsGet('bodylog.fig', '1') === '1');
  $('#tgGhost').setAttribute('aria-pressed', lsGet('bodylog.ghost', '0') === '1');
  $('#cam').classList.add('open');
  window.addEventListener('devicemotion', onMotion);
  levelTimer = setInterval(showLevel, 200);
  loadGhost();
  startStream();
  if (lsGet('bodylog.tipsSeen', '0') !== '1') { $('#tips').classList.add('open'); lsSet('bodylog.tipsSeen', '1'); }
}
function closeCamera() {
  stopStream();
  window.removeEventListener('devicemotion', onMotion);
  clearInterval(levelTimer); levelTimer = null;
  $('#camLevel').textContent = '';
  if (ghostUrl) { URL.revokeObjectURL(ghostUrl); ghostUrl = null; }
  $('#camGhost').removeAttribute('src');
  $('#cam').classList.remove('open');
}
async function shoot() {
  const v = $('#camVideo'), vw = v.videoWidth, vh = v.videoHeight;
  if (!vw || !vh || busy) return;
  busy = true; $('#camShoot').disabled = true;
  const f = $('#camFlash'); f.classList.add('on'); requestAnimationFrame(() => requestAnimationFrame(() => f.classList.remove('on')));
  try {
    // same centre crop as object-fit: cover on the 3:4 frame
    let sx = 0, sy = 0, sw = vw, sh = vh;
    if (vw / vh > 3 / 4) { sw = Math.round(vh * 3 / 4); sx = Math.round((vw - sw) / 2); }
    else { sh = Math.round(vw * 4 / 3); sy = Math.round((vh - sh) / 2); }
    const s = Math.min(1, MAX_EDGE / Math.max(sw, sh));
    const c = document.createElement('canvas'); c.width = Math.round(sw * s); c.height = Math.round(sh * s);
    const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(v, sx, sy, sw, sh, 0, 0, c.width, c.height);
    const tilt = tiltNow === null ? undefined : Math.round(tiltNow * 10) / 10;
    const t = scaled(c, c.width, c.height, THUMB_EDGE);
    const full = await (await toJpeg(c, 0.9)).arrayBuffer();
    const thumb = await (await toJpeg(t, 0.8)).arrayBuffer();
    await savePhoto({ full, thumb, w: c.width, h: c.height, takenAt: Date.now(), tilt });
    c.width = c.height = t.width = t.height = 0;
    closeCamera(); render(); toast('已存進 App');
  } catch (e) {
    console.error(e); toast(`儲存失敗：${e.message || e}`, 5000);
    $('#camShoot').disabled = false;
  } finally { busy = false; }
}

/* ---------- wiring ---------- */
const standalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

$('#btnCamera').addEventListener('click', openCamera);
$('#camClose').addEventListener('click', closeCamera);
$('#camShoot').addEventListener('click', shoot);
$('#camFallback').addEventListener('click', () => { closeCamera(); $('#inCamera').click(); });
$('#camTips').addEventListener('click', () => $('#tips').classList.add('open'));
$('#tipsOk').addEventListener('click', () => $('#tips').classList.remove('open'));
[['#tgFigure', 'bodylog.fig'], ['#tgGhost', 'bodylog.ghost']].forEach(([id, key]) => $(id).addEventListener('click', e => {
  const on = e.currentTarget.getAttribute('aria-pressed') !== 'true';
  e.currentTarget.setAttribute('aria-pressed', on); lsSet(key, on ? '1' : '0'); applyGuides();
}));
// iOS stops the camera when the app goes to the background; restart it on return
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && $('#cam').classList.contains('open') &&
      (!camStream || camStream.getVideoTracks().every(t => t.readyState === 'ended'))) { stopStream(); startStream(); }
});
$('#btnImport').addEventListener('click', () => $('#inImport').click());
$('#btnVideo').addEventListener('click', openVideo);
$('#inCamera').addEventListener('change', e => { addFiles(e.target.files, true).finally(() => { e.target.value = ''; }); });
$('#inImport').addEventListener('change', e => { addFiles(e.target.files, false).finally(() => { e.target.value = ''; }); });
$('#gallery').addEventListener('click', e => { const c = e.target.closest('.cell'); if (c) openViewer(c.dataset.id); });

$('#vClose').addEventListener('click', closeViewer);
$('#vPrev').addEventListener('click', () => step(1));
$('#vNext').addEventListener('click', () => step(-1));
$('#vDate').addEventListener('change', async e => {
  const p = photos[vIndex]; if (!p || !e.target.value) return;
  const ms = new Date(e.target.value).getTime(); if (!(ms > 0)) return;
  await updateDate(p.id, ms); vIndex = photos.indexOf(p); render(); showViewer(); toast('日期已更新');
});
$('#vDelete').addEventListener('click', async () => {
  const p = photos[vIndex]; if (!p) return;
  if (!(await confirmBox(`刪除 ${fmtDay(p.takenAt)} 這張照片？刪除後無法復原。`, '刪除'))) return;
  await deletePhoto(p.id); render();
  if (!photos.length) return closeViewer();
  vIndex = Math.min(vIndex, photos.length - 1); showViewer();
});
let tx0 = null;
$('#vImgWrap').addEventListener('touchstart', e => { tx0 = e.touches[0].clientX; }, { passive: true });
$('#vImgWrap').addEventListener('touchend', e => {
  if (tx0 === null) return; const dx = e.changedTouches[0].clientX - tx0; tx0 = null;
  if (Math.abs(dx) > 50) step(dx > 0 ? 1 : -1);
});
document.addEventListener('keydown', e => {
  if (!$('#viewer').classList.contains('open')) return;
  if (e.key === 'ArrowLeft') step(1); else if (e.key === 'ArrowRight') step(-1); else if (e.key === 'Escape') closeViewer();
});

bindSeg('#ratioSeg'); bindSeg('#fitSeg');
$('#stamp').addEventListener('click', e => e.currentTarget.setAttribute('aria-checked', e.currentTarget.getAttribute('aria-checked') !== 'true'));
['#secs', '#from', '#to'].forEach(id => $(id).addEventListener('input', updateVideoInfo));
$('#makeVideo').addEventListener('click', makeVideo);
$('#againVideo').addEventListener('click', () => { $('#videoResult').classList.add('hidden'); $('#videoForm').classList.remove('hidden'); });
$('#saveVideo').addEventListener('click', () => videoFile && deliver(videoFile, '身形紀錄'));
$('#closeVideo').addEventListener('click', closeVideo);

$('#openSettings').addEventListener('click', () => { $('#settingsSheet').classList.add('open'); storageStatus(); });
$('#closeSettings').addEventListener('click', () => $('#settingsSheet').classList.remove('open'));
$('#backup').onclick = backup;
$('#restore').addEventListener('click', () => $('#inRestore').click());
$('#inRestore').addEventListener('change', e => { restore(e.target.files[0]).finally(() => { e.target.value = ''; }); });

// cover the screen when the app goes to the background, so the app switcher snapshot shows no photo
const veil = on => document.documentElement.classList.toggle('veiled', on);
document.addEventListener('visibilitychange', () => veil(document.visibilityState === 'hidden'));
window.addEventListener('pagehide', () => veil(true));
window.addEventListener('pageshow', () => veil(false));
window.addEventListener('focus', () => veil(false));

(async () => {
  if (!standalone()) $('#installHint').classList.remove('hidden');
  try {
    db = await openDB();
    await loadAll();
  } catch (e) {
    console.error(e);
    $('#gallery').innerHTML = '<div class="banner">無法開啟本機儲存空間。若在無痕模式，請改用一般模式或從主畫面開啟。</div>';
    return;
  }
  render();
  try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch (e) { /* not available */ }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(e => console.warn(e));
})();
}
