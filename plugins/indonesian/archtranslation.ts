import { load } from 'cheerio';
import { fetchApi, fetchViaWebview } from '@libs/fetch';
import { sanitizeContent } from '@libs/sanitize';
import { Plugin } from '@/types/plugin';
import { NovelStatus } from '@libs/novelStatus';
import { Filters, FilterTypes } from '@libs/filterInputs';
import {
  PluginError,
  assertNoChallenge,
  checkResponse,
  createPluginError,
  isChallengeHtml,
  type PluginErrorCode,
} from '@libs/pluginError';

const SITE = 'https://archtranslation.com';

type ApiNovel = {
  id: string;
  slug: string;
  title: string;
  author?: string;
  artist?: string;
  synopsis?: string;
  coverImage?: string;
  status?: string;
  storyStatus?: string;
  releaseYear?: string;
  country?: string;
  format?: string;
  rating?: number;
  genres?: string[];
  isAdult?: boolean;
  volumes?: ApiVolume[];
};

type ApiVolume = {
  volumeName?: string;
  chapters?: ApiChapter[];
};

type ApiChapter = {
  id: string;
  slug: string;
  title?: string;
  subTitle?: string;
  chapterNumber?: string;
  sort?: number;
  releaseDate?: string;
  isFree?: boolean;
};

// Cloudflare treats the app's default WebView UA more harshly than a
// regular Chrome Android UA, so the hidden WebView presents the latter.
const WEBVIEW_USER_AGENT =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

const PAGE_SIZE = 24;

// Pages embed data in React Server Component flight chunks:
// self.__next_f.push([1,"..."]) where the string is JSON-escaped.
const decodeFlight = (html: string): string => {
  let flight = '';
  const re = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) {
    try {
      flight += JSON.parse(match[1]) as string;
    } catch {
      // ignore malformed chunk
    }
  }
  return flight;
};

