"use strict";

// ===== GANTI DUA NILAI INI =====
const ADMIN_PIN = "2468";
const DRIVE_CLIENT_ID = ""; // OAuth Client ID dari Google Cloud Console

const status = (t) => { $("status").textContent = t; };
let clipBlob = null;

/* Kamera depan/belakang */
$("camBtn").onclick = async () => {
  if (busy) return;
  video.srcObject?.getTracks().forEach((t) => t.stop());
  video.srcObject = null;
  $("shootBtn").disabled = true;
  facingMode = facingMode === "user" ? "environment" : "user";
  $("mirror").checked = facingMode === "user";
  applyMirror();
  $("camMessage").hidden = false;
  $("camMessage").textContent = "Mengganti kamera…";
  await startCamera();
};

/* Lagu pilihan */
const song = new Audio();
song.loop = true;
let audioCtx, audioOut;
$("music").onchange = (e) => {
  const file = e.target.files[0];
  song.src = file ? URL.createObjectURL(file) : "";
};
function playMusic() {
  if (!song.getAttribute("src")) return;
  if (!audioCtx) { // agar lagu ikut terekam di video
    audioCtx = new AudioContext();
    audioOut = audioCtx.createMediaStreamDestination();
    const source = audioCtx.createMediaElementSource(song);
    source.connect(audioCtx.destination);
    source.connect(audioOut);
  }
  audioCtx.resume();
  song.currentTime = 0;
  song.play().catch(() => status("Lagu tidak bisa diputar."));
}
function stopMusic() { song.pause(); }

/* Ulang satu foto, atur urutan */
function renderThumbs() {
  clipBlob = null; // foto berubah, video lama tidak berlaku
  $("clip").hidden = true;
  $("videoBtn").disabled = $("driveBtn").disabled = busy || !shots.length;
  $("thumbs").replaceChildren(...shots.map((shot, i) => {
    const fig = document.createElement("figure");
    const pic = document.createElement("canvas");
    pic.width = 240;
    pic.height = 180;
    drawCover(pic.getContext("2d"), shot, 0, 0, 240, 180, 0);
    const button = (text, label, off, fn) => {
      const b = document.createElement("button");
      b.textContent = text;
      b.ariaLabel = label;
      b.disabled = busy || off;
      b.onclick = fn;
      return b;
    };
    const swap = (j) => {
      [shots[i], shots[j]] = [shots[j], shots[i]];
      renderResult();
    };
    fig.append(pic,
      button("←", "Geser ke depan", i === 0, () => swap(i - 1)),
      button("Ulang", `Ulang foto ${i + 1}`, !video.srcObject, () => redo(i)),
      button("→", "Geser ke belakang", i === shots.length - 1, () => swap(i + 1)));
    return fig;
  }));
}
async function redo(i) {
  if (busy) return;
  busy = true;
  setButtons({});
  setShotTotal(shotTotal);
  renderResult();
  playMusic();
  await shootOne(i);
  endSession();
}
$("cols").onchange = (e) => { plainCols = Number(e.target.value); renderResult(); };

/* Video pendek dari hasil foto */
$("videoBtn").onclick = async () => {
  if (busy) return;
  if (!window.MediaRecorder) return status("Browser ini belum bisa membuat video.");
  busy = true;
  setButtons({});
  setShotTotal(shotTotal);
  renderThumbs();
  status("Membuat video…");
  const c = document.createElement("canvas");
  c.width = 800;
  c.height = 600;
  const ctx = c.getContext("2d");
  const stream = c.captureStream(30);
  playMusic();
  if (song.getAttribute("src")) audioOut.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
  const type = ["video/mp4", "video/webm"].find((t) => MediaRecorder.isTypeSupported(t));
  const recorder = new MediaRecorder(stream, { mimeType: type });
  const parts = [];
  recorder.ondataavailable = (e) => parts.push(e.data);
  const done = new Promise((r) => (recorder.onstop = r));
  const show = async (img, ms) => {
    const scale = Math.min(c.width / img.width, c.height / img.height);
    const w = img.width * scale, h = img.height * scale;
    for (const end = Date.now() + ms; Date.now() < end; await sleep(33)) {
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, (c.width - w) / 2, (c.height - h) / 2, w, h);
    }
  };
  recorder.start();
  for (let loop = 0; loop < 3; loop++) for (const shot of shots) await show(shot, 500);
  await show(output, 2500);
  recorder.stop();
  await done;
  endSession();
  clipBlob = new Blob(parts, { type });
  $("clip").src = URL.createObjectURL(clipBlob);
  $("clip").hidden = false;
  status("Video siap. Unduh lewat menu video, atau simpan ke Drive.");
};

