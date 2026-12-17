"use strict";

/* ==================================================================
   Konfigurasi
   ================================================================== */

/* Daftar frame yang bisa dipilih customer.
   Tambah frame baru: simpan gambarnya di folder frames/, lalu tambah satu baris di sini.
   Kotak foto pada gambar harus berwarna putih polos (JPG) atau transparan (PNG). */
const FRAMES = [
  { name: "Tiket IBDR (1 kolom)", src: "frames/tiket-ibdr-1kolom.jpg" },
  { name: "Tiket IBDR (2 kolom)", src: "frames/tiket-ibdr-2kolom.jpg" },
  { name: "VM Goes to Pesantren", src: "frames/vm-goes-to-pesantren.jpg" },
  { name: "Koran Voice Master", src: "frames/koran-voice-master.jpg" },
  // { name: "Nama frame", src: "frames/nama-file.png" },
];

const FILTERS = {
  "Normal": "none",
  "Hitam Putih": "grayscale(1) contrast(1.1)",
  "Sepia": "sepia(.85) contrast(1.05)",
  "Vintage": "sepia(.45) contrast(.9) brightness(1.05) saturate(.8)",
  "Hangat": "sepia(.3) saturate(1.3) brightness(1.08)",
  "Dingin": "hue-rotate(185deg) saturate(.9) brightness(1.05)",
  "Vivid": "saturate(2) contrast(1.15)",
};

const MAX_FRAME_SIDE = 2400;  // sisi terpanjang frame (px); lebih besar akan diperkecil
const WHITE_THRESHOLD = 250;  // piksel dianggap "putih" bila R, G, B >= nilai ini
const MIN_SHOTS = 1;      // jumlah foto per sesi bisa diatur 1 sampai 10
const MAX_SHOTS = 10;
const DEFAULT_SHOTS = 3;

// Strip sederhana (tanpa frame): 1 kolom (sampai 4 foto) atau 2 kolom (lebih dari 4 foto)
const PLAIN_STRIP = { cellW: 600, cellH: 450, border: 32, gap: 16, radius: 8 };

/* ==================================================================
   Helper & state
   ================================================================== */
const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const video = $("video");
const output = $("output");
const outCtx = output.getContext("2d");

let facingMode = "user";
let plainCols = 0;          // 0 = otomatis
let shots = [];             // foto mentah (canvas) hasil jepretan
let busy = false;           // true selama sesi pemotretan
let filterName = "Normal";
let frame = null;           // { canvas, slots } atau null = strip sederhana
let shotTotal = DEFAULT_SHOTS;    // jumlah foto yang diatur pengguna (1-10)
let sessionTotal = DEFAULT_SHOTS; // jumlah foto pada hasil yang sedang ditampilkan

/* ==================================================================
   1. Efek
   ================================================================== */
function buildEffects() {
  for (const name of Object.keys(FILTERS)) {
    const btn = document.createElement("button");
    btn.textContent = name;
    btn.onclick = () => {
      filterName = name;
      video.style.filter = FILTERS[name];
      for (const other of $("effects").children) other.classList.toggle("on", other === btn);
    };
    if (name === filterName) btn.classList.add("on");
    $("effects").appendChild(btn);
  }
}

function applyMirror() {
  video.style.transform = $("mirror").checked ? "scaleX(-1)" : "none";
}

/* ==================================================================
   2. Kamera
   ================================================================== */
async function startCamera() {
  if (!navigator.mediaDevices?.getUserMedia) {
    $("camMessage").textContent = "Browser ini tidak mendukung kamera.";
    return;
  }

  try {
    video.srcObject = await navigator.mediaDevices.getUserMedia({
      video: { facingMode, width: { ideal: 1280 }, height: { ideal: 960 } },
      audio: false,
    });
    await video.play();
    $("camMessage").hidden = true;
    $("shootBtn").disabled = false;
  } catch {
    $("camMessage").innerHTML =
      "Kamera tidak bisa diakses.<br>Izinkan akses kamera di browser, lalu muat ulang halaman.";
  }
}

/* ==================================================================
   3. Deteksi slot foto pada frame (kotak putih atau transparan)
   ================================================================== */

/** Ambil rentang [awal, akhir] dari hitungan per baris/kolom yang cukup "padat". */
function denseRange(counts) {
  const max = Math.max(...counts);
  let a = 0;
  let b = counts.length - 1;
  while (a < b && counts[a] < max * 0.5) a++;
  while (b > a && counts[b] < max * 0.5) b--;
  return [a, b];
}

