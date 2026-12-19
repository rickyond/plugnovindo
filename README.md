# Plugnovindo — LNReader Indonesian Plugins Repository

![Plugins](https://raw.githubusercontent.com/rickyond/plugnovindo/plugins/v3.0.0/total.svg)
[![Publish Plugins](https://github.com/rickyond/plugnovindo/actions/workflows/publish-plugins.yml/badge.svg)](https://github.com/rickyond/plugnovindo/actions/workflows/publish-plugins.yml)

Repositori plugin **LNReader (v3.0.0+)** khusus **Bahasa Indonesia** — berisi kumpulan sumber baca light novel, web novel, wuxia, dan xianxia berbahasa Indonesia yang dirawat aktif dan diperbaiki untuk dipakai di aplikasi [LNReader](https://github.com/LNReader/lnreader).

---

## Cara Pasang di Aplikasi LNReader

Salin URL repositori di bawah ini ke aplikasi LNReader Anda:

```text
https://raw.githubusercontent.com/rickyond/plugnovindo/plugins/v3.0.0/.dist/plugins.min.json
```

**Langkah pemasangan:**

1. Buka aplikasi **LNReader** (v3.0.0 atau lebih baru).
2. Masuk ke **Settings** → **Repositories** (atau **Plugins** → **Add repository**).
3. Tempel URL di atas, lalu simpan.
4. Refresh daftar plugin, lalu **install** sumber novel yang Anda inginkan.

> **Catatan untuk pengguna sumber dengan proteksi Cloudflare (seperti SakuraNovel):** jika muncul pesan error/Cloudflare saat membuka novel atau daftar sumber, tekan **Open in WebView**, selesaikan verifikasi di WebView sekali, lalu kembali dan refresh halaman.

---

## Daftar Plugin Bahasa Indonesia

| Sumber                | Situs                                                                   | Plugin ID                       | Versi    | Catatan                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------- | ----------------------------------------------------------------------- | ------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Archives Novel**    | [archtranslation.com](https://archtranslation.com/)                     | `archtranslation`               | `1.0.3`  | Komunitas LN Jepang & webnovel KR/CN; volume/chapter dari endpoint `/api/novels/{slug}/volumes`, isi chapter dari halaman SSR, + WebView fallback untuk Cloudflare                                                                                                                                                                                                                                                                                                                                                                                              |
| **Baca Light Novel**  | [bacalightnovel.co](https://bacalightnovel.co/)                         | `bacalightnovel`                | `1.1.19` | LightNovelWP + cover Data URI & header Referer untuk Cloudflare WebView                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **IndoWebNovel**      | [indowebnovel.id](https://indowebnovel.id/)                             | `IDWN.id`                       | `1.3.7`  | Light novel & web novel + filter author, tahun, status, tipe, negara, urutan, & 36 genre                                                                                                                                                                                                                                                                                                                                                                                                       |
| **NovelGo**           | [novelgo.id](https://novelgo.id/)                                       | `novelgo.id`                    | `1.0.5`  | Filter status, tipe, urutan, & 36 genre + memuat seluruh chapter sekaligus; cover detail aman untuk nama file ber-tanda kurung                                                                                                                                                                                                                                                                                                                                                                 |
| **NovelGratis**       | [novelgratis.com](https://novelgratis.com/)                             | `novelgratis`                   | `1.0.2`  | 273 novel terjemahan gratis tanpa koin: filter genre/status/sort, daftar chapter dipaginasi, & `releaseTime` `YYYY-MM-DD` + WebView fallback untuk Cloudflare                                                                                                                                                                                                                                                                                                                                  |
| **NovelID**           | [novelid.org](https://novelid.org)                                      | `novelId`                       | `1.0.7`  | Perbaikan cover detail (nama file ber-tanda kurung), judul kartu, pagination `/genre//page/N/`, & filter genre/kategori                                                                                                                                                                                                                                                                                                                                                                        |
| **NovelRingan**       | [novelringan.com](https://novelringan.com/)                             | `novelringan.com`               | `1.1.12` | `parsePage` untuk novel lama tanpa chapter, WebView fallback saat Cloudflare menolak, retry 429/5xx, cover `flip-`/`flop-` dipulihkan lewat tag EXIF Orientation di Data URI (file sumber dicerminkan vertikal; wsrv.nl, Photon, & CSS `rotate(180deg)` situs sama-sama tidak benar), & 61 genre                                                                                                                                                                                               |
| **Soafp Translation** | [soafp.com](https://soafp.com/)                                         | `soafp.com`                     | `1.0.4`  | Daftar & pencarian via WP REST; daftar chapter dari halaman novel, isi chapter dibersihkan dari blok iklan; cover kosong memakai cover bawaan aplikasi; filter urutan + retry 429/5xx & WebView fallback dengan UA yang sama                                                                                                                                                                                                                                                                   |
| **RanahNovel**        | [ranahnovel.com](https://ranahnovel.com/)                               | `ranahnovel`                    | `1.0.5`  | Portal novel terjemahan gratis tanpa koin + genre/sort, daftar chapter lengkap; isi chapter dari endpoint JSON `/mtl` (terjemahan mesin ID) & `/source` (teks Inggris) — **sudah tidak ada lagi "No readable content was found"**                                                                                                                                                                                                                                                              |
| **Kaori Translation** | [kaoritranslation.blogspot.com](https://kaoritranslation.blogspot.com/) | `kaoritranslation.blogspot.com` | `1.1.3`  | Katalog seri dari label: feed post terbaru (seri `[ENG]` baru) + indeks `q=Sinopsis` (satu entri per seri), di-cache per sesi; item daftar memakai path `/search/label/<label>`; chapter dibaca dari tautan di post indeks (nama ikut volume) atau feed label bila indeks tak menautkan chapter; pencarian via `q=` dengan fallback label tanpa diakritik                                                                                                                                      |
| **Kaito Novel**       | [zerokaito.blogspot.com](https://zerokaito.blogspot.com/)               | `zerokaito.blogspot.com`        | `1.0.6`  | Katalog, pencarian, & daftar chapter dari JSON Feed (UA desktop, tidak lagi bergantung template tema HTML); chapter lengkap lewat paginasi `start-index`; item memakai path `/search/label/<label>` yang stabil; label status (`Tamat`, `English`) disaring; cover/sinopsis/genre/author/artist/status dibaca dari post indeks di feed & post indeks tidak ikut jadi chapter                                                                                                                   |
| **SakuraNovel**       | [sakuranovel.id](https://sakuranovel.id/)                               | `sakura.id`                     | `1.1.5`  | Isi chapter dari halaman asli via WebView tersembunyi (terima HTML termuat walau selector tak cocok); fetch & WebView verifikasi tidak lagi menimpa User-Agent, jadi `cf_clearance` dari verifikasi yang sudah lolos tetap berlaku; isi chapter di-decode dari `#chapter-content[data-content]` (base64) dengan buang watermark promo; ekstraksi blok prosa terbesar untuk layout Oxygen tanpa `.entry-content`; excerpt REST tidak lagi dipakai, cover Data URI, filter lengkap, & tab Latest |
| **MGNovel**           | [web.mgnovel.id](https://web.mgnovel.id/)                               | `mgnovel.id`                    | `1.0.3`  | Daftar dari kartu novel homepage/search, daftar chapter lengkap dari halaman novel, isi chapter dari `#chapterContent` + filter genre/status & konversi `<br>`→`<p>` untuk TTS                                                                                                                                                                                                                                                                                                                 |
| **WBNovel**           | [wbnovel.com](https://wbnovel.com/)                                     | `wbnovel`                       | `2.4.6`  | Madara web novel Indonesia + fix filter status Completed & filter lengkap; tanggal chapter tidak diisi tanggal hari ini saat kosong + WebView fallback untuk Cloudflare                                                                                                                                                                                                                                                                                                                        |
| **Wattpad**           | [wattpad.com](https://www.wattpad.com/)                                 | `wattpad`                       | `1.0.2`  | Cerita Bahasa Indonesia via API publik v3 (`language=20`): filter 22 kategori, pencarian, & isi chapter langsung (termasuk gambar) + standarisasi error handling (`assertNoChallenge`, `checkResponse`)                                                                                                                                                                                                                                                                                        |

---

## Batasan yang Sudah Diketahui

Perilaku berikut berasal dari situsnya, bukan bug plugin:

| Plugin                          | Batasan                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `novelgratis`                   | Sebagian judul punya bab kosong: halaman hanya berisi "Konten chapter ini belum tersedia" → LNReader menampilkan `No readable content was found`. Pencarian mengembalikan semua hasil sekaligus, jadi halaman 2 selalu kosong.                                                                                                                                                                    |
| `sakuranovel`                   | Halaman chapter membalas challenge Cloudflare. Plugin memuatnya lewat WebView tersembunyi; bila challenge belum pernah lolos di perangkat itu, buka dulu halaman chapter dengan **Open in WebView** (cookie Cloudflare dipakai ulang), lalu baca ulang. Isi chapter tidak pernah diganti excerpt agar tidak terpotong. Halaman daftar/novel juga butuh **Open in WebView** saat Cloudflare aktif. |
| `mgnovel.id`                    | Daftar chapter situs terurut terbaru→terlama; plugin membaliknya ke terlama→terbaru. Tanggal relatif (`1w`, `3d`) tidak diubah menjadi tanggal; hanya tanggal absolut yang dipakai.                                                                                                                                                                                                               |
| `bacalightnovel`                | Sama seperti SakuraNovel: butuh verifikasi WebView saat Cloudflare aktif. Cover diambil sebagai Data URI agar tidak ditolak hotlink.                                                                                                                                                                                                                                                              |
| `wattpad`                       | Filter kategori selalu memakai `hot`; kombinasi `new` + kategori dibalas kosong oleh API Wattpad. Pencarian dibatasi 1.500 cerita pertama.                                                                                                                                                                                                                                                        |
| `novelId`                       | Daftar chapter dipaginasi; plugin memuat semua halaman, jadi novel panjang butuh beberapa permintaan.                                                                                                                                                                                                                                                                                             |
| `ranahnovel`                    | Isi chapter diambil dari endpoint JSON `/mtl` (terjemahan mesin ID) & `/source` (teks Inggris) — sudah tidak ada lagi "No readable content was found" untuk chapter yang punya teks. Bab terkunci menunggu 12 jam butuh login (`Authentication required`). Sebagian entri daftar chapter sudah 404 di situs (data lama).                                                                          |
| `novelringan`                   | Umpan "update" kadang memuat judul yang belum punya bab, sehingga daftar chapter kosong sampai situs menerbitkan bab pertama. Saat Cloudflare menolak request, plugin mencoba lewat WebView (butuh **Open in WebView** sekali bila belum pernah; cookie dari WebView dipakai ulang oleh request berikutnya).                                                                                      |
| `soafp.com`                     | Situs berbahasa Inggris (terjemahan Jepang→Inggris). Plugin memakai User-Agent desktop karena challenge JS menolak UA Android bawaan plugin; filter urutan hanya Terbaru/Judul A-Z/ID (grid situs memakai AJAX nonce yang tidak bisa direproduksi dari aplikasi); retry otomatis pada 429/5xx & WebView fallback untuk Cloudflare.                                                                |
| `kaoritranslation.blogspot.com` | Seri adalah label Blogger dan situs tidak punya halaman katalog (beranda hanya menggambar 4 kartu via JS), jadi daftar disusun dari feed: post terbaru + indeks `q=Sinopsis` (≈242 seri). Seri lama yang tidak punya blok "Sinopsis" (umumnya `[ENG]`) tidak ikut di daftar, tapi tetap ketemu lewat pencarian. Label volume ("Oregairu Vol 14") digabung ke seri induknya.                       |
| `zerokaito.blogspot.com`        | Metadata (sinopsis, genre, author, artist, status) hanya ada bila translator membuat post indeks seri. Seri lama yang hanya berisi post chapter tampil tanpa sinopsis/genre; cover & daftar chapter tetap jalan. Label `Short Story` menggabungkan beberapa cerita, jadi post indeks cerita lain bisa muncul sebagai entri daftar.                                                                |

---

## Lapor Error, Request Sumber, atau Kontribusi

- **Plugin error / situs ganti domain?** Silakan buka **Issues** di repositori ini dengan menyertakan nama plugin, URL novel/chapter yang bermasalah, dan pesan error di LNReader.
- **Ingin menambahkan sumber novel Indonesia lain?** Anda bisa mengajukan permintaan lewat **Issues** atau langsung membuat **Pull Request**.

---

## Pengembangan & Pengujian Lokal (Untuk Developer / Fork)

Jika Anda ingin mem-fork repositori ini atau menambahkan plugin sendiri:

### Struktur Direktori

```text
plugnovindo/
├── .github/workflows/publish-plugins.yml  # Auto-build & publish ke branch plugins/v3.0.0
├── docs/plugin-template.ts                # Template starter plugin baru
├── plugins/indonesian/                    # Kode sumber TypeScript semua plugin
├── public/static/src/id/                  # Ikon plugin (disarankan 96x96 px)
├── scripts/
│   ├── build-plugin-manifest.js           # Minifikasi & generator .dist/plugins.min.json
│   ├── languages.js                       # Konfigurasi bahasa (Indonesian)
│   ├── publish-plugins.sh                 # Script publikasi untuk GitHub Actions
│   ├── terser.js                          # Minifier + fallback @libs/pluginError
│   ├── test-plugin.mjs                    # CLI tester lokal untuk plugin .ts
│   └── smoke-test.mjs                     # Uji live semua plugin: popular, detail, bab, search
└── src/                                   # Typings & implementasi lokal @libs/*
```

### Perintah yang Tersedia

```bash
# 1. Install dependensi
npm install

# 2. Cek tipe TypeScript
npm run typecheck

# 3. Uji kontrak plugin secara offline
npm run test:plugin -- plugins/indonesian/novelgo.ts --offline

# 4. Uji langsung ke situs target (popular, detail novel, isi chapter, pencarian)
npm run test:plugin -- plugins/indonesian/novelgo.ts --search="martial"

# 5. Uji live semua plugin sekaligus (deteksi situs sumber berubah/rusak)
npm run test:smoke

# 6. Build & buat manifest lokal (.dist/plugins.min.json)
npm run build:full

# 7. Jalankan server lokal untuk uji langsung di HP/emulator (port 3000)
npm run serve:dev
```

> **Fork ke akun GitHub Anda sendiri:** setelah fork atau push ke branch `main`, pastikan **Settings → Actions → General → Workflow permissions** diaktifkan ke **Read and write permissions** agar GitHub Actions otomatis membuat dan memperbarui branch `plugins/v3.0.0`.

---

## Disclaimer & Lisensi

Repositori ini hanya menyediakan skrip parser untuk aplikasi pembaca pihak ketiga dan **tidak menyimpan atau meng-host konten novel apa pun**. Seluruh teks, gambar, dan hak cipta tetap dimiliki oleh masing-masing situs sumber, penerjemah, dan penulis aslinya.

Dirilis di bawah lisensi **MIT**.
