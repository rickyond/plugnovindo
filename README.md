# Plugnovindo — Repo Plugin LNReader Khusus Bahasa Indonesia

Repository pribadi untuk membuat, menguji, memperbaiki, dan mempublikasikan plugin [LNReader](https://github.com/LNReader/lnreader) (v3.0.0+) khusus **Bahasa Indonesia**.

## Daftar Plugin Aktif (`plugins/indonesian/`)

| Plugin | ID | Versi | Catatan |
| --- | --- | --- | --- |
| Grensia | `grensia` | `1.0.1` | Disalin dari repo resmi LNReader |
| IndoWebNovel | `IDWN.id` | `1.3.2` | Disalin dari repo resmi LNReader |
| MeioNovel | `meionovel` | `3.0.1` | Diperbaiki: meneruskan cookie sesi (`XSRF-TOKEN` & `meionovel-session`) ke endpoint `/baca/daftar` & `/baca/isi` agar tidak gagal `419` |
| NovelGo | `novelgo.id` | `1.0.0` | Baru: dukungan daftar novel, filter genre, pencarian (`post_type=novel`), pagination chapter via `/wp-json/noveils/v1/chapters`, & isi chapter |
| NovelID | `novelId` | `1.0.2` | Diperbaiki: selector judul kartu (`.content-title` & `.genre-item-title`) agar sinopsis/label tidak ikut masuk ke judul |
| NovelRingan | `novelringan.com` | `1.1.0` | Disalin dari repo resmi LNReader |
| SakuraNovel | `sakura.id` | `1.0.3` | Diperbaiki: menambahkan `assertNoChallenge` & `checkResponse` agar tantangan Cloudflare memunculkan prompt WebView di LNReader |

## Struktur Folder

```text
plugnovindo/
├── .github/workflows/
│   └── publish-plugins.yml      # Auto-build & publish ke branch plugins/v3.0.0
├── docs/
│   └── plugin-template.ts       # Template starter untuk plugin baru
├── plugins/indonesian/          # Sumber TypeScript semua plugin Bahasa Indonesia
├── public/static/src/id/        # Ikon plugin (96x96 px)
├── scripts/
│   ├── build-plugin-manifest.js # Minify & generate .dist/plugins.min.json
│   ├── languages.js             # Dikonfigurasi khusus Indonesian: 'Bahasa Indonesia'
│   ├── publish-plugins.sh       # Script publish untuk GitHub Actions
│   ├── terser.js                # Minifier + fallback @libs/pluginError
│   └── test-plugin.mjs          # CLI tester lokal untuk plugin .ts
├── src/
│   ├── lib/                     # Implementasi helper lokal
│   ├── libs/                    # Alias @libs/* yang disediakan LNReader runtime
│   └── types/                   # TypeScript definitions (PluginBase, Filters, dll.)
├── package.json
├── tsconfig.json
└── tsconfig.production.json
```

## Cara Menambah Plugin Baru

1. Salin `docs/plugin-template.ts` ke `plugins/indonesian/<namaPlugin>.ts`.
2. Pastikan `id` unik, dan `icon` mengarah ke path relatif di bawah `public/static/`, misalnya `src/id/<namaPlugin>/icon.png`.
3. Simpan file ikon `96x96` px di `public/static/src/id/<namaPlugin>/icon.png`.

## Pengujian & Build Lokal

```bash
# Install dependency
npm install

# Cek TypeScript
npm run typecheck

# Cek kontrak plugin secara offline
npm run test:plugin -- plugins/indonesian/meionovel.ts --offline

# Live test ke situs target (popular, parseNovel, parseChapter, search)
npm run test:plugin -- plugins/indonesian/meionovel.ts --search="slime"

# Compile & generate .dist/plugins.min.json secara lokal
npm run build:full
```

> **Catatan pengujian dari HP/emulator lokal:** jalankan `npm run serve:dev`, lalu tambahkan `http://<IP-PC>:3000/.dist/plugins.min.json` di LNReader.

## Cara Publish ke GitHub & Pakai di LNReader

1. Commit lalu push ke repository GitHub pribadi Anda:
   ```bash
   git add .
   git commit -m "feat: personal Indonesian LNReader plugins"
   git remote add origin https://github.com/<username>/plugnovindo.git
   git push -u origin main
   ```
2. GitHub Actions (`Publish Plugins`) akan otomatis build dan mempublikasikan hasil ke branch `plugins/v3.0.0`.
   > Pastikan **Settings → Actions → General → Workflow permissions** di GitHub mengizinkan **Read and write permissions**.
3. Di **LNReader** (`Settings` → `Repositories` / `Plugins` → `Add repository`), masukkan:
   ```text
   https://raw.githubusercontent.com/<username>/plugnovindo/plugins/v3.0.0/.dist/plugins.min.json
   ```