/** Bangun slot (persegi + mask piksel putih) dari satu area putih yang terhubung. */
function makeSlot(label, id, W, x0, y0, x1, y1) {
  let rx = 0, ry = 0;
  let rw = x1 - x0 + 1;
  let rh = y1 - y0 + 1;

  // Buang bagian yang "bocor" (stiker, teks) agar tersisa kotak utama.
  for (let pass = 0; pass < 2; pass++) {
    const cols = new Int32Array(rw);
    for (let y = 0; y < rh; y++) {
      const row = (y0 + ry + y) * W + x0 + rx;
      for (let x = 0; x < rw; x++) if (label[row + x] === id) cols[x]++;
    }
    const [colStart, colEnd] = denseRange(cols);
    rx += colStart;
    rw = colEnd - colStart + 1;

    const rows = new Int32Array(rh);
    for (let y = 0; y < rh; y++) {
      const row = (y0 + ry + y) * W + x0 + rx;
      for (let x = 0; x < rw; x++) if (label[row + x] === id) rows[y]++;
    }
    const [rowStart, rowEnd] = denseRange(rows);
    ry += rowStart;
    rh = rowEnd - rowStart + 1;
  }

  const mask = new Uint8Array(rw * rh);
  for (let y = 0; y < rh; y++) {
    const row = (y0 + ry + y) * W + x0 + rx;
    for (let x = 0; x < rw; x++) mask[y * rw + x] = label[row + x] === id ? 1 : 0;
  }
  return { x: x0 + rx, y: y0 + ry, w: rw, h: rh, mask };
}

/** Urutkan slot: kolom kiri ke kanan, tiap kolom atas ke bawah. */
function sortSlots(slots) {
  const columns = [];
  for (const slot of [...slots].sort((a, b) => a.x - b.x)) {
    const column = columns.find((c) => Math.abs(c.x - slot.x) < slot.w * 0.5);
    if (column) column.items.push(slot);
    else columns.push({ x: slot.x, items: [slot] });
  }
  return {
    columns: columns.length,
    slots: columns.flatMap((c) => c.items.sort((a, b) => a.y - b.y)),
  };
}

/** Cari area putih/transparan besar pada gambar frame = slot foto. */
function detectSlots(canvas) {
  const W = canvas.width;
  const H = canvas.height;
  const data = canvas.getContext("2d").getImageData(0, 0, W, H).data;

  const open = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const a = data[i * 4 + 3];
    const isWhite =
      a >= 250 &&
      data[i * 4] >= WHITE_THRESHOLD &&
      data[i * 4 + 1] >= WHITE_THRESHOLD &&
      data[i * 4 + 2] >= WHITE_THRESHOLD;
    open[i] = a < 20 || isWhite ? 1 : 0;
  }

  const label = new Int32Array(W * H);
  const stack = new Int32Array(W * H);
  const minArea = W * H * 0.015;
  const slots = [];
  let id = 0;

  for (let start = 0; start < W * H; start++) {
    if (!open[start] || label[start]) continue;

    id++;
    let sp = 0;
    stack[sp++] = start;
    label[start] = id;
    let minX = W, minY = H, maxX = 0, maxY = 0, count = 0;

    while (sp) {
      const p = stack[--sp];
      const x = p % W;
      const y = (p - x) / W;
      count++;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      if (x > 0     && open[p - 1] && !label[p - 1]) { label[p - 1] = id; stack[sp++] = p - 1; }
      if (x < W - 1 && open[p + 1] && !label[p + 1]) { label[p + 1] = id; stack[sp++] = p + 1; }
      if (y > 0     && open[p - W] && !label[p - W]) { label[p - W] = id; stack[sp++] = p - W; }
      if (y < H - 1 && open[p + W] && !label[p + W]) { label[p + W] = id; stack[sp++] = p + W; }
    }

    const isBackground = maxX - minX > W * 0.95 && maxY - minY > H * 0.95;
    if (count >= minArea && !isBackground) {
      slots.push(makeSlot(label, id, W, minX, minY, maxX, maxY));
    }
  }
  return sortSlots(slots);
}

/* ==================================================================
   4. Menu frame
   ================================================================== */
let plainTile;

function makeTile(label, icon, imgSrc, onClick) {
  const tile = document.createElement("button");
  tile.type = "button";
  tile.className = "tile";

  const thumb = document.createElement("span");
  thumb.className = "thumb";
  if (imgSrc) {
    const img = document.createElement("img");
    img.src = imgSrc;
    img.alt = label;
    thumb.appendChild(img);
  } else {
    thumb.textContent = icon;
  }

  const name = document.createElement("span");
  name.textContent = label;

  tile.append(thumb, name);
  tile.onclick = () => onClick(tile);
  $("frameMenu").appendChild(tile);
  return tile;
}

