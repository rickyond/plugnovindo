import { load as parseHTML } from 'cheerio';
import { fetchApi } from '@libs/fetch';
import { sanitizeContent } from '@libs/sanitize';
import { Plugin } from '@/types/plugin';
import { NovelStatus } from '@libs/novelStatus';
import {
  assertNoChallenge,
  checkResponse,
  createPluginError,
  isPluginError,
  PluginError,
} from '@libs/pluginError';

const SITE = 'https://zerokaito.blogspot.com';
const LIST_PAGE = 30;
// Blogger answers a feed request with ~10 entries whatever max-results says,
// but its label and search pages render up to 150 posts.
const FEED_FIELDS = 'entry(title,link,category,published,media$thumbnail)';
const LISTING_PAGE = 150;
const MAX_LISTING_PAGES = 20;

// Titles that mark a real chapter post. The series index post (the one that
// carries the synopsis) never matches, so it can be told apart from chapters.
const CHAPTER_TITLE =
  /chapter|bab|prolog|prelude|epilog|interlude|ilustrasi|illustrasi|afterword|oneshot|jilid|volume|\bvol\b|kata penutup|prekuel|prequel|selingan|side story/i;

// Metadata headings used by the index posts, written either inline
// ("Author(s):Sansan Sun") or with the value on the next paragraph.
// The colon is optional: some posts write a bare "Author(s)" heading.
const META_LABEL =
  /^(judul|alternatif|alternate title|japanese title|genre|genres|author|artist|illustrator|ilustrator|status|type|tahun rilis|year|source|sumber|sinopsis)\b/i;

// A bare heading is short; a synopsis sentence that starts with the same word
// is long, so it is not mistaken for a label.
const isMetaHeading = (text: string) =>
  META_LABEL.test(text) && (text.includes(':') || text.length <= 40);

// A paragraph that ends the synopsis block and starts the table of contents.
const TOC_LINE =
  /^(volume|jilid)\s*\d|^(chapter|bab|prolog|epilog|interlude|ilustrasi|afterword|kata penutup|prekuel|selingan|daftar)\b|\[pdf\]/i;

// Heading names shared by the paragraph walk and the flattened-text fallback.
const META_NAMES =
  'Judul|Alternatif|Alternate Title|Japanese Title|Genre|Author|Artist|' +
  'Illustrator|Ilustrator|Status(?: In COO)?|Type|Year|Tahun Rilis|Source|' +
  'Sumber|Sinopsis';

// Where a value stops: the next heading, or the table of contents itself.
const META_TAIL =
  `(?=(?:${META_NAMES})\\s*:|Daftar isi|List Volume|Baca Juga|` +
  'Volume\\s*\\d|Chapter\\s*\\d|Prolog|Epilog|Ilustrasi|[I|]lustrasi|' +
  '\\[Tamat\\]|\\(Tamat\\)|$)';

// 2018-era posts wrap every field in <span>/<td> instead of <p>, so the
// paragraph walk finds nothing; match the flattened text instead.
const metaText = (plain: string, label: string): string => {
  const match = plain.match(
    new RegExp(`(?:${label})\\s*:\\s*([^]*?)${META_TAIL}`, 'i'),
  );
  return match ? collapse(match[1]).replace(/[\s—–-]+$/, '') : '';
};

// Those same posts carry no "Genre:" heading; the list sits right before
// "Author" as the last comma-separated run of plain words.
const genresBeforeAuthor = (plain: string): string => {
  const index = plain.search(/(?:Author|Artist|Illustrator)\s*:/i);
  if (index <= 0) return '';
  const before = plain.slice(Math.max(0, index - 160), index).trim();
  const match = before.match(
    /([A-Za-z][A-Za-z0-9 /&'’-]*(?:,\s*[A-Za-z][A-Za-z0-9 /&'’-]*)+)\s*$/,
  );
  return match ? collapse(match[1]) : '';
};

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

