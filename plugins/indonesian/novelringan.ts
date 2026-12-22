import { CheerioAPI, load as parseHTML } from 'cheerio';
import * as fetchLib from '@libs/fetch';
import { sanitizeContent } from '@libs/sanitize';
import { Plugin } from '@/types/plugin';
import { Filters, FilterTypes } from '@libs/filterInputs';
import { NovelStatus } from '@libs/novelStatus';
import {
  PluginError,
  assertNoChallenge,
  checkResponse,
  createPluginError,
  type PluginErrorCode,
} from '@libs/pluginError';

const { fetchApi } = fetchLib;

const base64Chars =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const decodeBase64Utf8 = (input: string): string => {
  const clean = input.replace(/=+$/, '');
  let bits = 0;
  let bitCount = 0;
  let escaped = '';
  for (let i = 0; i < clean.length; i++) {
    const index = base64Chars.indexOf(clean.charAt(i));
    if (index < 0) continue;
    bits = (bits << 6) | index;
    bitCount += 6;
    if (bitCount >= 8) {
      bitCount -= 8;
      const byte = (bits >> bitCount) & 0xff;
      escaped += '%' + ('0' + byte.toString(16)).slice(-2);
    }
  }
  try {
    return decodeURIComponent(escaped);
  } catch {
    return '';
  }
};

const encodeBase64 = (bytes: Uint8Array): string => {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    out += base64Chars[a >> 2];
    out += base64Chars[((a & 3) << 4) | ((b ?? 0) >> 4)];
    out +=
      b === undefined ? '=' : base64Chars[((b & 15) << 2) | ((c ?? 0) >> 6)];
    out += c === undefined ? '=' : base64Chars[c & 63];
  }
  return out;
};

// EXIF Orientation value: 4 mirrors vertically, 2 mirrors horizontally.
const exifSegment = (orientation: number): number[] => {
  const tiff = [
    0x49,
    0x49,
    0x2a,
    0x00,
    0x08,
    0x00,
    0x00,
    0x00, // little-endian TIFF header
    0x01,
    0x00, // one IFD entry
    0x12,
    0x01,
    0x03,
    0x00,
    0x01,
    0x00,
    0x00,
    0x00, // Orientation, SHORT, 1
    orientation,
    0x00,
    0x00,
    0x00, // value
    0x00,
    0x00,
    0x00,
    0x00, // no next IFD
  ];
  const length = 2 + 6 + tiff.length;
  return [
    0xff,
    0xe1,
    length >> 8,
    length & 0xff,
    0x45,
    0x78,
    0x69,
    0x66,
    0x00,
    0x00, // "Exif\0\0"
    ...tiff,
  ];
};

/**
 * The site stores `flip-`/`flop-` uploads mirrored and undoes it with CSS,
 * which the app's cover image never sees. The CSS rule it does use
 * (`rotate(180deg)`) is itself wrong: the files are mirrored vertically, not
 * rotated. The proxy that used to help (wsrv.nl) is refused by the origin
 * (403), so the fix is handed to the app's image decoder through an EXIF
 * Orientation tag.
 */
const rotatedDataUri = async (
  url: string,
  orientation: number,
): Promise<string | undefined> => {
  try {
    const res = await fetchApi(url);
    if (!res.ok) return undefined;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined;
    const segment = exifSegment(orientation);
    const out = new Uint8Array(bytes.length + segment.length);
    out.set(bytes.subarray(0, 2));
    out.set(segment, 2);
    out.set(bytes.subarray(2), 2 + segment.length);
    return `data:image/jpeg;base64,${encodeBase64(out)}`;
  } catch {
    return undefined;
  }
};

const SITE = 'https://novelringan.com/';

const MONTHS: Record<string, string> = {
  jan: '01',
  feb: '02',
  mar: '03',
  apr: '04',
  mei: '05',
  jun: '06',
  jul: '07',
  agu: '08',
  sep: '09',
  okt: '10',
  nov: '11',
  des: '12',
};

const parseChapterDate = (value?: string): string | undefined => {
  const match = value?.trim().match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/);
  if (!match) return undefined;
  const month = MONTHS[match[2].slice(0, 3).toLowerCase()];
  return month
    ? `${match[3]}-${month}-${match[1].padStart(2, '0')}`
    : undefined;
};

type ChapterEntry = [slug: string, title: string, date?: string];