function markTile(active) {
  for (const tile of $("frameMenu").children) tile.classList.toggle("on", tile === active);
}

function setInfo(text) {
  $("info").textContent = text;
}

/** Info frame + catatan bila jumlah foto tidak sama dengan jumlah kotak. */
function updateInfo() {
  if (!frame) {
    setInfo(`Strip ${shotTotal} foto dengan bingkai putih.`);
    return;
  }

  const slots = frame.slots.length;
  let note = "";
  if (shotTotal < slots) note = " Foto diulang ke kotak yang tersisa.";
  else if (shotTotal > slots) note = ` Hanya ${slots} foto pertama yang muat di frame.`;
  setInfo(`${slots} kotak foto terdeteksi, ${shotTotal} foto per sesi.${note}`);
}

/** Atur jumlah foto per sesi (dibatasi 1-10) dan perbarui tombol +/-. */
function setShotTotal(count) {
  shotTotal = Math.max(MIN_SHOTS, Math.min(MAX_SHOTS, count));
  $("shotCount").textContent = shotTotal;
  $("shotMinus").disabled = busy || shotTotal <= MIN_SHOTS;
  $("shotPlus").disabled = busy || shotTotal >= MAX_SHOTS;
  updateInfo();
}

function changeShotTotal(delta) {
  if (busy) return;
  setShotTotal(shotTotal + delta);
  if (!shots.length) {   // belum ada foto: pratinjau mengikuti jumlah baru
    sessionTotal = shotTotal;
    renderResult();
  }
}

/** Muat gambar frame, deteksi slotnya. Mengembalikan true bila berhasil. */
async function loadFrame(src) {
  const img = new Image();
  img.src = src;
  try {
    await img.decode();
  } catch {
    setInfo("Gambar frame tidak bisa dimuat. Cek nama file di folder frames/.");
    return false;
  }

  const scale = Math.min(1, MAX_FRAME_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(img.naturalWidth * scale);
  canvas.height = Math.round(img.naturalHeight * scale);
  canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);

  let detected;
  try {
    detected = detectSlots(canvas);
  } catch {
    setInfo("Frame tidak bisa diproses. Buka lewat localhost atau HTTPS (bukan klik dua kali file).");
    return false;
  }

  const { slots, columns } = detected;
  if (!slots.length) {
    setInfo("Kotak foto tidak ditemukan. Pakai frame dengan kotak foto putih polos atau transparan.");
    return false;
  }

  frame = { canvas, slots };

  // Saran awal: isi satu kolom frame. Pengguna bebas mengubahnya (1-10).
  const perColumn = slots.length % columns === 0 ? slots.length / columns : slots.length;
  setShotTotal(Math.min(MAX_SHOTS, perColumn));
  return true;
}

function usePlainStrip() {
  frame = null;
  markTile(plainTile);
  updateInfo();
  resetResult();
}

async function chooseFrame(tile, src) {
  markTile(tile);
  if (await loadFrame(src)) {
    resetResult();
  } else {
    frame = null;
    markTile(plainTile);
    resetResult();
  }
}

function buildFrameMenu() {
  plainTile = makeTile("Strip sederhana", "▤", "", usePlainStrip);

  for (const f of FRAMES) {
    makeTile(f.name, "", f.src, (tile) => chooseFrame(tile, f.src));
  }

  markTile(plainTile);
}

/* ==================================================================
   5. Pemotretan
   ================================================================== */
/** Ambil satu frame dari video, lengkap dengan efek & mirror. */
function captureFrame() {
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const ctx = canvas.getContext("2d");

  ctx.filter = FILTERS[filterName];
  if ($("mirror").checked) {
    ctx.translate(canvas.width, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(video, 0, 0);
  return canvas;
}

async function flash() {
  const el = $("flash");
  el.style.transition = "none";
  el.style.opacity = 0.9;
  await sleep(40);
  el.style.transition = "opacity .35s";
  el.style.opacity = 0;
}

function setButtons({ shoot, download, retake }) {
  $("shootBtn").disabled = !shoot;
  $("downloadBtn").disabled = !download;
  $("retakeBtn").disabled = !retake;
}

async function startSession() {
  if (busy) return;
  busy = true;
  shots = [];
  sessionTotal = shotTotal;
  setShotTotal(shotTotal);   // kunci tombol +/- selama sesi
  setButtons({ shoot: false, download: false, retake: false });

  renderResult();
  playMusic();
  for (let i = 0; i < sessionTotal; i++) await shootOne(i);
  endSession();
}

async function shootOne(i) {
  for (let s = Number($("timer").value); s > 0; s--) {
    $("countdown").textContent = s;
    await sleep(1000);
  }
  $("countdown").textContent = "";
  shots[i] = captureFrame();
  await flash();
  renderResult();
  await sleep(600);
}

function endSession() {
  stopMusic();
  busy = false;
  setShotTotal(shotTotal);
  setButtons({ shoot: true, download: true, retake: true });
  renderResult();
}

function resetResult() {
  shots = [];
  sessionTotal = shotTotal;
  setButtons({ shoot: !busy && !!video.srcObject, download: false, retake: false });
  renderResult();
}

/* ==================================================================
   6. Susun hasil
   ================================================================== */

/** Gambar img memenuhi kotak (crop tengah) dengan sudut membulat. */
function drawCover(ctx, img, x, y, w, h, radius) {
  ctx.save();
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, radius);
  else ctx.rect(x, y, w, h);
  ctx.clip();

  const scale = Math.max(w / img.width, h / img.height);
  const sw = w / scale;
  const sh = h / scale;
  ctx.drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, x, y, w, h);
  ctx.restore();
}

