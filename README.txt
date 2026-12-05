PHOTOBOOTH SIMPLE

ISI
  index.html   struktur halaman
  style.css    tampilan (tema terang/gelap)
  app.js       logika (efek, kamera, deteksi slot frame, hasil, unduh)
  frames/      gambar frame

MENJALANKAN
  Kamera butuh localhost atau HTTPS. Di folder ini jalankan:
    python -m http.server 8000
  lalu buka http://localhost:8000
  (atau upload seluruh folder ke Vercel / Netlify / GitHub Pages)

MENAMBAH FRAME BARU
  1. Simpan gambar (JPG/PNG) di folder frames/. Kotak foto harus PUTIH POLOS
     (JPG) atau TRANSPARAN (PNG).
  2. Di app.js, tambahkan satu baris pada daftar FRAMES:
       { name: "Ulang Tahun", src: "frames/ulang-tahun.png" },
  3. Upload ulang semua file.