class NovelRingan implements Plugin.PluginBase {
  id = 'novelringan.com';
  name = 'NovelRingan';
  icon = 'src/id/novelringan/icon.png?v=4';
  site = SITE;
  version = '1.1.13';

  private async resolveCover(
    rawCover?: string,
    src?: string,
  ): Promise<string | undefined> {
    const clean = rawCover?.trim();
    if (!clean) {
      // A card without a cover attribute only has the placeholder in `src`.
      if (src && !/cover-placeholder|i\d\.wp\.com|image-placeholder/i.test(src))
        return src;
      return undefined;
    }

    let url: string;
    if (/^https?:\/\//i.test(clean)) {
      url = clean;
    } else if (clean.startsWith('/')) {
      url = `${SITE.replace(/\/$/, '')}${clean}`;
    } else {
      url = `${SITE}wp-content/uploads/${clean.replace(/^\/+/, '')}`;
    }

    if (/(^|\/)flip-/.test(clean)) {
      return (await rotatedDataUri(url, 4)) || url;
    }
    if (/(^|\/)flop-/.test(clean)) {
      return (await rotatedDataUri(url, 2)) || url;
    }
    return url;
  }

  private statusOf(value: string): string {
    const status = value.toLowerCase();
    if (status.includes('ongoing')) return NovelStatus.Ongoing;
    if (status.includes('completed')) return NovelStatus.Completed;
    if (status.includes('hiatus')) return NovelStatus.OnHiatus;
    if (status.includes('cancel') || status.includes('dropped')) {
      return NovelStatus.Cancelled;
    }
    return NovelStatus.Unknown;
  }

  private async fetchHtml(
    url: string,
    options?: { search?: boolean; notFoundCode?: PluginErrorCode },
  ): Promise<string> {
    let retried = false;

    for (;;) {
      try {
        const result = await fetchApi(url);
        const body = await result.text();
        assertNoChallenge(body, url, result.url);
        checkResponse(result, options);
        return body;
      } catch (error) {
        const code = (error as { code?: PluginErrorCode }).code;
        const status = (error as { status?: number }).status;

        // The site intermittently answers 429/5xx under load.
        const transient =
          code === PluginError.RateLimited ||
          (status !== undefined && status >= 500);
        if (!retried && transient) {
          retried = true;
          await new Promise(resolve => setTimeout(resolve, 1200));
          continue;
        }

        // Cloudflare keeps the page behind an interactive check; only the
        // app's WebView can pass it, and it shares the cookies afterwards.
        // A challenge page surfaces as Captcha, a hard 403 as Cloudflare.
        if (code === PluginError.Captcha || code === PluginError.Cloudflare) {
          const html = await this.fetchViaWebview(url);
          if (html) {
            assertNoChallenge(html, url, url);
            return html;
          }
        }

        throw error;
      }
    }
  }

