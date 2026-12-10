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

const SITE = 'https://web.mgnovel.id';

const collapse = (text: string) => text.replace(/\s+/g, ' ').trim();

class MgNovelPlugin implements Plugin.PluginBase {
  id = 'mgnovel.id';
  name = 'MGNovel';
  icon = 'src/id/mgnovel/icon.png?v=4';
  site = SITE;
  version = '1.0.2';

  private async fetchHtml(url: string, isSearch = false): Promise<string> {
    const res = await fetchApi(url);
    checkResponse(res, { search: isSearch });
    const text = await res.text();
    assertNoChallenge(text, url, res.url);
    return text;
  }

  private absolutize(src: string): string {
    if (!src) return '';
    if (src.startsWith('http')) return src;
    return `${SITE}/${src.replace(/^\/+/, '')}`;
  }

  private parseCards($: ReturnType<typeof parseHTML>): Plugin.NovelItem[] {
    const items: Plugin.NovelItem[] = [];
    $('a.novel-card').each((_, el) => {
      const href = $(el).attr('href') || '';
      const name = collapse($(el).find('.novel-title').text());
      if (!href || !name) return;
      items.push({
        name,
        path: `/${href.replace(/^\/+/, '')}`,
        cover: this.absolutize($(el).find('img.novel-cover').attr('src') || ''),
      });
    });
    return items;
  }

  async popularNovels(
    pageNo: number,
    { showLatestNovels }: Plugin.PopularNovelsOptions,
  ): Promise<Plugin.NovelItem[]> {
    if (showLatestNovels) {
      const body = await this.fetchHtml(
        `${SITE}/search.php?latest=1&page=${pageNo}`,
      );
      return this.parseCards(parseHTML(body));
    }
    if (pageNo === 1) {
      const body = await this.fetchHtml(`${SITE}/`);
      const homeItems = this.parseCards(parseHTML(body));
      if (homeItems.length) return homeItems;
    }
    const body = await this.fetchHtml(
      `${SITE}/search.php?popular=1&page=${pageNo}`,
    );
    return this.parseCards(parseHTML(body));
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const url = this.resolveUrl(novelPath);
    const body = await this.fetchHtml(url);
    const $ = parseHTML(body);

    const name =
      $('.novel-title').first().text().trim() ||
      $('#fullTitle').text().trim() ||
      'Tanpa Judul';
    const cover = this.absolutize(
      $('img.novel-cover-large').first().attr('src') || '',
    );
    const author = collapse($('.novel-author').first().text()).replace(
      /^by\s+/i,
      '',
    );
    const metaText = collapse($('.novel-meta').first().text());
    const status = /completed/i.test(metaText)
      ? NovelStatus.Completed
      : /ongoing/i.test(metaText)
        ? NovelStatus.Ongoing
        : NovelStatus.Unknown;
    const genres = $('.genre-tag')
      .map((_, el) => collapse($(el).text()))
      .get()
      .filter(Boolean)
      .join(', ');
    const summary = collapse($('.novel-description').first().text());

    const chapters: Plugin.ChapterItem[] = [];
    $('ul.chapter-list li.chapter-list-item a.chapter-link').each((_, el) => {
      const href = $(el).attr('href') || '';
      if (!href) return;
      const numText = collapse($(el).find('.chapter-number').text());
      const titleText = collapse($(el).find('.chapter-title').text());
      const dateText = collapse($(el).find('.chapter-date').text());
      const num = parseInt(numText, 10);
      chapters.push({
        name: titleText
          ? `Chapter ${numText}: ${titleText.replace(/^-\s*/, '')}`
          : `Chapter ${numText}`,
        path: href.replace(SITE, ''),
        chapterNumber: Number.isNaN(num) ? undefined : num,
        releaseTime: this.toDate(dateText),
      });
    });

    return {
      name,
      path: novelPath,
      cover,
      author: author || undefined,
      summary: summary || undefined,
      status,
      genres: genres || undefined,
      // Site lists newest chapter first; the reader expects oldest first.
      chapters: [...chapters].reverse(),
    };
  }

  private toDate(text: string): string | undefined {
    const t = collapse(text);
    if (!t) return undefined;
    if (/^\d+\s*(d|w|mo|y|h|m|s)\b/i.test(t)) return undefined;
    const date = new Date(t);
    if (Number.isNaN(date.getTime())) return undefined;
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const url = this.resolveUrl(chapterPath);
    const body = await this.fetchHtml(url);
    const $ = parseHTML(body);
    const content = $('#chapterContent').first();
    if (!content.length) {
      throw createPluginError(PluginError.ChapterNotFound, { url });
    }
    const html = sanitizeContent($, content, {
      baseUrl: url,
      remove: '.adsbygoogle, ins.adsbygoogle',
    });
    if (!html) {
      throw createPluginError(PluginError.EmptyContent, { url });
    }
    // Convert <br>-based layout to <p> paragraphs for better TTS:
    // - Replace double <br><br> with </p><p>
    // - Wrap remaining content in <p>
    // - Remove leading/trailing <br>
    return this.brToParagraphs(html);
  }

  private brToParagraphs(html: string): string {
    // Normalize <br> variants
    let h = html.replace(/<br\s*\/?>/gi, '<br>');
    // Remove leading/trailing <br>
    h = h.replace(/^(<br>\s*)+|(<br>\s*)+$/gi, '');
    // Double <br> -> paragraph break
    h = h.replace(/(<br>\s*){2,}/gi, '</p><p>');
    // Wrap in <p> if not already wrapped
    if (!/^<p\b/i.test(h.trim())) {
      h = '<p>' + h + '</p>';
    }
    // Clean empty paragraphs
    h = h.replace(/<p>\s*<\/p>/gi, '');
    return h;
  }

  async searchNovels(
    searchTerm: string,
    pageNo: number,
  ): Promise<Plugin.NovelItem[]> {
    const url = `${SITE}/search.php?q=${encodeURIComponent(searchTerm.trim())}&page=${pageNo}`;
    const body = await this.fetchHtml(url, true);
    return this.parseCards(parseHTML(body));
  }

  resolveUrl = (path: string, _isNovel?: boolean): string => {
    if (path.startsWith('http')) return path;
    return `${SITE}${path.startsWith('/') ? '' : '/'}${path}`;
  };
}

export default new MgNovelPlugin();
