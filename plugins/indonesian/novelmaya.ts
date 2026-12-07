import { CheerioAPI, load as parseHTML } from 'cheerio';
import { fetchApi } from '@libs/fetch';
import { sanitizeContent } from '@libs/sanitize';
import { Plugin } from '@/types/plugin';
import {
  PluginError,
  assertNoChallenge,
  checkResponse,
  createPluginError,
  type PluginErrorCode,
} from '@libs/pluginError';

const SITE = 'https://novelmaya.com';

/** Collapses the source's stray newlines and repeated spaces. */
const collapse = (text: string) => text.replace(/\s+/g, ' ').trim();

class NovelMayaPlugin implements Plugin.PluginBase {
  id = 'novelmaya';
  name = 'NovelMaya';
  icon = 'src/id/novelmaya/icon.png';
  site = `${SITE}/`;
  version = '1.0.0';

  private authors?: Promise<Map<string, string>>;

  private async fetchHtml(
    url: string,
    options?: { search?: boolean; notFoundCode?: PluginErrorCode },
  ): Promise<string> {
    const res = await fetchApi(url);
    const html = await res.text();
    assertNoChallenge(html, url, res.url);
    checkResponse(res, options);
    return html;
  }

  /** Novel cards on the catalogue carry the author; detail pages do not. */
  private async catalogueAuthors(): Promise<Map<string, string>> {
    this.authors ??= this.fetchHtml(SITE).then(html => {
      const $ = parseHTML(html);
      const map = new Map<string, string>();
      $('.novel-card').each((_, el) => {
        const card = $(el);
        const href = card.find('a[href^="/novel/"]').first().attr('href');
        const author = collapse(card.find('p.muted').first().text());
        if (href && author) map.set(href, author);
      });
      return map;
    });
    return this.authors;
  }

  private parseNovelCards($: CheerioAPI): Plugin.NovelItem[] {
    const novels: Plugin.NovelItem[] = [];
    const seen = new Set<string>();

    $('.novel-card').each((_, el) => {
      const card = $(el);
      const href = card.find('a[href^="/novel/"]').first().attr('href');
      const name = collapse(card.find('h2').first().text());
      const slug = href?.replace(/^\/novel\//, '').replace(/\/$/, '');
      if (!slug || !name || seen.has(slug)) return;
      seen.add(slug);

      const cover = card.find('img.cover').first().attr('src');
      novels.push({
        name,
        path: `novel/${slug}`,
        cover: cover?.startsWith('/') ? `${SITE}${cover}` : cover,
      });
    });

    return novels;
  }

  async popularNovels(
    pageNo: number,
    _options: Plugin.PopularNovelsOptions,
  ): Promise<Plugin.NovelItem[]> {
    // ponytail: the catalogue is a single page of ~8 titles (no pagination,
    // no server-side search). When the site grows past one page, follow its
    // pager here instead of returning an empty list.
    if (Math.max(1, pageNo || 1) > 1) return [];
    const html = await this.fetchHtml(SITE);
    return this.parseNovelCards(parseHTML(html));
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const path = novelPath.replace(/^\/+/, '').replace(/\/$/, '');
    const url = `${SITE}/${path}`;
    const html = await this.fetchHtml(url, {
      notFoundCode: PluginError.NovelNotFound,
    });
    const $ = parseHTML(html);

    const pills = $('.cover-hero .pill')
      .map((_, el) => collapse($(el).text()))
      .get()
      .filter(Boolean);
    const cover = $('.cover-hero img.cover').first().attr('src');
    const volumes = $('a.nm-library-card')
      .map((_, el) => $(el).attr('href'))
      .get()
      .filter((href): href is string => Boolean(href));

    const author = (await this.catalogueAuthors()).get(`/${path}`);

    return {
      path,
      name: collapse($('.cover-hero h1').first().text()) || path,
      cover: cover?.startsWith('/') ? `${SITE}${cover}` : cover,
      author,
      summary: collapse($('.nm-synopsis').first().text()) || undefined,
      genres:
        pills.filter(pill => !pill.startsWith('#')).join(', ') || undefined,
      info: [
        {
          label: 'Pembaca',
          value: collapse($('.cover-hero .stats span').first().text()),
        },
        {
          label: 'Waktu Aktif',
          value: collapse($('.cover-hero .stats span').last().text()),
        },
      ]
        .map(item => ({
          label: item.label,
          value: item.value.replace(/^\S+\s*/, ''),
        }))
        .filter(item => Boolean(item.value)),
      chapters: await this.fetchChapters(volumes),
    };
  }

  private async fetchChapters(
    volumes: string[],
  ): Promise<Plugin.ChapterItem[]> {
    const chapters: Plugin.ChapterItem[] = [];
    const seen = new Set<string>();

    for (const volume of volumes) {
      const html = await this.fetchHtml(`${SITE}${volume}`);
      const $ = parseHTML(html);

      $('a.nm-chapter-card').each((_, el) => {
        const card = $(el);
        const href = card.attr('href');
        const match = href?.match(/^\/chapter\/(\d+)$/);
        if (!match || seen.has(match[1])) return;
        seen.add(match[1]);

        const label = collapse(card.find('small').text());
        const title = collapse(card.find('strong').text());
        chapters.push({
          name: [label, title].filter(Boolean).join(': ') || match[1],
          path: `chapter/${match[1]}`,
        });
      });
    }

    // Chapter labels restart at 1 in every volume, so number them by reading
    // order instead of trusting the printed label.
    return chapters.map((chapter, index) => ({
      ...chapter,
      chapterNumber: index + 1,
    }));
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const path = chapterPath.replace(/^\/+/, '');
    const url = `${SITE}/${path}`;
    const html = await this.fetchHtml(url, {
      notFoundCode: PluginError.ChapterNotFound,
    });
    const $ = parseHTML(html);
    const content = $('article.chapter').first();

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
    if (Math.max(1, pageNo || 1) > 1) return [];
    const term = searchTerm.trim().toLowerCase();
    if (!term) return [];
    const html = await this.fetchHtml(SITE, { search: true });
    return this.parseNovelCards(parseHTML(html)).filter(novel =>
      novel.name.toLowerCase().includes(term),
    );
  }

  resolveUrl = (path: string): string => {
    if (path.startsWith('http')) return path;
    return `${SITE}/${path.replace(/^\/+/, '')}`;
  };
}

export default new NovelMayaPlugin();