  /**
   * ponytail: the WebView never completes an interactive challenge on its own;
   * once the user passed it once, the app shares those cookies with fetchApi.
   */
  private async fetchViaWebview(url: string): Promise<string | undefined> {
    const viaWebview = (
      fetchLib as {
        fetchViaWebview?: (
          url: string,
          options?: {
            waitForSelector?: string;
            timeoutMs?: number;
            settleMs?: number;
          },
        ) => Promise<{ ok: boolean; html: string }>;
      }
    ).fetchViaWebview;
    if (typeof viaWebview !== 'function') return undefined;

    try {
      const result = await viaWebview(url, {
        waitForSelector: 'main, article',
        timeoutMs: 20000,
        settleMs: 1500,
      });
      return result.ok && result.html ? result.html : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Paths stored by older plugin versions can be absolute or miss the
   * `series/` prefix; normalise both before requesting.
   */
  private normalizePath(path: string): string {
    return path.replace(/^https?:\/\/[^/]+/i, '').replace(/^\/+/, '');
  }

  async parseNovels(loadedCheerio: CheerioAPI): Promise<Plugin.NovelItem[]> {
    const items: {
      name: string;
      path: string;
      cover?: string;
      src?: string;
    }[] = [];

    loadedCheerio('ol.series-list > li, ol.latest-grid > li.series-card').each(
      (_, ele) => {
        const card = loadedCheerio(ele);
        const link = card.find('strong.list-title a, h2 a').first();
        const href = link.attr('href');
        if (!href) return;

        const name = link.text().trim() || link.attr('title')?.trim() || '';
        const img = card.find('img.list-cover, img.cover-img, img').first();

        items.push({
          name,
          path: href.replace(/^https?:\/\/[^/]+/i, '').replace(/^\/+/, ''),
          cover: img.attr('data-cover') || img.attr('data-sxrx'),
          src: img.attr('src'),
        });
      },
    );

    return Promise.all(
      items.map(async item => ({
        name: item.name,
        path: item.path,
        cover: await this.resolveCover(item.cover, item.src),
      })),
    );
  }

  async popularNovels(
    page: number,
    {
      filters,
      showLatestNovels,
    }: Plugin.PopularNovelsOptions<typeof this.filters>,
  ): Promise<Plugin.NovelItem[]> {
    const sort = showLatestNovels ? 'update' : filters?.sort?.value || 'update';
    const hasCustomFilters =
      Boolean(filters?.status?.value) ||
      Boolean(filters?.type?.value?.length) ||
      Boolean(filters?.genre?.value?.length);

    let link: string;
    if (!hasCustomFilters && sort === 'update') {
      // The homepage is the "Update terbaru" feed.
      link = page <= 1 ? this.site : `${this.site}page/${page}/`;
    } else if (!hasCustomFilters && sort === 'latest') {
      link =
        page <= 1 ? `${this.site}series/` : `${this.site}series/page/${page}/`;
    } else {
      const base =
        page <= 1
          ? `${this.site}advanced-search/`
          : `${this.site}advanced-search/page/${page}/`;
      const params = new URLSearchParams();
      params.set('title', '');
      params.set('status', filters?.status?.value || '');
      params.set('order', sort || 'update');
      for (const value of filters?.type?.value || []) {
        params.append('type[]', value);
      }
      for (const value of filters?.genre?.value || []) {
        params.append('genre[]', value);
      }
      link = `${base}?${params.toString()}`;
    }

    const body = await this.fetchHtml(link);
    const loadedCheerio = parseHTML(body);
    return this.parseNovels(loadedCheerio);
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    let path = this.normalizePath(novelPath);
    const slug = path.replace(/\/+$/, '').split('/').pop() || '';

    let body: string;
    try {
      body = await this.fetchHtml(this.site + path, {
        notFoundCode: PluginError.NovelNotFound,
      });
    } catch (error) {
      // Old saved entries may point at the bare slug instead of `series/<slug>/`.
      const fallback = slug ? `series/${slug}/` : '';
      if (
        (error as { code?: PluginErrorCode }).code !==
          PluginError.NovelNotFound ||
        !fallback ||
        fallback === path
      ) {
        throw error;
      }
      path = fallback;
      body = await this.fetchHtml(this.site + path, {
        notFoundCode: PluginError.NovelNotFound,
      });
    }

    const loadedCheerio = parseHTML(body);

    const head = loadedCheerio('article.series-head');
    const novel: Plugin.SourceNovel = {
      path,
      name:
        head.find('.series-info h1, h1').first().text().trim() ||
        loadedCheerio('h1').first().text().trim() ||
        'Untitled',
      summary: loadedCheerio('.synopsis').first().text().trim(),
      genres:
        loadedCheerio('.tags a')
          .map((_, el) => loadedCheerio(el).text().trim())
          .get()
          .filter(Boolean)
          .join(', ') || undefined,
      chapters: [],
    };

    const status = loadedCheerio('.series-kind').first().text().trim();
    if (status) novel.status = this.statusOf(status);

    const coverImg = loadedCheerio('img.cover-img').first();
    novel.cover = await this.resolveCover(
      coverImg.attr('data-cover') || coverImg.attr('data-sxrx'),
      coverImg.attr('src'),
    );

    loadedCheerio('.series-facts div').each((_, el) => {
      const fact = loadedCheerio(el);
      const label = fact.find('dt').text().trim().toLowerCase();
      const value = fact.find('dd').text().trim();
      if (!value) return;
      if (label.includes('penulis')) {
        novel.author = value;
      } else if (label.includes('artis')) {
        novel.artist = value;
      } else if (label.includes('judul asli')) {
        novel.info = [...(novel.info || []), { label: 'Judul Asli', value }];
      } else if (label.includes('bahasa asli')) {
        novel.info = [...(novel.info || []), { label: 'Bahasa Asli', value }];
      } else if (label.includes('tahun rilis')) {
        novel.info = [...(novel.info || []), { label: 'Rilis', value }];
      }
    });

    loadedCheerio('.series-stats div').each((_, el) => {
      const stat = loadedCheerio(el);
      const label = stat.find('dt').text().trim().toLowerCase();
      if (label !== 'skor') return;
      const score = parseFloat(stat.find('dd').text());
      if (Number.isFinite(score) && score > 0) {
        novel.rating = Math.min(5, score / 2);
      }
    });

    novel.chapters = await this.fetchChapters(slug);

    return novel;
  }

  private async fetchChapters(slug: string): Promise<Plugin.ChapterItem[]> {
    const url = `${this.site}series/${encodeURIComponent(slug)}/chapters/`;
    const body = await this.fetchHtml(url, {
      notFoundCode: PluginError.NovelNotFound,
    });

    try {
      const data = JSON.parse(body) as { chapters?: ChapterEntry[] };
      if (Array.isArray(data.chapters)) {
        return data.chapters
          .map(([chapterSlug, title, date]) => ({
            name: title || chapterSlug,
            path: `${chapterSlug}/`,
            releaseTime: parseChapterDate(date),
          }))
          .reverse();
      }
    } catch {
      // Fall through to the server-rendered chapter list.
    }

    const loadedCheerio = parseHTML(body);
    const chapters: Plugin.ChapterItem[] = [];
    loadedCheerio('.chapter-grid li a[href]').each((_, el) => {
      const link = loadedCheerio(el);
      const href = link.attr('href');
      if (!href) return;
      chapters.push({
        name: link.find('strong').text().trim() || link.text().trim(),
        path: href.replace(/^https?:\/\/[^/]+/i, '').replace(/^\/+/, ''),
        releaseTime: link.find('time').attr('datetime')?.slice(0, 10),
      });
    });

    return chapters.reverse();
  }

  // NovelRingan never paginates its chapter list; LNReader still calls
  // parsePage for novels stored in the DB with zero chapters. Returning the
  // full list here lets the app open those (mostly chapter-less) novels
  // instead of failing with "Unable to load novel".
  async parsePage(novelPath: string, page: string): Promise<Plugin.SourcePage> {
    if (page === '1') {
      return { chapters: (await this.parseNovel(novelPath)).chapters ?? [] };
    }
    return { chapters: [] };
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const url = this.site + this.normalizePath(chapterPath);
    const body = await this.fetchHtml(url, {
      notFoundCode: PluginError.ChapterNotFound,
    });

    const loadedCheerio = parseHTML(body);

    const content = loadedCheerio('.reader-body').length
      ? loadedCheerio('.reader-body')
      : loadedCheerio('#nr-nv-content').length
        ? loadedCheerio('#nr-nv-content')
        : loadedCheerio('.entry-content');

    content
      .find('.ad-body, div[style*="display:none"], .nrln, script, ins, iframe')
      .remove();

    // The site hides some words in base64 `data-t` attributes and paints them
    // with CSS; put the decoded text back inline.
    content.find('.nr-shadow').each((i, el) => {
      const encoded = loadedCheerio(el).attr('data-t');
      loadedCheerio(el).replaceWith(encoded ? decodeBase64Utf8(encoded) : '');
    });

    const chapterText = sanitizeContent(loadedCheerio, content, {
      baseUrl: url,
      remove: '.ad-body, .nrln',
    });
    if (!chapterText) {
      throw createPluginError(PluginError.EmptyContent, { url });
    }

    return chapterText;
  }

  async searchNovels(
    searchTerm: string,
    page: number,
  ): Promise<Plugin.NovelItem[]> {
    const params = new URLSearchParams({ s: searchTerm });
    if (page > 1) params.set('paged', String(page));
    const url = `${this.site}?${params.toString()}`;

    const body = await this.fetchHtml(url, { search: true });

    const loadedCheerio = parseHTML(body);
    return this.parseNovels(loadedCheerio);
  }

  filters = {
    status: {
      value: '',
      label: 'Status',
      options: [
        { label: 'All', value: '' },
        { label: 'Ongoing', value: 'Ongoing' },
        { label: 'Completed', value: 'Completed' },
      ],
      type: FilterTypes.Picker,
    },
    sort: {
      value: 'update',
      label: 'Urutkan',
      options: [
        { label: 'A-Z', value: 'title' },
        { label: 'Z-A', value: 'titlereverse' },
        { label: 'Terbarui', value: 'update' },
        { label: 'Ditambahkan', value: 'latest' },
        { label: 'Terpopuler', value: 'popular' },
      ],
      type: FilterTypes.Picker,
    },
    type: {
      value: [],
      label: 'Tipe',
      options: [
        { label: 'Chinese Novel', value: 'chinese-novel' },
        { label: 'Filipino Novel', value: 'filipino-novel' },
        { label: 'Indonesia Novel', value: 'indonesia-novel' },
        { label: 'Korean Novel', value: 'korean-novel' },
        { label: 'Light Novel', value: 'light-novel' },
        { label: 'Light Novel (CN)', value: 'light-novel-cn' },
        { label: 'Light Novel (JP)', value: 'light-novel-jp' },
        { label: 'Light Novel (KR)', value: 'light-novel-kr' },
        { label: 'Malaysian Novel', value: 'malaysian-novel' },
        { label: 'Published Novel (CN)', value: 'published-novel-cn' },
        { label: 'Published Novel (JP)', value: 'published-novel-jp' },
        { label: 'Published Novel (KR)', value: 'published-novel-kr' },
        { label: 'Published Novel (TH)', value: 'published-novel-th' },
        { label: 'Thai Novel', value: 'thai-novel' },
        { label: 'Vietnamese Novel', value: 'vietnamese-novel' },
        { label: 'Web Novel', value: 'web-novel' },
      ],
      type: FilterTypes.CheckboxGroup,
    },
    genre: {
      value: [],
      label: 'Genres',
      options: [
        { label: 'Action', value: 'action' },
        { label: 'Adult', value: 'adult' },
        { label: 'Adventure', value: 'adventure' },
        { label: 'Anime & comics', value: 'anime-comics' },
        { label: 'Celebrity', value: 'celebrity' },
        { label: 'Comedy', value: 'comedy' },
        { label: 'Drama', value: 'drama' },
        { label: 'Eastern', value: 'eastern' },
        { label: 'Ecchi', value: 'ecchi' },
        { label: 'Fan-fiction', value: 'fan-fiction' },
        { label: 'Fantasy', value: 'fantasy' },
        { label: 'Game', value: 'game' },
        { label: 'Gender Bender', value: 'gender-bender' },
        { label: 'Harem', value: 'harem' },
        { label: 'Historical', value: 'historical' },
        { label: 'Horror', value: 'horror' },
        { label: 'Isekai', value: 'isekai' },
        { label: 'Josei', value: 'josei' },
        { label: 'Lgbt+', value: 'lgbt' },
        { label: 'LitRPG', value: 'litrpg' },
        { label: 'Magic', value: 'magic' },
        { label: 'Magical Realism', value: 'magical-realism' },
        { label: 'Martial Arts', value: 'martial-arts' },
        { label: 'Mature', value: 'mature' },
        { label: 'Mecha', value: 'mecha' },
        { label: 'Military', value: 'military' },
        { label: 'Mystery', value: 'mystery' },
        { label: 'Other', value: 'other' },
        { label: 'Psychological', value: 'psychological' },
        { label: 'Redsunworld', value: 'redsunworld' },
        { label: 'Reincarnation', value: 'reincarnation' },
        { label: 'Romance', value: 'romance' },
        { label: 'School Life', value: 'school-life' },
        { label: 'Sci-fi', value: 'sci-fi' },
        { label: 'Seinen', value: 'seinen' },
        { label: 'Shotacon', value: 'shotacon' },
        { label: 'Shoujo', value: 'shoujo' },
        { label: 'Shoujo Ai', value: 'shoujo-ai' },
        { label: 'Shounen', value: 'shounen' },
        { label: 'Shounen Ai', value: 'shounen-ai' },
        { label: 'Slice of Life', value: 'slice-of-life' },
        { label: 'Smut', value: 'smut' },
        { label: 'Sports', value: 'sports' },
        { label: 'Supernatural', value: 'supernatural' },
        { label: 'System', value: 'system' },
        { label: 'Tragedy', value: 'tragedy' },
        { label: 'Urban', value: 'urban' },
        { label: 'Wuxia', value: 'wuxia' },
        { label: 'Xianxia', value: 'xianxia' },
        { label: 'Xuanhuan', value: 'xuanhuan' },
        { label: 'Yaoi', value: 'yaoi' },
        { label: 'Yuri', value: 'yuri' },
      ],
      type: FilterTypes.CheckboxGroup,
    },
  } satisfies Filters;
}

export default new NovelRingan();
