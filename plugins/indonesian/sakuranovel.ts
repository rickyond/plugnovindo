import { CheerioAPI, load as parseHTML } from 'cheerio';
import * as fetchLib from '@libs/fetch';
import { fetchApi } from '@libs/fetch';
import { sanitizeContent, sanitizeHtml } from '@libs/sanitize';
import { Plugin } from '@/types/plugin';
import { Filters, FilterTypes } from '@libs/filterInputs';
import {
  PluginError,
  assertNoChallenge,
  checkResponse,
  createPluginError,
  type PluginErrorCode,
} from '@libs/pluginError';

// `.tldariinggrissendiribrojangancopy` is the site's own obfuscated content wrapper class, not a typo — keep it in sync with the live markup.
const CHAPTER_CONTENT_SELECTORS = [
  '.tldariinggrissendiribrojangancopy .entry-content',
  '.entry-content',
];

// Promo paragraph the site injects into chapter bodies; rewordings only need updating here.
const PROMO_TEXT = 'Baca novel lain di sakuranovel';

class SakuraNovel implements Plugin.PluginBase {
  id = 'sakura.id';
  name = 'SakuraNovel';
  icon = 'src/id/sakuranovel/icon.png';
  site = 'https://sakuranovel.id/';
  version = '1.0.8';
  imageRequestInit: Plugin.ImageRequestInit = {
    headers: {
      Referer: this.site,
    },
  };

