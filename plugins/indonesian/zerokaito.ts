import { load as parseHTML } from 'cheerio';
import { fetchApi } from '@libs/fetch';
import { sanitizeContent } from '@libs/sanitize';
import { Plugin } from '@/types/plugin';
import { NovelStatus } from '@libs/novelStatus';
import {
  assertNoChallenge,
  checkResponse,
  createPluginError,
  PluginError,
} from '@libs/pluginError';

const SITE = 'https://zerokaito.blogspot.com';
const PAGE_SIZE = 150;

const collapse = (text: string) => text.replace(/\s+/g, ' ').trim();

// Feed thumbnails are 72px; Blogger serves a bigger rendition of the same file.
const hdCover = (url?: string) =>
  url ? url.replace(/\/(?:s|w)\d+(?:-[^/]*)?\/([^/]+)$/, '/s640/$1') : '';

type FeedEntry = {
  title: { $t: string };
  published?: { $t: string };
  link: Array<{ rel: string; href: string }>;
  category?: Array<{ term: string }>;
  media$thumbnail?: { url: string };
};

type FeedJson = {
  feed?: {
    entry?: FeedEntry[];
    'openSearch$totalResults'?: { $t: string | number };
  };
};

const entryPath = (entry: FeedEntry): string =>
  (entry.link.find(l => l.rel === 'alternate')?.href || '').replace(SITE, '');

const entryLabel = (entry: FeedEntry): string =>
  (entry.category || [])[0]?.term || '';

const toDate = (text?: string): string | undefined => {
  if (!text) return undefined;
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return undefined;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

class ZeroKaitoPlugin implements Plugin.PluginBase {
  id = 'zerokaito.blogspot.com';
  name = 'Kaito Novel';
  // Query keeps the icon URL stable per artwork: the app caches bitmaps by URL.
  icon = 'src/id/zerokaito/icon.png?v=4';
  site = SITE;
  version = '1.0.3';

  private async fetchFeed(url: string, isSearch = false): Promise<FeedEntry[]> {
    const res = await fetchApi(url);
    checkResponse(res, { search: isSearch });
    const text = await res.text();
    assertNoChallenge(text);
    let json: FeedJson;
    try {
      json = JSON.parse(text) as FeedJson;
    } catch {
      throw createPluginError(PluginError.InvalidResponse, { url });
    }
    return json.feed?.entry || [];
  }

  private seriesItems(entries: FeedEntry[]): Plugin.NovelItem[] {
    const seen = new Set<string>();
    const items: Plugin.NovelItem[] = [];
    for (const entry of entries) {
      const label = entryLabel(entry);
      if (!label || seen.has(label)) continue;
      seen.add(label);
      items.push({
        name: label,
        path: entryPath(entry),
        cover: hdCover(entry.media$thumbnail?.url),
      });
    }
    return items;
  }

  private feedUrl(params: string): string {
    return `${SITE}/feeds/posts/default?${params}`;
  }

  async popularNovels(
    pageNo: number,
    _options: Plugin.PopularNovelsOptions,
  ): Promise<Plugin.NovelItem[]> {
    const start = (pageNo - 1) * PAGE_SIZE + 1;
    const entries = await this.fetchFeed(
      this.feedUrl(
        `alt=json&max-results=${PAGE_SIZE}&start-index=${start}` +
          `&fields=entry(title,link,category,published,media$thumbnail)`,
      ),
    );
    return this.seriesItems(entries);
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const url = this.resolveUrl(novelPath);
    const res = await fetchApi(url);
    checkResponse(res);
    const body = await res.text();
    assertNoChallenge(body);
    const $ = parseHTML(body);

    const title =
      $('h1.entry-title').first().text().trim() ||
      $('title').first().text().trim() ||
      'Tanpa Judul';

    // Posts carry no label widget; resolve the series label from the feed
    // entry matching this post's URL.
    const byTitle = await this.fetchFeed(
      this.feedUrl(
        `q=${encodeURIComponent(title)}&alt=json&max-results=30` +
          `&fields=entry(title,link,category,published,media$thumbnail)`,
      ),
      true,
    ).catch(() => [] as FeedEntry[]);
    const cleanPath = novelPath.split('?')[0];
    const self = byTitle.find(e => entryPath(e) === cleanPath) || byTitle[0];
    const label = self ? entryLabel(self) : '';
    if (!label) {
      throw createPluginError(PluginError.NovelNotFound, { url });
    }

    // All chapters of the series, oldest first.
    const all: FeedEntry[] = [];
    for (let start = 1; start <= PAGE_SIZE * 20; start += PAGE_SIZE) {
      const entries = await this.fetchFeed(
        `${SITE}/feeds/posts/default/-/${encodeURIComponent(label)}` +
          `?alt=json&max-results=${PAGE_SIZE}&start-index=${start}` +
          `&fields=entry(title,link,category,published,media$thumbnail)`,
      );
      all.push(...entries);
      if (entries.length < PAGE_SIZE) break;
    }

    const seenPaths = new Set<string>();
    const chapters: Plugin.ChapterItem[] = [...all]
      .reverse()
      .filter(entry => {
        const path = entryPath(entry);
        if (!path || seenPaths.has(path)) return false;
        seenPaths.add(path);
        return true;
      })
      .map(entry => {
        const name = collapse(entry.title.$t);
        const num =
          name.match(/chapter\s*(\d+)/i)?.[1] ||
          entryPath(entry).match(/chapter-(\d+)/i)?.[1];
        return {
          name,
          path: entryPath(entry),
          chapterNumber: num ? parseInt(num, 10) : undefined,
          releaseTime: toDate(entry.published?.$t),
        };
      });

    const cover =
      hdCover(all[0]?.media$thumbnail?.url) ||
      $('img').first().attr('src') ||
      '';

    return {
      name: label,
      path: novelPath,
      cover,
      status: NovelStatus.Ongoing,
      chapters,
    };
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const url = this.resolveUrl(chapterPath);
    const res = await fetchApi(url);
    checkResponse(res);
    const body = await res.text();
    assertNoChallenge(body);
    const $ = parseHTML(body);
    const content = $('.post-body.entry-content').first();
    if (!content.length) {
      throw createPluginError(PluginError.ChapterNotFound, { url });
    }
    const html = sanitizeContent($, content, {
      baseUrl: url,
      remove: 'ins.adsbygoogle, .adsbygoogle',
    });
    if (!html) {
      throw createPluginError(PluginError.EmptyContent, { url });
    }
    return html;
  }

  async searchNovels(
    searchTerm: string,
    pageNo: number,
  ): Promise<Plugin.NovelItem[]> {
    const start = (pageNo - 1) * PAGE_SIZE + 1;
    const entries = await this.fetchFeed(
      this.feedUrl(
        `q=${encodeURIComponent(searchTerm.trim())}&alt=json` +
          `&max-results=${PAGE_SIZE}&start-index=${start}` +
          `&fields=entry(title,link,category,published,media$thumbnail)`,
      ),
      true,
    );
    return this.seriesItems(entries);
  }

  resolveUrl = (path: string, _isNovel?: boolean): string => {
    if (path.startsWith('http')) return path;
    return `${SITE}${path.startsWith('/') ? '' : '/'}${path}`;
  };
}

export default new ZeroKaitoPlugin();
