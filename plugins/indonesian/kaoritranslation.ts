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

const SITE = 'https://kaoritranslation.blogspot.com';

const collapse = (text: string) => text.replace(/\s+/g, ' ').trim();

const stripIndexSuffix = (name: string) =>
  collapse(name)
    .replace(
      /\s*\[(LN|WN|Novel|Manga|Manhwa|Completed|Indonesia|Bahasa Indonesia)[^\]]*\]\s*/gi,
      ' ',
    )
    .replace(/\s{2,}/g, ' ')
    .trim();

type FeedEntry = {
  title: { $t: string };
  link: Array<{ rel: string; href: string }>;
  category?: Array<{ term: string }>;
  media$thumbnail?: { url: string };
};

const feedNovels = (
  entries: FeedEntry[],
  keyword?: string,
): Plugin.NovelItem[] => {
  const seen = new Set<string>();
  const items: Plugin.NovelItem[] = [];
  for (const entry of entries) {
    const label = (entry.category || [])[0]?.term;
    if (!label) continue;
    const name = stripIndexSuffix(label);
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    if (
      keyword &&
      !name.toLowerCase().includes(keyword.toLowerCase()) &&
      !label.toLowerCase().includes(keyword.toLowerCase())
    ) {
      continue;
    }
    seen.add(key);
    const href = entry.link.find(l => l.rel === 'alternate')?.href || '';
    items.push({
      name: name || label,
      path: href.replace(SITE, ''),
      cover: entry.media$thumbnail?.url || '',
    });
  }
  return items;
};

class KaoriTranslationPlugin implements Plugin.PluginBase {
  id = 'kaoritranslation.blogspot.com';
  name = 'Kaori Translation';
  icon = 'src/id/kaoritranslation/icon.png';
  site = SITE;
  version = '1.0.0';

  private async fetchHtml(url: string, isSearch = false): Promise<string> {
    const res = await fetchApi(url);
    checkResponse(res, { search: isSearch });
    const text = await res.text();
    assertNoChallenge(text);
    return text;
  }

  async popularNovels(
    pageNo: number,
    _options: Plugin.PopularNovelsOptions,
  ): Promise<Plugin.NovelItem[]> {
    // ponytail: homepage is the only listing Blogger exposes; page size is
    // the site's own post count, pageNo beyond 1 re-slices the same titles.
    const body = await this.fetchHtml(`${SITE}/?m=1`);
    const $ = parseHTML(body);

    const seen = new Set<string>();
    const items: Plugin.NovelItem[] = [];
    $('h2.post-title.entry-title.feat-title a').each((_, el) => {
      const href = $(el).attr('href') || '';
      const name = collapse($(el).text());
      if (!href || !name) return;
      const path = href.replace(SITE, '').split('?')[0];
      if (seen.has(path)) return;
      seen.add(path);
      items.push({ name: stripIndexSuffix(name), path, cover: '' });
    });

    // Attach covers from the JSON feed (media$thumbnail).
    const feedUrl =
      `${SITE}/feeds/posts/default?alt=json&max-results=50` +
      `&fields=entry(title,link,category,media$thumbnail)`;
    try {
      const res = await fetchApi(feedUrl);
      checkResponse(res);
      const json = (await res.json()) as { feed?: { entry?: FeedEntry[] } };
      const byHref = new Map(
        (json.feed?.entry || []).map(e => [
          (e.link.find(l => l.rel === 'alternate')?.href || '').replace(
            SITE,
            '',
          ),
          e.media$thumbnail?.url || '',
        ]),
      );
      for (const item of items) {
        item.cover = byHref.get(item.path) || item.cover;
      }
    } catch {
      // Cover is optional; listing still works without it.
    }

    return items;
  }