const extractFlightJson = <T>(
  flight: string,
  key: string,
  open: '[' | '{',
): T | undefined => {
  const marker = `"${key}":${open}`;
  const start = flight.indexOf(marker);
  if (start < 0) return undefined;
  const from = start + marker.length - 1;
  const close = open === '[' ? ']' : '}';
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = from; i < flight.length; i++) {
    const ch = flight[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === open) {
      depth++;
    } else if (ch === close && --depth === 0) {
      try {
        return JSON.parse(flight.slice(from, i + 1)) as T;
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
};

class ArchivesNovelPlugin implements Plugin.PluginBase {
  id = 'archtranslation';
  name = 'Archives Novel';
  icon = 'src/id/archtranslation/icon.png?v=4';
  site = `${SITE}/`;
  version = '1.0.4';

  private catalogCache?: Promise<ApiNovel[]>;

  private async fetchHtml(
    url: string,
    options?: { search?: boolean; notFoundCode?: PluginErrorCode },
  ): Promise<string> {
    try {
      const result = await fetchApi(url, {
        // Chapter pages return 406 when Sec-Fetch-Mode is cors.
        mode: 'no-cors',
        headers: {
          Accept:
            'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'id-ID,id;q=0.9,en;q=0.8',
          'Sec-Fetch-Mode': 'no-cors',
        },
      });
      const body = await result.text();
      assertNoChallenge(body, url, result.url);
      checkResponse(result, options);
      return body;
    } catch (error) {
      const code = (error as { code?: PluginErrorCode }).code;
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

  /**
   * The hidden WebView never completes an interactive challenge on its own;
   * once the user passes it once, the app shares those cookies with fetchApi.
   */
  private async fetchViaWebview(url: string): Promise<string | undefined> {
    try {
      const result = await fetchViaWebview(url, {
        waitForSelector:
          'body, .post-title, .novel-detail, .chapter-reader-body, #chapter-content, article',
        timeoutMs: 45000,
        settleMs: 2500,
        userAgent: WEBVIEW_USER_AGENT,
      });
      if (result.html && !isChallengeHtml(result.html)) return result.html;
      return undefined;
    } catch {
      return undefined;
    }
  }

  private getCatalog(): Promise<ApiNovel[]> {
    if (!this.catalogCache) {
      const url = `${SITE}/browse`;
      this.catalogCache = this.fetchHtml(url)
        .then(html => {
          const novels = extractFlightJson<ApiNovel[]>(
            decodeFlight(html),
            'novels',
            '[',
          );
          if (!novels?.length) {
            throw createPluginError(PluginError.InvalidResponse, { url });
          }
          return novels;
        })
        .catch(error => {
          this.catalogCache = undefined;
          throw error;
        });
    }
    return this.catalogCache;
  }

  private coverUrl(novel: ApiNovel): string | undefined {
    if (!novel.coverImage) return undefined;
    return novel.coverImage.startsWith('/')
      ? SITE + novel.coverImage
      : novel.coverImage;
  }

  private toItem(novel: ApiNovel): Plugin.NovelItem {
    return {
      name: novel.title,
      cover: this.coverUrl(novel),
      path: `novel/${novel.slug}`,
    };
  }

  private statusOf(novel: ApiNovel): string {
    const status = (novel.storyStatus || novel.status || '').toLowerCase();
    if (status.includes('ongoing')) return NovelStatus.Ongoing;
    if (status.includes('completed') || status.includes('tamat'))
      return NovelStatus.Completed;
    if (status.includes('hiatus')) return NovelStatus.OnHiatus;
    if (status.includes('cancel') || status.includes('dropped'))
      return NovelStatus.Cancelled;
    return NovelStatus.Unknown;
  }

  async popularNovels(
    pageNo: number,
    {
      filters,
      showLatestNovels,
    }: Plugin.PopularNovelsOptions<typeof this.filters>,
  ): Promise<Plugin.NovelItem[]> {
    const page = Math.max(1, pageNo || 1);
    const novels = await this.getCatalog();

    const genre = (filters?.genre?.value || '').toLowerCase();
    const status = filters?.status?.value || '';
    const country = filters?.country?.value || '';
    const sort = showLatestNovels ? '' : filters?.sort?.value || '';

    let list = novels.filter(novel => {
      if (
        genre &&
        !(novel.genres || []).some(g => g.toLowerCase().includes(genre))
      )
        return false;
      if (status && this.statusOf(novel) !== status) return false;
      if (country && novel.country !== country) return false;
      return true;
    });

    if (sort === 'az') {
      list = [...list].sort((a, b) => a.title.localeCompare(b.title));
    } else if (sort === 'rating') {
      list = [...list].sort((a, b) => (b.rating || 0) - (a.rating || 0));
    }

    const start = (page - 1) * PAGE_SIZE;
    return list
      .slice(start, start + PAGE_SIZE)
      .map(novel => this.toItem(novel));
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const slug = novelPath.replace(/^novel\//, '').replace(/\/+$/, '');
    const url = `${SITE}/novel/${slug}`;
    const html = await this.fetchHtml(url, {
      notFoundCode: PluginError.NotFound,
    });
    const flight = decodeFlight(html);
    const novel = extractFlightJson<ApiNovel>(flight, 'novel', '{');
    if (!novel) {
      throw createPluginError(PluginError.InvalidResponse, { url });
    }
    if (!novel.synopsis) {
      novel.synopsis = load(html)('meta[name="description"]')
        .attr('content')
        ?.trim();
    }
    const volumes =
      extractFlightJson<ApiVolume[]>(flight, 'volumes', '[') || [];

    const chapters: Plugin.ChapterItem[] = [];
    for (const volume of volumes) {
      for (const chapter of volume.chapters || []) {
        chapters.push({
          name:
            (volume.volumeName ? `${volume.volumeName} — ` : '') +
            (chapter.title || chapter.chapterNumber || chapter.slug),
          path: `novel/${novel.slug}/chapter/${chapter.slug}`,
          chapterNumber: chapter.sort,
          releaseTime: chapter.releaseDate || undefined,
        });
      }
    }

    return {
      path: `novel/${novel.slug}`,
      name: novel.title,
      cover: this.coverUrl(novel),
      author: novel.author || undefined,
      artist: novel.artist || undefined,
      summary: novel.synopsis || undefined,
      genres: (novel.genres || []).join(', ') || undefined,
      status: this.statusOf(novel),
      rating:
        typeof novel.rating === 'number' && novel.rating > 0
          ? novel.rating
          : undefined,
      info: [
        { label: 'Asal', value: novel.country || '' },
        { label: 'Format', value: novel.format || '' },
        { label: 'Rilis', value: novel.releaseYear || '' },
      ].filter(item => Boolean(item.value)),
      chapters,
    };
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const match = chapterPath.match(/^novel\/([^/]+)\/chapter\/([^/]+)\/?$/);
    if (!match) {
      throw createPluginError(PluginError.InvalidResponse, {
        url: chapterPath,
      });
    }
    const [, novelSlug, chapterSlug] = match;
    const url = `${SITE}/novel/${novelSlug}/chapter/${chapterSlug}`;
    const html = await this.fetchHtml(url, {
      notFoundCode: PluginError.NotFound,
    });
    const $ = load(html);
    const content = $('.chapter-reader-body').first();
    if (!content.length) {
      throw createPluginError(PluginError.EmptyContent, { url });
    }
    const chapterText = sanitizeContent($, content, { baseUrl: SITE });
    if (!chapterText) {
      throw createPluginError(PluginError.EmptyContent, { url });
    }
    return chapterText;
  }

  async searchNovels(
    searchTerm: string,
    pageNo: number,
  ): Promise<Plugin.NovelItem[]> {
    const page = Math.max(1, pageNo || 1);
    const novels = await this.getCatalog();
    const term = searchTerm.toLowerCase();

    const list = novels.filter(
      novel =>
        novel.title.toLowerCase().includes(term) ||
        (novel.synopsis || '').toLowerCase().includes(term) ||
        (novel.author || '').toLowerCase().includes(term),
    );

    const start = (page - 1) * PAGE_SIZE;
    return list
      .slice(start, start + PAGE_SIZE)
      .map(novel => this.toItem(novel));
  }

  resolveUrl = (path: string): string => {
    if (path.startsWith('http')) return path;
    return `${SITE}/${path.replace(/^\/+/, '')}`;
  };

  filters = {
    sort: {
      label: 'Urutkan',
      value: '',
      type: FilterTypes.Picker,
      options: [
        { label: 'Terbaru', value: '' },
        { label: 'A-Z', value: 'az' },
        { label: 'Rating Tertinggi', value: 'rating' },
      ],
    },
    genre: {
      label: 'Genre',
      value: '',
      type: FilterTypes.TextInput,
    },
    status: {
      label: 'Status',
      value: '',
      type: FilterTypes.Picker,
      options: [
        { label: 'Semua', value: '' },
        { label: 'Ongoing', value: NovelStatus.Ongoing },
        { label: 'Completed', value: NovelStatus.Completed },
        { label: 'On Hiatus', value: NovelStatus.OnHiatus },
        { label: 'Cancelled', value: NovelStatus.Cancelled },
      ],
    },
    country: {
      label: 'Asal',
      value: '',
      type: FilterTypes.Picker,
      options: [
        { label: 'Semua', value: '' },
        { label: 'Jepang', value: 'JP' },
        { label: 'Korea', value: 'KR' },
        { label: 'China', value: 'CN' },
        { label: 'Indonesia', value: 'ID' },
      ],
    },
  } satisfies Filters;
}

export default new ArchivesNovelPlugin();
