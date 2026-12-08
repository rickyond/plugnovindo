import path from 'path';
import fs from 'fs';
import { pathToFileURL } from 'url';
import esbuild from 'esbuild';

/**
 * Live smoke test for every plugin: popular -> detail -> first/last chapter
 * -> search. Catches sources that broke upstream, which the offline contract
 * check cannot see.
 *
 * The first chapter must yield real text (>= MIN_TEXT characters). A bare
 * "> 0" check once passed a chapter that only held a 6-character watermark,
 * so the detail page looked fine while the reader was empty.
 *
 * Usage:
 *   npm run test:smoke            # all plugins
 *   npm run test:smoke -- novelgo # one plugin (file name without .ts)
 */

const repoRoot = process.cwd();
const pluginDir = path.join(repoRoot, 'plugins', 'indonesian');
const only = process.argv.slice(2).find(arg => !arg.startsWith('--'));

// A real chapter holds far more than a title or a site watermark.
const MIN_TEXT = 300;
// Popular feeds surface unreadable or half-published titles, so keep looking.
const MAX_CHAPTER_TRIES = 4;

const strip = html =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const isChallenge = error =>
  /captcha|cloudflare|webview|challenge/i.test(
    String(error?.message ?? error?.code ?? error),
  );

const files = fs
  .readdirSync(pluginDir)
  .filter(file => file.endsWith('.ts'))
  .filter(file => !only || file === `${only}.ts`);

if (files.length === 0) {
  console.error(`Plugin tidak ditemukan: ${only ?? '(kosong)'}`);
  process.exit(1);
}

const rows = [];
const problems = [];

for (const file of files) {
  const bundlePath = path.join(
    repoRoot,
    '.js',
    `.smoke-bundle-${process.pid}.mjs`,
  );
  fs.mkdirSync(path.dirname(bundlePath), { recursive: true });
  await esbuild.build({
    entryPoints: [path.join(pluginDir, file)],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: bundlePath,
    packages: 'external',
    alias: {
      '@libs': path.join(repoRoot, 'src', 'libs'),
      '@': path.join(repoRoot, 'src'),
    },
  });

  const { default: plugin } = await import(
    `${pathToFileURL(bundlePath).href}?t=${Date.now()}`
  );
  fs.rmSync(bundlePath, { force: true });

  const row = {
    id: plugin.id,
    version: plugin.version,
    popular: 0,
    chapters: 0,
    sinops: 0,
    genre: 0,
    text: 0,
    search: 0,
    status: 'ok',
    note: '',
  };

  const fail = note => {
    row.status = 'fail';
    row.note = note;
    problems.push(`${plugin.id}: ${note}`);
  };

  try {
    const novels = await plugin.popularNovels(1, {
      showLatestNovels: false,
      filters: plugin.filters
        ? Object.fromEntries(
            Object.entries(plugin.filters).map(([key, value]) => [
              key,
              { type: value.type, value: value.value },
            ]),
          )
        : undefined,
    });
    row.popular = novels.length;
    if (!novels.length) fail('popular kosong');

    // Popular feeds can surface titles the site has not published yet
    // (empty chapter list, untranslated placeholder), so try a few.
    let novel = null;
    let first = null;
    let shortText = 0;
    let attempts = 0;
    for (const item of novels.slice(0, 3)) {
      const candidate = await plugin.parseNovel(item.path);
      if (!novel) novel = candidate;
      if (!candidate.chapters?.length) continue;
      novel = candidate;
      for (const chapter of candidate.chapters.slice(0, MAX_CHAPTER_TRIES)) {
        if (attempts >= MAX_CHAPTER_TRIES * 2) break;
        attempts++;
        const html = await plugin.parseChapter(chapter.path).catch(() => null);
        const length = html ? strip(html).length : 0;
        if (length >= MIN_TEXT) {
          first = chapter;
          row.text = length;
          break;
        }
        shortText = Math.max(shortText, length);
      }
      if (first) break;
    }

    row.chapters = novel?.chapters?.length ?? 0;
    row.sinops = (novel?.summary ?? '').trim().length;
    row.genre = (novel?.genres ?? '')
      .split(/[,;]/)
      .map(genre => genre.trim())
      .filter(Boolean).length;
    if (novel && !novel.cover) row.note = 'tanpa cover';
    if (!first && novel?.chapters?.length) {
      row.text = shortText;
      fail(`bab pertama ${shortText}char`);
    } else if (!first && novel) fail('tanpa daftar chapter');

    const last = novel?.chapters?.at(-1);
    if (last && last !== first) {
      const result = await plugin
        .parseChapter(last.path)
        .then(html => ({ length: strip(html).length }))
        .catch(error => ({ error: error.code ?? 'error' }));
      if ('error' in result) row.note = `${row.note} akhir ${result.error}`;
      else if (result.length < MIN_TEXT)
        row.note = `${row.note} akhir ${result.length}char`;
    }
  } catch (error) {
    if (isChallenge(error)) {
      row.status = 'webview';
      row.note = 'butuh verifikasi WebView';
    } else {
      fail(String(error.code ?? error.message).slice(0, 60));
    }
  }

  // Some sources only publish in English (soafp), so a single Indonesian
  // keyword reports a false "0 results". Try a few before giving up.
  try {
    for (const term of ['cinta', 'love', 'the']) {
      row.search = (await plugin.searchNovels(term, 1)).length;
      if (row.search) break;
    }
  } catch (error) {
    if (row.status === 'ok') fail(`search: ${error.code ?? error.message}`);
  }

  rows.push(row);
  console.log(
    row.id.padEnd(18),
    `v${row.version}`.padEnd(9),
    `pop ${String(row.popular).padStart(2)}`,
    `ch ${String(row.chapters).padStart(4)}`,
    `sin ${String(row.sinops).padStart(4)}`,
    `gen ${String(row.genre).padStart(2)}`,
    `txt ${String(row.text).padStart(5)}`,
    `srch ${String(row.search).padStart(2)}`,
    row.status === 'ok' ? row.note : `[${row.status}] ${row.note}`,
  );
}

console.log(
  `\n${rows.length} plugin | ${rows.filter(r => r.status === 'ok').length} ok | ` +
    `${rows.filter(r => r.status === 'webview').length} butuh WebView | ` +
    `${rows.filter(r => r.status === 'fail').length} gagal`,
);

if (problems.length) {
  console.log('\nMasalah:');
  for (const problem of problems) console.log(`- ${problem}`);
}