  private async resolveCoverAsDataUri(url: string): Promise<string> {
    if (!url || !url.startsWith('http') || url.startsWith('data:')) return url;
    let timeout: ReturnType<typeof setTimeout> | null = null;
    try {
      const controller =
        typeof AbortController !== 'undefined' ? new AbortController() : null;
      timeout = controller ? setTimeout(() => controller.abort(), 4000) : null;
      const res = await fetchApi(url, {
        headers: { Referer: this.site },
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (!res.ok) return url;
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.startsWith('image/')) return url;
      const blob = await res.blob();
      return await new Promise<string>(resolve => {
        const FileReaderClass =
          typeof FileReader !== 'undefined'
            ? FileReader
            : (globalThis as unknown as { FileReader?: typeof FileReader })
                .FileReader;
        if (!FileReaderClass) return resolve(url);
        const fr = new FileReaderClass();
        fr.onloadend = () => {
          resolve(typeof fr.result === 'string' ? fr.result : url);
        };
        fr.onerror = () => resolve(url);
        fr.readAsDataURL(blob);
      });
    } catch {
      return url;
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  private async resolveNovelsCovers(
    novels: Plugin.NovelItem[],
  ): Promise<Plugin.NovelItem[]> {
    await Promise.all(
      novels.map(async novel => {
        if (novel.cover && novel.cover.startsWith('http')) {
          novel.cover = await this.resolveCoverAsDataUri(novel.cover);
        }
      }),
    );
    return novels;
  }

  private async fetchHtml(
    url: string,
    options?: { search?: boolean; notFoundCode?: PluginErrorCode },
  ): Promise<string> {
    try {
      const result = await fetchApi(url);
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
        waitForSelector: '.entry-content, article',
        timeoutMs: 20000,
        settleMs: 1500,
      });
      return result.ok && result.html ? result.html : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Chapter pages sit behind a Cloudflare challenge for plain requests, while
   * the site's own WordPress REST endpoint stays open and serves the same
   * rendered chapter body.
   */
  private async fetchRenderedChapter(
    slug: string,
  ): Promise<string | undefined> {
    let decoded = slug;
    try {
      decoded = decodeURIComponent(slug);
    } catch {
      // Keep malformed escape sequences as-is.
    }
    const response = await fetchApi(
      `${this.site}wp-json/wp/v2/posts?slug=${encodeURIComponent(decoded)}&_fields=content,excerpt`,
      { headers: { Accept: 'application/json' } },
    );
    if (!response.ok) return undefined;
    const posts = (await response.json()) as {
      content?: { rendered?: string };
      excerpt?: { rendered?: string };
    }[];
    const post = posts[0];
    // The site stores the opening passage in the excerpt; content is empty.
    // ponytail: excerpt is only the chapter opening; full text needs the page.
    return (
      post?.content?.rendered?.trim() ||
      post?.excerpt?.rendered?.trim() ||
      undefined
    );
  }

  parseNovels(loadedCheerio: CheerioAPI) {
    const novels: Plugin.NovelItem[] = [];

    loadedCheerio('.flexbox2-item').each((i, el) => {
      const novelName = loadedCheerio(el)
        .find('.flexbox2-title span')
        .first()
        .text();
      const novelCover = loadedCheerio(el).find('img').attr('src');
      const novelUrl = loadedCheerio(el)
        .find('.flexbox2-content > a')
        .attr('href');

      if (!novelUrl) return;

      novels.push({
        name: novelName,
        cover: novelCover,
        path: novelUrl.replace(this.site, ''),
      });
    });

    return novels;
  }

  async popularNovels(
    page: number,
    {
      filters,
      showLatestNovels,
    }: Plugin.PopularNovelsOptions<typeof this.filters>,
  ): Promise<Plugin.NovelItem[]> {
    const sort = showLatestNovels ? 'update' : filters?.sort?.value || 'rating';
    let link = `${this.site}advanced-search/page/${page}/?title&author&yearx`;
    link += `&status=${filters?.status?.value || ''}`;
    link += `&type=${filters?.type?.value || ''}`;
    link += `&order=${sort}`;

    if (filters?.lang?.value?.length)
      link += filters.lang.value.map(i => `&country[]=${i}`).join('');
    if (filters?.genre?.value?.length)
      link += filters.genre.value.map(i => `&genre[]=${i}`).join('');

    const body = await this.fetchHtml(link);

    const loadedCheerio = parseHTML(body);
    return await this.resolveNovelsCovers(this.parseNovels(loadedCheerio));
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const body = await this.fetchHtml(this.site + novelPath, {
      notFoundCode: PluginError.NovelNotFound,
    });

    const loadedCheerio = parseHTML(body);
    loadedCheerio('.series-synops div').remove();

    const novel: Plugin.SourceNovel = {
      path: novelPath,
      name: loadedCheerio('.series-title h2').text().trim() || 'Untitled',
      cover: loadedCheerio('.series-thumb img').attr('src'),
      author: loadedCheerio(".series-infolist > li b:contains('Author') +")
        .text()
        .trim(),
      status: loadedCheerio('.status').text().trim(),
      summary: loadedCheerio('.series-synops').text().trim(),
      chapters: [],
    };

    novel.genres = loadedCheerio('.series-genres')
      .children('a')
      .map((i, el) => loadedCheerio(el).text())
      .toArray()
      .join(',');

    const imageTitle = novel.cover
      ?.split('/')
      .pop()
      ?.split('-')
      .join(' ')
      .split('.')[0];
    const chapterTitle = novel.name
      .replace(/\(LN\)|\(WN\)/, '')
      .split(',')[0]
      .trim();
    const chapter: Plugin.ChapterItem[] = [];

    loadedCheerio('.series-flexright li').each((i, el) => {
      const chapterName = loadedCheerio(el)
        .find('a span')
        .first()
        .text()
        .replace(chapterTitle, '')
        .replace(imageTitle!, '')
        .replace(/Bahasa Indonesia/, '')
        .replace(/\s+/g, ' ')
        .trim();

      const releaseDate = loadedCheerio(el)
        .find('.date')
        .text()
        .trim()
        .split('/')
        .map(x => Number(x));

      const chapterUrl = loadedCheerio(el).find('a').attr('href');

      if (!chapterUrl) return;

      chapter.push({
        name: chapterName,
        releaseTime: new Date(
          releaseDate[2],
          releaseDate[1],
          releaseDate[0],
        ).toISOString(),
        path: chapterUrl.replace(this.site, ''),
      });
    });

    if (novel.cover && novel.cover.startsWith('http')) {
      novel.cover = await this.resolveCoverAsDataUri(novel.cover);
    }

    novel.chapters = chapter.reverse();

    return novel;
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const url = /^https?:\/\//i.test(chapterPath)
      ? chapterPath
      : this.site + chapterPath.replace(/^\/+/, '');
    const slug = chapterPath
      .split(/[?#]/)[0]
      .replace(/\/+$/, '')
      .split('/')
      .pop();

    // Full chapter lives only on the page itself (REST content is empty;
    // excerpt is just the opening). Scraping goes through fetchHtml, which
    // falls back to WebView when Cloudflare blocks the request.
    let body: string;
    try {
      body = await this.fetchHtml(url, {
        notFoundCode: PluginError.ChapterNotFound,
      });
    } catch (error) {
      const code = (error as { code?: PluginErrorCode }).code;
      if (
        slug &&
        (code === PluginError.Captcha || code === PluginError.Cloudflare)
      ) {
        const rendered = await this.fetchRenderedChapter(slug).catch(
          () => undefined,
        );
        if (rendered) {
          const $ = parseHTML(rendered);
          $(`p:contains('${PROMO_TEXT}')`).remove();
          const chapterText = sanitizeContent($, $('body'), { baseUrl: url });
          if (chapterText) return chapterText;
        }
      }
      throw error;
    }

    const loadedCheerio = parseHTML(body);
    // Inline ad blocks (adsbygoogle scripts, <ins> slots, sticky-ad styles) sit inside the chapter body on some layouts.
    loadedCheerio('script, style, ins, noscript').remove();

    // Tier 1: themed content container — the obfuscated parent class marks the real chapter body when the site serves its full theme markup.
    for (const selector of CHAPTER_CONTENT_SELECTORS) {
      const content = loadedCheerio(selector).first();
      if (!content.length) continue;
      content.find(`p:contains('${PROMO_TEXT}')`).remove();
      const chapterText = sanitizeContent(loadedCheerio, content, {
        baseUrl: url,
      });
      if (chapterText) return chapterText;
    }

    // Tier 2: markdown-rendered chapters expose one paragraph per element.
    const paragraphs = loadedCheerio('p.ds-markdown-paragraph')
      .map((i, el) => {
        const para = loadedCheerio(el);
        if (para.text().includes(PROMO_TEXT)) return '';
        return para.toString();
      })
      .get()
      .join('');
    if (paragraphs.trim()) return sanitizeHtml(paragraphs, { baseUrl: url });

    // Tier 3 (last resort): the body is the first non-empty sibling between the top and bottom chapter navigation. Its wrapper class rotates, and an empty anti-scrape decoy div can sit in between.
    const legacy = loadedCheerio('.entry-pagination')
      .first()
      .nextUntil('.entry-pagination')
      .filter((i, el) => {
        const sibling = loadedCheerio(el);
        return !!sibling.text().trim() || sibling.find('img').length > 0;
      })
      .first();
    legacy.find(`p:contains('${PROMO_TEXT}')`).remove();
    // Older layouts open the body with an ad wrapper div whose class repeats around every ad slot; drop it only when it is empty, as on some layouts the first div is the text itself.
    const legacyInner = legacy.find('div').first();
    const legacyInnerClass = legacyInner.attr('class');
    if (
      legacyInnerClass &&
      !legacyInner.text().trim() &&
      !legacyInner.find('img').length
    )
      legacy.find(`.${legacyInnerClass.split(' ')[0]}`).remove();
    const legacyText = sanitizeContent(loadedCheerio, legacy, {
      baseUrl: url,
    });
    if (legacyText) return legacyText;

    // Last resort: the REST excerpt (chapter opening) beats an empty error.
    if (slug) {
      const rendered = await this.fetchRenderedChapter(slug).catch(
        () => undefined,
      );
      if (rendered) {
        const $ = parseHTML(rendered);
        $(`p:contains('${PROMO_TEXT}')`).remove();
        const chapterText = sanitizeContent($, $('body'), { baseUrl: url });
        if (chapterText) return chapterText;
      }
    }
    throw createPluginError(PluginError.EmptyContent, { url });
  }

  async searchNovels(
    searchTerm: string,
    page: number,
  ): Promise<Plugin.NovelItem[]> {
    const url = `${this.site}page/${page}/?s=${encodeURIComponent(searchTerm.trim())}`;
    const body = await this.fetchHtml(url, { search: true });

    const loadedCheerio = parseHTML(body);
    return await this.resolveNovelsCovers(this.parseNovels(loadedCheerio));
  }

  filters = {
    status: {
      value: '',
      label: 'Status',
      options: [
        { label: 'All', value: '' },
        { label: 'Ongoing', value: 'ongoing' },
        { label: 'Completed', value: 'completed' },
      ],
      type: FilterTypes.Picker,
    },
    type: {
      value: '',
      label: 'Type',
      options: [
        { label: 'All', value: '' },
        { label: 'Web Novel', value: 'Web+Novel' },
        { label: 'Light Novel', value: 'Light+Novel' },
      ],
      type: FilterTypes.Picker,
    },
    sort: {
      value: 'rating',
      label: 'Order By',
      options: [
        { label: 'A-Z', value: 'title' },
        { label: 'Z-A', value: 'titlereverse' },
        { label: 'Latest Update', value: 'update' },
        { label: 'Latest Added', value: 'latest' },
        { label: 'Popular', value: 'popular' },
        { label: 'Rating', value: 'rating' },
      ],
      type: FilterTypes.Picker,
    },
    lang: {
      value: ['china', 'jepang', 'korea', 'unknown'],
      label: 'Country',
      options: [
        { label: 'China', value: 'china' },
        { label: 'Jepang', value: 'jepang' },
        { label: 'Korea', value: 'korea' },
        { label: 'Unknown', value: 'unknown' },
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
        { label: 'Comedy', value: 'comedy' },
        { label: 'Drama', value: 'drama' },
        { label: 'Ecchi', value: 'ecchi' },
        { label: 'Fantasy', value: 'fantasy' },
        { label: 'Gender Bender', value: 'gender-bender' },
        { label: 'Harem', value: 'harem' },
        { label: 'Horror', value: 'horror' },
        { label: 'Josei', value: 'josei' },
        { label: 'Martial Arts', value: 'martial-arts' },
        { label: 'Mature', value: 'mature' },
        { label: 'Mecha', value: 'mecha' },
        { label: 'Mystery', value: 'mystery' },
        { label: 'Psychological', value: 'psychological' },
        { label: 'Romance', value: 'romance' },
        { label: 'School Life', value: 'school-life' },
        { label: 'Sci-fi', value: 'sci-fi' },
        { label: 'Seinen', value: 'seinen' },
        { label: 'Shoujo', value: 'shoujo' },
        { label: 'Shounen', value: 'shounen' },
        { label: 'Slice of Life', value: 'slice-of-life' },
        { label: 'Smut', value: 'smut' },
        { label: 'Supernatural', value: 'supernatural' },
        { label: 'Tragedy', value: 'tragedy' },
        { label: 'Wuxia', value: 'wuxia' },
        { label: 'Xianxia', value: 'xianxia' },
        { label: 'Xuanhuan', value: 'xuanhuan' },
      ],
      type: FilterTypes.CheckboxGroup,
    },
  } satisfies Filters;
}

export default new SakuraNovel();
