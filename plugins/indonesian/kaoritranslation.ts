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
const PAGE_SIZE = 150;

const collapse = (text: string) => text.replace(/\s+/g, ' ').trim();

// Blogger's q= is literal, so "Doraku" misses a title written "Dōraku";
// local matching compares deaccented text instead.
const deaccent = (text: string) =>
  text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');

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

// The index post title carries no chapter keyword; chapter posts do. The
// site writes the illustration post as "Illustrasi" (double l).
const isChapterTitle = (title: string) =>
  /chapter|prolog|prelude|epilog|epilogue|interlude|illustrasi|ilustrasi|afterword|oneshot|\bvol(?:ume)?\.?\s*\d+\b|\bv\d+\b/i.test(
    title,
  );

// One entry per series label; the item opens the series index post, so
// prefer an index-like entry and otherwise keep the first seen entry.
const seriesItems = (entries: FeedEntry[]): Plugin.NovelItem[] => {
  const byLabel = new Map<string, Plugin.NovelItem>();
  for (const entry of entries) {
    const label = (entry.category || [])[0]?.term;
    if (!label) continue;
    const current = byLabel.get(label);
    if (current && !isChapterTitle(entry.title.$t)) {
      current.name = stripIndexSuffix(entry.title.$t) || current.name;
      current.path =
        (entry.link.find(l => l.rel === 'alternate')?.href || '').replace(
          SITE,
          '',
        ) || current.path;
      current.cover = entry.media$thumbnail?.url || current.cover;
      continue;
    }
    if (current) continue;
    byLabel.set(label, {
      name: stripIndexSuffix(label) || label,
      path: (entry.link.find(l => l.rel === 'alternate')?.href || '').replace(
        SITE,
        '',
      ),
      cover: entry.media$thumbnail?.url || '',
    });
  }
  return [...byLabel.values()];
};

class KaoriTranslationPlugin implements Plugin.PluginBase {
  id = 'kaoritranslation.blogspot.com';
  name = 'Kaori Translation';
  icon = 'src/id/kaoritranslation/icon.png';
  site = SITE;
  version = '1.0.3';

  private async fetchHtml(url: string, isSearch = false): Promise<string> {
    const res = await fetchApi(url);
    checkResponse(res, { search: isSearch });
    const text = await res.text();
    assertNoChallenge(text);
    return text;
  }

  private async fetchFeedPage(
    url: string,
    isSearch = false,
  ): Promise<{ entries: FeedEntry[]; total: number }> {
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
    const total = Number(json.feed?.['openSearch$totalResults']?.$t) || 0;
    return { entries: json.feed?.entry || [], total };
  }

