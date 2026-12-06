import { load as parseHTML } from 'cheerio';
import { fetchApi } from '@libs/fetch';
import { sanitizeContent } from '@libs/sanitize';
import { Plugin } from '@/types/plugin';
import {
  PluginError,
  checkResponse,
  createPluginError,
} from '@libs/pluginError';

const SITE = 'https://www.novelterjemahanindo.com';
const FEED = `${SITE}/feeds/posts/summary?alt=json`;
// The default posts feed is capped at 20 entries per request.
const FEED_PAGE_SIZE = 20;
// A search feed (`q=…`) accepts up to ~150 entries per request; asking for
// more silently falls back to a smaller page. Page through in chunks of this
// size so long series are not cut off after the first few hundred posts.
const SEARCH_PAGE_SIZE = 150;

type FeedEntry = {
  title?: { $t?: string };
  published?: { $t?: string };
  summary?: { $t?: string };
  media$thumbnail?: { url?: string };
  link?: { rel?: string; href?: string; title?: string }[];
};

type FeedData = {
  feed?: { entry?: FeedEntry[] };
};

class NovelTerjemahanIndoPlugin implements Plugin.PluginBase {
  id = 'novelterjemahanindo';
  name = 'NovelTerjemahanIndo';
  icon = 'src/id/novelterjemahanindo/icon.png';
  site = `${SITE}/`;
  version = '1.0.1';

  private async fetchFeed(url: string): Promise<FeedEntry[]> {
    const res = await fetchApi(url);
    const text = await res.text();
    checkResponse(res, { search: true });
    try {
      const data = JSON.parse(text) as FeedData;
      return data.feed?.entry || [];
    } catch {
      throw createPluginError(PluginError.InvalidResponse, { url });
    }
  }

  // Post titles look like "Series ~ Bab 12", "Series Bab 21 - Bab 30",
  // "I'm Quadrillionaire Bab Lengkap" or "Update Bab 100 Gerald Crawford".
  private seriesName(title: string): string {
    return title
      .replace(/^Update\s*Bab\s*\d+\s*/i, '')
      .replace(/\s*~\s*Bab[\s\d\-–.]*.*$/i, '')
      .replace(/\s+Bab\s*(\d+(\s*[-–]\s*\d+)?|Lengkap)\b.*$/i, '')
      .replace(/\s+Update$/i, '')
      .trim();
  }

  private chapterNumberOf(title: string): number | undefined {
    const match = title.match(/Bab\s*(\d+)(?:\s*[-–]\s*\d+)?/i);
    return match ? parseInt(match[1], 10) : undefined;
  }

  private postUrl(entry: FeedEntry): string | undefined {
    const link = entry.link?.find(l => l.rel === 'alternate')?.href;
    if (!link) return undefined;
    return link.replace(/^https?:\/\/www\.novelterjemahanindo\.com/, '');
  }