type Post = {
  title: string;
  path: string;
  label?: string;
  date?: string;
  cover?: string;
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

const safeDecode = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

// Every series is a Blogger label, so the label path stays valid even when a
// chapter post is renamed or deleted (post paths do not).
const labelPath = (label: string) =>
  `/search/label/${encodeURIComponent(label)}`;

const cleanTitle = (title: string) =>
  collapse(title)
    .replace(/\s*Bahasa Indonesia\s*$/i, '')
    .trim();

type IndexMeta = {
  summary?: string;
  genres?: string;
  author?: string;
  artist?: string;
  status: string;
};

// Index posts list the metadata as plain paragraphs, with the value either
// inline ("Author(s):Sansan Sun") or in the paragraph right below the heading.
const metaFromIndex = ($: ReturnType<typeof parseHTML>): IndexMeta => {
  const body = $('.post-body.entry-content').first();
  const paras: { text: string; hasLink: boolean }[] = [];
  body.find('p').each((_, el) => {
    const node = $(el);
    const text = collapse(node.text());
    if (text) paras.push({ text, hasLink: node.find('a').length > 0 });
  });

  const find = (re: RegExp) =>
    paras.findIndex(para => re.test(para.text) && isMetaHeading(para.text));
  const value = (re: RegExp): string => {
    const index = find(re);
    if (index < 0) return '';
    const inline = collapse(paras[index].text.replace(re, ''));
    if (inline) return inline;
    const next = paras[index + 1];
    return next && !isMetaHeading(next.text) ? next.text : '';
  };

  let genres = value(/^genres?\s*:?\s*/i);
  if (!genres) {
    // Older posts have no "Genre:" heading; the list sits right above "Author".
    const authorIndex = find(/^author(?:\(s\))?\s*:?\s*/i);
    const above = authorIndex > 0 ? paras[authorIndex - 1]?.text : '';
    if (
      above &&
      !isMetaHeading(above) &&
      above.length < 120 &&
      /,/.test(above)
    ) {
      genres = above;
    }
  }

  const synopsisIndex = find(/^sinopsis\b/i);
  const parts: string[] = [];
  if (synopsisIndex >= 0) {
    const inline = collapse(
      paras[synopsisIndex].text.replace(/^sinopsis\s*:?\s*/i, ''),
    );
    if (inline) parts.push(inline);
    for (let i = synopsisIndex + 1; i < paras.length; i++) {
      const para = paras[i];
      if (para.hasLink || isMetaHeading(para.text) || TOC_LINE.test(para.text))
        break;
      parts.push(para.text);
    }
  }

  const statusText = value(/^status\s*:?\s*/i);

  // Layouts without <p> leave every field empty; retry on the flat text.
  const plain = collapse(body.text());
  const needsFallback = !parts.length && !genres && !statusText;
  const fallbackGenre = needsFallback
    ? metaText(plain, 'Genre') || genresBeforeAuthor(plain)
    : '';
  const fallbackSummary = needsFallback ? metaText(plain, 'Sinopsis') : '';

  return {
    summary: parts.length ? parts.join('\n\n') : fallbackSummary || undefined,
    genres: genres || fallbackGenre || undefined,
    author:
      value(/^author(?:\(s\))?\s*:?\s*/i) ||
      (needsFallback ? metaText(plain, 'Author') : '') ||
      undefined,
    artist:
      value(/^(?:artist|illustrator|ilustrator)(?:\(s\))?\s*:?\s*/i) ||
      (needsFallback ? metaText(plain, 'Artist|Illustrator|Ilustrator') : '') ||
      undefined,
    status: /complete|completed|tamat|selesai|ended/i.test(
      statusText || (needsFallback ? metaText(plain, 'Status') : ''),
    )
      ? NovelStatus.Completed
      : statusText || metaText(plain, 'Status')
        ? NovelStatus.Ongoing
        : NovelStatus.Unknown,
  };
};

// The index post is the only non-chapter post whose body carries a synopsis;
// try the oldest few candidates so a side-story post is never mistaken for it.
// The markup splits the heading across spans ("Sinopsis</span><span>:"), so the
// check must look at the parsed text, never at the raw HTML.
const pickIndex = async (
  posts: Post[],
  fetch: (url: string) => Promise<string>,
): Promise<{ post: Post; body: string } | undefined> => {
  const candidates = posts
    .filter(post => !CHAPTER_TITLE.test(post.title))
    .sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  for (const post of candidates.slice(0, 3)) {
    const body = await fetch(post.path).catch(() => '');
    if (!body) continue;
    const $ = parseHTML(body);
    const text = collapse($('.post-body.entry-content').first().text());
    if (/sinopsis/i.test(text)) return { post, body };
  }
  return undefined;
};

// The theme renders every label/search hit as an <article> card, so one page
// exposes far more posts than the JSON feed does.
const olderPageUrl = (url: string, posts: Post[]): string => {
  const oldest = posts
    .map(post => post.date)
    .filter((date): date is string => Boolean(date))
    .sort()[0];
  if (!oldest) return '';
  const date = new Date(oldest);
  if (Number.isNaN(date.getTime())) return '';
  date.setSeconds(date.getSeconds() - 1);
  // Blogger accepts seconds but not the milliseconds toISOString() adds.
  const boundary = date.toISOString().replace(/\.\d{3}Z$/, 'Z');
  return `${url}&updated-max=${encodeURIComponent(boundary)}`;
};

const catalogue = {
  items: [] as Plugin.NovelItem[],
  names: new Set<string>(),
  start: 1,
  done: false,
};

class ZeroKaitoPlugin implements Plugin.PluginBase {
  id = 'zerokaito.blogspot.com';
  name = 'Kaito Novel';
  // Query keeps the icon URL stable per artwork: the app caches bitmaps by URL.
  icon = 'src/id/zerokaito/icon.png?v=4';
  site = SITE;
  version = '1.0.5';

  private async fetchHtml(url: string, isSearch = false): Promise<string> {
    // A cold connection to Blogger sometimes dies before the TLS handshake
    // finishes; one retry is enough to hide that.
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await fetchApi(url);
        checkResponse(res, { search: isSearch });
        const text = await res.text();
        assertNoChallenge(text);
        return text;
      } catch (error) {
        if (attempt >= 2 || isPluginError(error)) throw error;
      }
    }
  }

  private async fetchFeed(url: string, isSearch = false): Promise<FeedEntry[]> {
    const text = await this.fetchHtml(url, isSearch);
    let json: FeedJson;
    try {
      json = JSON.parse(text) as FeedJson;
    } catch {
      throw createPluginError(PluginError.InvalidResponse, { url });
    }
    return json.feed?.entry || [];
  }

  private feedUrl(params: string): string {
    return `${SITE}/feeds/posts/default?${params}`;
  }

  private async listing(baseUrl: string): Promise<Post[]> {
    const separator = baseUrl.includes('?') ? '&' : '?';
    const first = `${baseUrl}${separator}max-results=${LISTING_PAGE}`;
    const posts = new Map<string, Post>();
    let url = first;
    for (let page = 0; page < MAX_LISTING_PAGES && url; page++) {
      const body = await this.fetchHtml(url);
      const $ = parseHTML(body);
      const found: Post[] = [];
      $('article.blog-post').each((_, el) => {
        const card = $(el);
        const link = card.find('a.entry-title-link').first();
        const path = (link.attr('href') || '').replace(SITE, '').split('?')[0];
        const title = collapse(link.text());
        if (!path || !title) return;
        found.push({
          title,
          path,
          label: collapse(card.find('.entry-tag').first().text()) || undefined,
          date: card.find('time').attr('datetime'),
          cover: hdCover(card.find('.entry-thumb').attr('data-image')),
        });
      });
      let added = 0;
      for (const post of found) {
        if (posts.has(post.path)) continue;
        posts.set(post.path, post);
        added++;
      }
      if (found.length < LISTING_PAGE || !added) break;
      const next = olderPageUrl(
        `${baseUrl}${separator}max-results=${LISTING_PAGE}`,
        found,
      );
      url = next;
    }
    return [...posts.values()];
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
        path: labelPath(label),
        cover: hdCover(entry.media$thumbnail?.url),
      });
    }
    return items;
  }

  private postItems(posts: Post[]): Plugin.NovelItem[] {
    const seen = new Set<string>();
    const items: Plugin.NovelItem[] = [];
    for (const post of posts) {
      if (!post.label || seen.has(post.label)) continue;
      seen.add(post.label);
      items.push({
        name: post.label,
        path: labelPath(post.label),
        cover: post.cover,
      });
    }
    return items;
  }

  // One feed page holds ~10 entries, so the catalogue grows page by page and
  // keeps its place instead of jumping 150 entries ahead.
  private async extendCatalogue(): Promise<void> {
    const entries = await this.fetchFeed(
      this.feedUrl(
        `alt=json&max-results=50&start-index=${catalogue.start}` +
          `&fields=${FEED_FIELDS}`,
      ),
    );
    if (!entries.length) {
      catalogue.done = true;
      return;
    }
    catalogue.start += entries.length;
    for (const item of this.seriesItems(entries)) {
      if (catalogue.names.has(item.name)) continue;
      catalogue.names.add(item.name);
      catalogue.items.push(item);
    }
  }

  async popularNovels(
    pageNo: number,
    _options: Plugin.PopularNovelsOptions,
  ): Promise<Plugin.NovelItem[]> {
    const offset = (pageNo - 1) * LIST_PAGE;
    while (!catalogue.done && catalogue.items.length < offset + LIST_PAGE) {
      await this.extendCatalogue();
    }
    return catalogue.items.slice(offset, offset + LIST_PAGE);
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const cleanPath = novelPath.split('?')[0];
    // The list uses stable label paths; library entries saved by older versions
    // still point at a post path, which the path= feed can resolve.
    const labelMatch = cleanPath.match(/\/search\/label\/(.+)$/i);
    let label = labelMatch ? safeDecode(labelMatch[1]) : '';

    if (!label) {
      const self = (
        await this.fetchFeed(
          this.feedUrl(
            `path=${encodeURIComponent(cleanPath)}&alt=json&fields=${FEED_FIELDS}`,
          ),
        )
      )[0];
      label = self ? entryLabel(self) : '';
    }

    if (!label) {
      throw createPluginError(PluginError.NovelNotFound, {
        url: this.resolveUrl(novelPath, true),
      });
    }

    const posts = await this.listing(
      `${SITE}/search/label/${encodeURIComponent(label)}`,
    );

    // The index post carries the synopsis, so chapter posts can be told apart
    // from it and the metadata can be read from one page.
    const index = await pickIndex(posts, path =>
      this.fetchHtml(this.resolveUrl(path)),
    );
    const $index = index ? parseHTML(index.body) : undefined;
    const meta = $index ? metaFromIndex($index) : undefined;
    const pageCover = $index
      ? hdCover($index('.post-body.entry-content img').first().attr('src'))
      : '';

    // The listing is newest-first; reverse it into reading order.
    const seen = new Set<string>();
    const chapters: Plugin.ChapterItem[] = [];
    for (const post of [...posts].reverse()) {
      if (post.path === index?.post.path || seen.has(post.path)) continue;
      seen.add(post.path);
      // Chapter numbers repeat across volumes, so they cannot be the identity.
      chapters.push({
        name: cleanTitle(post.title),
        path: post.path,
        chapterNumber: chapters.length + 1,
        releaseTime: toDate(post.date),
      });
    }

    return {
      name: label,
      // The app stores the novel under the path it opened, so keep it stable.
      path: novelPath,
      cover: pageCover || posts[0]?.cover || '',
      author: meta?.author,
      artist: meta?.artist,
      summary: meta?.summary,
      genres: meta?.genres,
      status: meta?.status || NovelStatus.Unknown,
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
    if (!term) return [];
    const posts = await this.listing(
      `${SITE}/search?q=${encodeURIComponent(term)}`,
    );
    const offset = (pageNo - 1) * LIST_PAGE;
    return this.postItems(posts).slice(offset, offset + LIST_PAGE);
  }

  resolveUrl = (path: string, _isNovel?: boolean): string => {
    if (path.startsWith('http')) return path;
    return `${SITE}${path.startsWith('/') ? '' : '/'}${path}`;
  };
}

export default new ZeroKaitoPlugin();