  private async fetchFeedNovels(
    term: string,
    pageNo: number,
  ): Promise<Plugin.NovelItem[]> {
    const start = (pageNo - 1) * 25 + 1;
    const url =
      `${SITE}/feeds/posts/default/-/${encodeURIComponent(term)}` +
      `?alt=json&max-results=25&start-index=${start}` +
      `&fields=entry(title,link,category,media$thumbnail)`;
    const res = await fetchApi(url);
    checkResponse(res, { search: true });
    const json = (await res.json()) as { feed?: { entry?: FeedEntry[] } };
    return feedNovels(json.feed?.entry || [], pageNo > 1 ? term : undefined);
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const url = this.resolveUrl(novelPath);
    const body = await this.fetchHtml(url);
    const $ = parseHTML(body);

    const title =
      $('h1.entry-title').first().text().trim() ||
      $('title').first().text().trim() ||
      'Tanpa Judul';

    const postBody = $('.post-body.entry-content').first();
    const cover = postBody.find('img').first().attr('src') || '';

    const plain = collapse(postBody.text());
    const metaLine = (label: string): string => {
      const re = new RegExp(
        `${label}:\\s*([^]*?)(?=\\s+(?:Judul Lain|Genre|Author|Artist|Type|Status In COO|Year|Source|Sinopsis):|$)`,
        'i',
      );
      const m = plain.match(re);
      return m ? collapse(m[1]) : '';
    };

    const genres = metaLine('Genre');
    const author = metaLine('Author');
    const artist = metaLine('Artist');
    const sinopsis = metaLine('Sinopsis');
    const type = metaLine('Type');
    const statusText = metaLine('Status In COO');
    const status = /complete|tamat|selesai/i.test(statusText)
      ? NovelStatus.Completed
      : statusText
        ? NovelStatus.Ongoing
        : NovelStatus.Unknown;

    const chapters: Plugin.ChapterItem[] = [];
    const seen = new Set<string>();
    postBody.find('a').each((_, el) => {
      const href = $(el).attr('href') || '';
      const text = collapse($(el).text());
      if (!href || !/^chapter\s*\d+/i.test(text)) return;
      const path = href.replace(SITE, '').split('?')[0];
      if (seen.has(path)) return;
      seen.add(path);
      const num = text.match(/\d+/)?.[0];
      chapters.push({
        name: text,
        path,
        chapterNumber: num ? parseInt(num, 10) : undefined,
      });
    });

    // The index post is the last post in the label feed; derive the label
    // from the post's own label widget for browse-by-label searches.
    const labelLink = $('a[href*="/search/label/"]').first();
    const label = labelLink.length ? collapse(labelLink.text()) : '';

    return {
      name: stripIndexSuffix(title),
      path: novelPath,
      cover,
      author: author || undefined,
      artist: artist || undefined,
      summary: sinopsis || undefined,
      status,
      genres: genres || undefined,
      info: [
        ...(type ? [{ label: 'Type', value: type }] : []),
        ...(label ? [{ label: 'Label', value: label }] : []),
      ],
      chapters,
    };
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const url = this.resolveUrl(chapterPath);
    const body = await this.fetchHtml(url);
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
    const term = searchTerm.trim();
    // Blogger JSON feed search returns posts matching the term; map to
    // series (label) items.
    const start = (pageNo - 1) * 25 + 1;
    const url =
      `${SITE}/feeds/posts/default?q=${encodeURIComponent(term)}` +
      `&alt=json&max-results=25&start-index=${start}` +
      `&fields=entry(title,link,category,media$thumbnail)`;
    const res = await fetchApi(url);
    checkResponse(res, { search: true });
    const json = (await res.json()) as { feed?: { entry?: FeedEntry[] } };
    return feedNovels(json.feed?.entry || [], term);
  }

  resolveUrl = (path: string, _isNovel?: boolean): string => {
    if (path.startsWith('http')) return path;
    return `${SITE}${path.startsWith('/') ? '' : '/'}${path}`;
  };
}

export default new KaoriTranslationPlugin();
