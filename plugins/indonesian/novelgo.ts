import { CheerioAPI, load as parseHTML } from 'cheerio';
import { fetchApi } from '@libs/fetch';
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

type NoveilsChapterItem = {
  ID: number;
  post_title: string;
  post_date?: string;
  permalink: string;
};

class NovelGoPlugin implements Plugin.PagePlugin {
  id = 'novelgo.id';
  name = 'NovelGo';
  icon = 'src/id/novelgo/icon.png';
  site = 'https://novelgo.id/';
  version = '1.0.0';

  private toAbsoluteUrl(path: string): string {
    if (/^https?:\/\//i.test(path)) return path;
    return this.site + path.replace(/^\/+/, '');
  }

  private toPath(href: string | undefined): string {
    if (!href) return '';
    return href
      .replace(/^https?:\/\/(?:www\.)?novelgo\.id\//i, '')
      .replace(/^\/+/, '');
  }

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

  private parseNovelCards($: CheerioAPI): Plugin.NovelItem[] {
    const novels: Plugin.NovelItem[] = [];
    const seen = new Set<string>();

    $('.novel-item').each((_, el) => {
      const card = $(el);
      const link = card.find('.novel-item-title a').first();
      const href =
        link.attr('href') || card.find('a.novel-item-img').attr('href');
      const path = this.toPath(href);
      const name = link.text().trim();

      if (!path || !name || seen.has(path)) return;
      seen.add(path);

      const style = card.find('.novel-item-img').attr('style') || '';
      const coverMatch = style.match(
        /background-image\s*:\s*url\((['"]?)(.*?)\1\)/i,
      );
      const cover =
        coverMatch?.[2] ||
        card.find('img').attr('data-src') ||
        card.find('img').attr('src') ||
        undefined;

      novels.push({
        name,
        path,
        cover,
      });
    });

    return novels;
  }

  private decodeText(raw: string): string {
    if (!raw) return '';
    return parseHTML(`<span>${raw}</span>`)('span').text().trim();
  }

  private async fetchChapterPage(
    category: string,
    page: string,
    perpage: string,
  ): Promise<Plugin.ChapterItem[]> {
    const apiUrl =
      `${this.site}wp-json/noveils/v1/chapters` +
      `?paged=${encodeURIComponent(page)}` +
      `&perpage=${encodeURIComponent(perpage)}` +
      `&category=${encodeURIComponent(category)}`;

    const res = await fetchApi(apiUrl);
    const text = await res.text();
    assertNoChallenge(text, apiUrl, res.url);
    checkResponse(res);

    let items: unknown;
    try {
      items = JSON.parse(text);
    } catch {
      throw createPluginError(PluginError.InvalidResponse, { url: apiUrl });
    }

    if (!Array.isArray(items)) return [];

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const perPageNum = Math.max(1, parseInt(perpage, 10) || 50);

    return (items as NoveilsChapterItem[])
      .filter(item => item && item.permalink && item.post_title)
      .map((item, idx) => ({
        name: this.decodeText(item.post_title),
        path: this.toPath(item.permalink),
        releaseTime: item.post_date?.trim() || undefined,
        chapterNumber: (pageNum - 1) * perPageNum + idx + 1,
        page,
      }));
  }

  async popularNovels(
    pageNo: number,
    { filters }: Plugin.PopularNovelsOptions<typeof this.filters>,
  ): Promise<Plugin.NovelItem[]> {
    const page = Math.max(1, pageNo || 1);
    const genre = filters?.genre?.value;
    const base = genre ? `${this.site}genre/${genre}/` : `${this.site}novel/`;
    const url = page > 1 ? `${base}page/${page}/` : base;

    const html = await this.fetchHtml(url);
    return this.parseNovelCards(parseHTML(html));
  }

  async searchNovels(
    searchTerm: string,
    pageNo: number,
  ): Promise<Plugin.NovelItem[]> {
    const page = Math.max(1, pageNo || 1);
    const base =
      page > 1 ? `${this.site}page/${page}/` : `${this.site}`;
    const url = `${base}?post_type=novel&s=${encodeURIComponent(searchTerm.trim())}`;

    const html = await this.fetchHtml(url, { search: true });
    return this.parseNovelCards(parseHTML(html));
  }

  async parseNovel(
    novelPath: string,
  ): Promise<Plugin.SourceNovel & { totalPages: number }> {
    const path = this.toPath(novelPath);
    const url = this.toAbsoluteUrl(path);
    const html = await this.fetchHtml(url, {
      notFoundCode: PluginError.NovelNotFound,
    });
    const $ = parseHTML(html);

    const coverStyle = $('.novel-thumbnail').first().attr('style') || '';
    const coverMatch = coverStyle.match(
      /background-image\s*:\s*url\((['"]?)(.*?)\1\)/i,
    );

    const statusText = $('.noveils-current-status').text().trim().toLowerCase();
    const status = statusText.includes('ongoing')
      ? NovelStatus.Ongoing
      : statusText.includes('completed') || statusText.includes('tamat')
        ? NovelStatus.Completed
        : statusText.includes('hiatus')
          ? NovelStatus.OnHiatus
          : NovelStatus.Unknown;

    const genres = $('.novel-categories a')
      .map((_, el) => $(el).text().trim())
      .get()
      .filter(Boolean)
      .join(', ');

    const author = $('.noveils-current-author a')
      .map((_, el) => $(el).text().trim())
      .get()
      .filter(Boolean)
      .join(', ');

    const synContainer = $('h3:contains("Synopsis")').parent().clone();
    synContainer.find('h3, script, style, .code-block').remove();
    const summary = synContainer.text().replace(/\s+/g, ' ').trim();

    const ratingVal = parseFloat(
      $('.novel-ratings .color-black').first().text().trim(),
    );

    const wrapper = $('.noveils-chapters-wrapper').first();
    const category =
      wrapper.attr('data-id') || path.replace(/^novel\//, '').replace(/\/+$/, '');
    const perpage = wrapper.attr('data-perpage') || '50';
    const totalPages = Math.max(1, $('#js-select-pagination option').length);

    let chapters: Plugin.ChapterItem[] = [];
    if (category) {
      chapters = await this.fetchChapterPage(category, '1', perpage);
    }

    return {
      path,
      name: $('.novel-title').first().text().trim() || 'Untitled',
      cover: coverMatch?.[2] || undefined,
      author: author || undefined,
      genres: genres || undefined,
      status,
      summary: summary || undefined,
      rating: Number.isFinite(ratingVal) && ratingVal > 0 ? ratingVal : undefined,
      chapters,
      totalPages,
    };
  }

  async parsePage(novelPath: string, page: string): Promise<Plugin.SourcePage> {
    const path = this.toPath(novelPath);
    const url = this.toAbsoluteUrl(path);
    const html = await this.fetchHtml(url, {
      notFoundCode: PluginError.NovelNotFound,
    });
    const $ = parseHTML(html);

    const wrapper = $('.noveils-chapters-wrapper').first();
    const category =
      wrapper.attr('data-id') || path.replace(/^novel\//, '').replace(/\/+$/, '');
    const perpage = wrapper.attr('data-perpage') || '50';

    return {
      chapters: category
        ? await this.fetchChapterPage(category, page, perpage)
        : [],
    };
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const url = this.toAbsoluteUrl(this.toPath(chapterPath));
    const html = await this.fetchHtml(url, {
      notFoundCode: PluginError.ChapterNotFound,
    });
    const $ = parseHTML(html);

    const content = $('#chapter-post-content').first();
    content.find('script, style, ins, noscript, .code-block, .ads').remove();

    const chapterText = (content.html() || '').trim();
    if (!chapterText) {
      throw createPluginError(PluginError.EmptyContent, { url });
    }
    return chapterText;
  }

  resolveUrl = (path: string): string => this.toAbsoluteUrl(path);

  filters = {
    genre: {
      label: 'Genre',
      value: '',
      type: FilterTypes.Picker,
      options: [
        { label: 'Semua', value: '' },
        { label: 'Action', value: 'action' },
        { label: 'Adult', value: 'adult' },
        { label: 'Adventure', value: 'adventure' },
        { label: 'Comedy', value: 'comedy' },
        { label: 'Drama', value: 'drama' },
        { label: 'Ecchi', value: 'ecchi' },
        { label: 'Fantasy', value: 'fantasy' },
        { label: 'Game Element', value: 'game-element' },
        { label: 'Gender Bender', value: 'gender-bender' },
        { label: 'Harem', value: 'harem' },
        { label: 'Historical', value: 'historical' },
        { label: 'Horror', value: 'horror' },
        { label: 'Josei', value: 'josei' },
        { label: 'Martial Arts', value: 'martial-arts' },
        { label: 'Mature', value: 'mature' },
        { label: 'Mecha', value: 'mecha' },
        { label: 'Mystery', value: 'mystery' },
        { label: 'Psychological', value: 'psychological' },
        { label: 'Romance', value: 'romance' },
        { label: 'School Life', value: 'school-life' },
        { label: 'Sci-Fi', value: 'sci-fi' },
        { label: 'Seinen', value: 'seinen' },
        { label: 'Shoujo', value: 'shoujo' },
        { label: 'Shoujo Ai', value: 'shoujo-ai' },
        { label: 'Shounen', value: 'shounen' },
        { label: 'Shounen Ai', value: 'shounen-ai' },
        { label: 'Slice of Life', value: 'slice-of-life' },
        { label: 'Smut', value: 'smut' },
        { label: 'Sports', value: 'sports' },
        { label: 'Supernatural', value: 'supernatural' },
        { label: 'Tragedy', value: 'tragedy' },
        { label: 'Video Games', value: 'video-games' },
        { label: 'Wuxia', value: 'wuxia' },
        { label: 'Xianxia', value: 'xianxia' },
        { label: 'Xuanhuan', value: 'xuanhuan' },
        { label: 'Yaoi', value: 'yaoi' },
      ],
    },
  } satisfies Filters;
}

export default new NovelGoPlugin();