/* Simpan ke Google Drive */
$("driveBtn").onclick = () => {
  if (!DRIVE_CLIENT_ID) return status("Isi DRIVE_CLIENT_ID di features.js dulu.");
  if (!window.google) return status("Layanan Google belum termuat. Cek internet.");
  google.accounts.oauth2.initTokenClient({
    client_id: DRIVE_CLIENT_ID,
    scope: "https://www.googleapis.com/auth/drive.file",
    callback: async ({ access_token }) => {
      if (!access_token) return status("Izin Drive tidak diberikan.");
      status("Mengunggah…");
      const png = await new Promise((r) => output.toBlob(r, "image/png"));
      const files = [[png, "png"]];
      if (clipBlob) files.push([clipBlob, clipBlob.type.split("/")[1]]);
      try {
        for (const [blob, ext] of files) {
          const body = new FormData();
          const meta = { name: `photobooth-${Date.now()}.${ext}` };
          body.append("metadata", new Blob([JSON.stringify(meta)], { type: "application/json" }));
          body.append("file", blob);
          const res = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart",
            { method: "POST", headers: { Authorization: `Bearer ${access_token}` }, body });
          if (!res.ok) throw new Error(res.status);
        }
        status("Tersimpan di Google Drive.");
      } catch {
        status("Gagal mengunggah. Coba lagi.");
      }
    },
  }).requestAccessToken();
};

/* Frame tambahan: hanya admin (buka halaman dengan ?admin) */
let isAdmin = false, picked = null;
const openDB = new Promise((resolve, reject) => {
  const req = indexedDB.open("photobooth", 1);
  req.onupgradeneeded = () => req.result.createObjectStore("frames", { autoIncrement: true });
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});
async function store(mode, fn) {
  const db = await openDB;
  return new Promise((resolve, reject) => {
    const tx = db.transaction("frames", mode);
    const req = fn(tx.objectStore("frames"));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error);
  });
}
function addTile(key, { name, blob }) {
  const url = URL.createObjectURL(blob);
  return makeTile(name, "", url, (tile) => {
    if (busy) return;
    picked = { key, tile };
    chooseFrame(tile, url);
  });
}
$("addFrame").onclick = () => $("frameFile").click();
$("frameFile").onchange = async (e) => {
  const file = e.target.files[0];
  if (!file || !isAdmin) return;
  const item = { name: file.name.replace(/\.\w+$/, ""), blob: file };
  const key = await store("readwrite", (s) => s.add(item));
  addTile(key, item).click();
  e.target.value = "";
};
$("delFrame").onclick = async () => {
  if (!picked || busy || !confirm("Hapus frame ini?")) return;
  await store("readwrite", (s) => s.delete(picked.key));
  picked.tile.remove();
  picked = null;
  usePlainStrip();
};
(async () => {
  const keys = await store("readonly", (s) => s.getAllKeys());
  for (const key of keys) addTile(key, await store("readonly", (s) => s.get(key)));
  if (new URLSearchParams(location.search).has("admin") && prompt("PIN admin") === ADMIN_PIN) {
    isAdmin = true;
    $("adminBar").hidden = false;
  }
})();

init();