  private coverOf(entry: FeedEntry): string | undefined {
    return entry.media$thumbnail?.url?.replace(/\/s72[^/]*\//, '/s400/');
  }

  private normalize(text: string): string {
    return text.toLowerCase().replace(/[^a-z0-9]+/g, '');
  }

  private async feedPages(
    url: string,
    maxPages = 100,
    pageSize = FEED_PAGE_SIZE,
  ): Promise<FeedEntry[]> {
    const entries: FeedEntry[] = [];
    for (let i = 0; i < maxPages; i++) {
      const start = i * pageSize + 1;
      const sep = url.includes('?') ? '&' : '?';
      const pageUrl = `${url}${sep}max-results=${pageSize}&start-index=${start}`;
      const page = await this.fetchFeed(pageUrl);
      entries.push(...page);
      if (page.length < pageSize) break;
    }
    return entries;
  }

  private async fetchCategories(): Promise<string[]> {
    const res = await fetchApi(`${FEED}&max-results=1`);
    const text = await res.text();
    checkResponse(res, { search: true });
    try {
      const data = JSON.parse(text) as {
        feed?: { category?: { term?: string }[] };
      };
      return (data.feed?.category || [])
        .map(category => category.term || '')
        .filter(Boolean);
    } catch {
      return [];
    }
  }

  async popularNovels(
    pageNo: number,
    _options: Plugin.PopularNovelsOptions,
  ): Promise<Plugin.NovelItem[]> {
    if (pageNo > 1) return [];

    const entries = await this.feedPages(FEED, 25);
    const seen = new Map<string, Plugin.NovelItem>();

    for (const entry of entries) {
      const title = entry.title?.$t || '';
      const series = this.seriesName(title);
      if (!series) continue;
      const key = this.normalize(series);
      if (!seen.has(key)) {
        seen.set(key, {
          name: series,
          path: encodeURIComponent(series),
          cover: this.coverOf(entry),
        });
      }
    }

    // The blog labels every series; append those the recent posts missed.
    for (const category of await this.fetchCategories()) {
      const key = this.normalize(category);
      if (!seen.has(key)) {
        seen.set(key, {
          name: category,
          path: encodeURIComponent(category),
        });
      }
    }

    return [...seen.values()];
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const series = decodeURIComponent(novelPath);
    const key = this.normalize(series);

    const url = `${FEED}&q=${encodeURIComponent(series)}`;
    const entries = await this.feedPages(url, 100, SEARCH_PAGE_SIZE);
    const matching = entries.filter(
      entry => this.normalize(this.seriesName(entry.title?.$t || '')) === key,
    );

    const chapters: Plugin.ChapterItem[] = [];
    for (const entry of matching) {
      const path = this.postUrl(entry);
      if (!path) continue;
      const title = entry.title?.$t || '';
      chapters.push({
        name: title,
        path,
        releaseTime: entry.published?.$t || undefined,
        chapterNumber: this.chapterNumberOf(title),
      });
    }
    chapters.sort((a, b) => (a.chapterNumber || 0) - (b.chapterNumber || 0));

    const coverEntry = matching.find(entry => this.coverOf(entry));
    const cover = coverEntry ? this.coverOf(coverEntry) : undefined;

    return {
      path: novelPath,
      name: series,
      cover,
      chapters,
    };
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const url = chapterPath.startsWith('http')
      ? chapterPath
      : `${SITE}/${chapterPath.replace(/^\/+/, '')}`;
    const res = await fetchApi(url);
    const html = await res.text();
    checkResponse(res, { notFoundCode: PluginError.ChapterNotFound });
    const $ = parseHTML(html);

    const content = $('.post-body').first();
    if (!content.length) {
      throw createPluginError(PluginError.EmptyContent, { url });
    }

    const chapterText = sanitizeContent($, content, { baseUrl: url });
    if (!chapterText) {
      throw createPluginError(PluginError.EmptyContent, { url });
    }
    return chapterText;
  }

  async searchNovels(
    searchTerm: string,
    pageNo: number,
  ): Promise<Plugin.NovelItem[]> {
    if (pageNo > 1) return [];

    const entries = await this.fetchFeed(
      `${FEED}&q=${encodeURIComponent(searchTerm)}&max-results=${SEARCH_PAGE_SIZE}`,
    );
    const term = this.normalize(searchTerm);
    const seen = new Map<string, Plugin.NovelItem>();

    for (const entry of entries) {
      const title = entry.title?.$t || '';
      const series = this.seriesName(title);
      if (!series) continue;
      const key = this.normalize(series);
      if (seen.has(key) || !key.includes(term)) continue;
      seen.set(key, {
        name: series,
        path: encodeURIComponent(series),
        cover: this.coverOf(entry),
      });
    }

    return [...seen.values()];
  }

  resolveUrl = (path: string): string => {
    if (path.startsWith('http')) return path;
    return `${SITE}/${path.replace(/^\/+/, '')}`;
  };
}

export default new NovelTerjemahanIndoPlugin();