  // Index posts all carry a "Sinopsis:" info block, so a feed query for it
  // pages through every series index in publishing order. The homepage only
  // renders its cards with JS, so it cannot be scraped server-side.
  async popularNovels(
    pageNo: number,
    _options: Plugin.PopularNovelsOptions,
  ): Promise<Plugin.NovelItem[]> {
    const start = (pageNo - 1) * PAGE_SIZE + 1;
    const { entries } = await this.fetchFeedPage(
      `${SITE}/feeds/posts/default?q=Sinopsis` +
        `&alt=json&max-results=${PAGE_SIZE}&start-index=${start}` +
        `&fields=entry(title,link,category,published,media$thumbnail)`,
    );
    return seriesItems(entries);
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const cleanPath = novelPath.split('?')[0];
    const body = await this.fetchHtml(this.resolveUrl(novelPath));
    const first = parseHTML(body);

    const title =
      first('h1.entry-title').first().text().trim() ||
      first('title').first().text().trim() ||
      'Tanpa Judul';

    // The series label drives the chapter list; resolve it from the feed
    // entry whose URL matches this post (posts carry no label widget).
    const { entries: byTitle } = await this.fetchFeedPage(
      `${SITE}/feeds/posts/default?q=${encodeURIComponent(title)}` +
        `&alt=json&max-results=30` +
        `&fields=entry(title,link,category,published,media$thumbnail)`,
      true,
    ).catch(() => ({ entries: [] as FeedEntry[], total: 0 }));
    const self =
      byTitle.find(
        e =>
          (e.link.find(l => l.rel === 'alternate')?.href || '').replace(
            SITE,
            '',
          ) === cleanPath,
      ) || byTitle[0];
    const label = (self?.category || [])[0]?.term || '';

    // A series can span several labels: chapter posts sometimes live under a
    // volume label ("Oregairu Vol 14") while the index post sits under the
    // bare title, so the index label alone can yield zero chapters.
    const baseKey = collapse(label).toLowerCase();
    const labelNames = new Set<string>(label ? [label] : []);
    if (label) {
      const related = await this.fetchFeedPage(
        `${SITE}/feeds/posts/default?q=${encodeURIComponent(label)}` +
          `&alt=json&max-results=${PAGE_SIZE}` +
          `&fields=entry(title,category)`,
      ).catch(() => ({ entries: [] as FeedEntry[], total: 0 }));
      for (const entry of related.entries) {
        const name = (entry.category || [])[0]?.term;
        if (!name) continue;
        const key = collapse(name).toLowerCase();
        if (key.startsWith(baseKey) || baseKey.startsWith(key)) {
          labelNames.add(name);
        }
      }
    }

    const chapters: Plugin.ChapterItem[] = [];
    const seen = new Set<string>();
    let indexEntry: FeedEntry | undefined;
    if (labelNames.size) {
      // All label posts, oldest first; the index post itself is excluded.
      // Blogger silently caps a label feed below max-results=150, so page
      // with the feed's own reliable page size of 25.
      const LABEL_PAGE = 25;
      const all: FeedEntry[] = [];
      for (const name of labelNames) {
        for (let start = 1; start <= LABEL_PAGE * 50; start += LABEL_PAGE) {
          const { entries } = await this.fetchFeedPage(
            `${SITE}/feeds/posts/default/-/${encodeURIComponent(name)}` +
              `?alt=json&max-results=${LABEL_PAGE}&start-index=${start}` +
              `&fields=entry(title,link,category,published,media$thumbnail)`,
          );
          all.push(...entries);
          if (entries.length < LABEL_PAGE) break;
        }
      }
      // The label feed also holds the series index post; it is the canonical
      // entry point and carries the cover.
      indexEntry = all.find(entry => !isChapterTitle(entry.title.$t));
      const indexPath = indexEntry
        ? (indexEntry.link.find(l => l.rel === 'alternate')?.href || '')
            .replace(SITE, '')
            .split('?')[0]
        : '';

      for (const entry of [...all].reverse()) {
        const path = (entry.link.find(l => l.rel === 'alternate')?.href || '')
          .replace(SITE, '')
          .split('?')[0];
        if (!path || path === indexPath || seen.has(path)) continue;
        seen.add(path);
        const name = collapse(entry.title.$t);
        const num =
          name.match(/chapter\s*(\d+)/i)?.[1] ||
          path.match(/chapter-(\d+)/i)?.[1];
        chapters.push({
          name,
          path,
          chapterNumber: num ? parseInt(num, 10) : undefined,
          releaseTime: entry.published?.$t,
        });
      }
    }

    const indexPath =
      indexEntry &&
      (indexEntry.link.find(l => l.rel === 'alternate')?.href || '')
        .replace(SITE, '')
        .split('?')[0];

    // Searches can land on a chapter post, which has no info block; the
    // series index post carries the metadata, so parse that page instead.
    const detailBody =
      indexPath && indexPath !== cleanPath
        ? await this.fetchHtml(this.resolveUrl(indexPath)).catch(() => body)
        : body;
    const $ = detailBody === body ? first : parseHTML(detailBody);

    const postBody = $('.post-body.entry-content').first();
    const cover = postBody.find('img').first().attr('src') || '';

    // Cheerio text() concatenates adjacent elements without spaces, so a
    // label's capital letter sits right after the previous value's last
    // char; require that transition (or a separator) before each label.
    const plain = collapse(postBody.text());
    const META_LABELS =
      'Judul Lain|Genre|Author|Artist|Type|Status In COO|Year|Source|Sinopsis';
    const metaLine = (metaLabel: string): string => {
      const re = new RegExp(
        `(?:^|(?<=[a-z\\s:.,]))${metaLabel}:\\s*([^]*?)(?=(?:${META_LABELS}):|$)`,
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

    // Fallback only when the label lookup failed: "Chapter N" anchors in
    // the index body.
    if (!chapters.length) {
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
    }

    // The label is the clean series name; the index post title carries the
    // "[LN] Bahasa Indonesia" suffix this plugin used to expose.
    return {
      name: stripIndexSuffix(label || title),
      path: indexPath || novelPath,
      cover: indexEntry?.media$thumbnail?.url || cover,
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
    const start = (pageNo - 1) * PAGE_SIZE + 1;
    const { entries } = await this.fetchFeedPage(
      `${SITE}/feeds/posts/default?q=${encodeURIComponent(term)}` +
        `&alt=json&max-results=${PAGE_SIZE}&start-index=${start}` +
        `&fields=entry(title,link,category,published,media$thumbnail)`,
      true,
    );
    if (entries.length || pageNo > 1) return seriesItems(entries);

    // q= found nothing. Scan the series index posts (each carries "Sinopsis")
    // and match deaccented titles, which also catches multi-word queries.
    const needle = deaccent(term.toLowerCase()).split(/\s+/).filter(Boolean);
    if (!needle.length) return [];
    const matches: FeedEntry[] = [];
    for (let from = 1; from <= PAGE_SIZE * 50; from += PAGE_SIZE) {
      const { entries: page } = await this.fetchFeedPage(
        `${SITE}/feeds/posts/default?q=Sinopsis` +
          `&alt=json&max-results=${PAGE_SIZE}&start-index=${from}` +
          `&fields=entry(title,link,category,published,media$thumbnail)`,
      );
      for (const entry of page) {
        const hay = deaccent(
          `${entry.title.$t} ${(entry.category || [])
            .map(c => c.term)
            .join(' ')}`.toLowerCase(),
        );
        if (needle.every(token => hay.includes(token))) matches.push(entry);
      }
      if (page.length < PAGE_SIZE) break;
    }
    return seriesItems(matches);
  }

  resolveUrl = (path: string, _isNovel?: boolean): string => {
    if (path.startsWith('http')) return path;
    return `${SITE}${path.startsWith('/') ? '' : '/'}${path}`;
  };
}

export default new KaoriTranslationPlugin();