/** Foto yang hanya mengisi piksel putih slot (stiker & teks pada frame tetap terlihat). */
function maskedPhoto(shot, slot) {
  const canvas = document.createElement("canvas");
  canvas.width = slot.w;
  canvas.height = slot.h;
  const ctx = canvas.getContext("2d");
  drawCover(ctx, shot, 0, 0, slot.w, slot.h, 0);

  const image = ctx.getImageData(0, 0, slot.w, slot.h);
  for (let i = 0; i < slot.mask.length; i++) {
    if (!slot.mask[i]) image.data[i * 4 + 3] = 0;
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

function renderFrameResult() {
  const { canvas, slots } = frame;
  const total = sessionTotal;
  output.width = canvas.width;
  output.height = canvas.height;

  outCtx.fillStyle = "#fff";
  outCtx.fillRect(0, 0, output.width, output.height);
  outCtx.drawImage(canvas, 0, 0);

  slots.forEach((slot, i) => {
    const shot = shots[i % total];
    if (shot) outCtx.drawImage(maskedPhoto(shot, slot), slot.x, slot.y);
  });
}

function renderPlainStrip() {
  const { cellW, cellH, border, gap, radius } = PLAIN_STRIP;
  const total = sessionTotal;
  const cols = Math.min(total, plainCols || (total <= 4 ? 1 : 2));
  const rows = Math.ceil(total / cols);

  output.width = border * 2 + cols * cellW + (cols - 1) * gap;
  output.height = border * 2 + rows * cellH + (rows - 1) * gap;

  outCtx.fillStyle = "#fff";
  outCtx.fillRect(0, 0, output.width, output.height);

  for (let i = 0; i < total; i++) {
    const x = border + (i % cols) * (cellW + gap);
    const y = border + Math.floor(i / cols) * (cellH + gap);
    if (shots[i]) {
      drawCover(outCtx, shots[i], x, y, cellW, cellH, radius);
    } else {
      outCtx.fillStyle = "rgba(128, 128, 128, 0.25)";
      outCtx.fillRect(x, y, cellW, cellH);
    }
  }
}

function renderResult() {
  renderThumbs();
  if (frame) {
    renderFrameResult();
  } else {
    if (!shots.length) {
      output.hidden = true;
      $("emptyHint").hidden = false;
      return;
    }
    renderPlainStrip();
  }
  output.hidden = false;
  $("emptyHint").hidden = true;
}

/* ==================================================================
   7. Unduh
   ================================================================== */
async function downloadResult() {
  const blob = await new Promise((resolve) => output.toBlob(resolve, "image/png"));
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `photobooth-${Date.now()}.png`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

/* ==================================================================
   8. Inisialisasi
   ================================================================== */
async function init() {
  buildEffects();
  buildFrameMenu();
  applyMirror();
  setShotTotal(DEFAULT_SHOTS);

  $("shotMinus").onclick = () => changeShotTotal(-1);
  $("shotPlus").onclick = () => changeShotTotal(1);

  $("mirror").onchange = applyMirror;
  $("shootBtn").onclick = startSession;
  $("retakeBtn").onclick = resetResult;
  $("downloadBtn").onclick = downloadResult;

  if (!("filter" in outCtx)) {
    setInfo("Catatan: Safari mungkin tidak menerapkan efek ke hasil foto.");
  }

  startCamera();

  // Frame pertama di daftar aktif sejak awal
  if (FRAMES.length) {
    const firstTile = $("frameMenu").children[1];
    await chooseFrame(firstTile, FRAMES[0].src);
  }
}

// init() dipanggil di akhir features.js
