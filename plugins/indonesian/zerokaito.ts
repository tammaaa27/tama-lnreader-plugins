import { load as parseHTML } from 'cheerio';
import { fetchApi, fetchViaWebview } from '@libs/fetch';

import { Plugin } from '@/types/plugin';
import { NovelStatus } from '@libs/novelStatus';
import {
  assertNoChallenge,
  checkResponse,
  createPluginError,
  isPluginError,
  PluginError,
} from '@libs/pluginError';

/**
 * Keep chapter cleanup inside each plugin bundle. LNReader does not expose
 * the repository website's @libs/sanitize module to plugin runtimes.
 */
/**
 * Sanitize chapter HTML using the same safety rules as PlugNovIndo while
 * keeping the source-specific cleanup selector and LNReader bundle isolation.
 */
const sanitizeContent = (
  $: any,
  content: any,
  options?: { baseUrl?: string; remove?: string },
): string => {
  const allowedTags =
    'a, abbr, b, big, blockquote, br, center, cite, code, dd, del, dfn, div, dl, dt, em, figcaption, figure, font, h1, h2, h3, h4, h5, h6, hr, i, img, ins, kbd, li, mark, ol, p, pre, q, s, samp, small, source, span, strike, strong, sub, sup, table, tbody, td, tfoot, th, thead, tr, tt, u, ul, var, wbr';
  const isHiddenStyle = (style: string) =>
    /display\s*:\s*none|visibility\s*:\s*hidden|(?:opacity|font-size)\s*:\s*0*\.?0+(?:[a-z]+|%)?(?=\s*(?:;|$|!))/i.test(
      style,
    );

  if (options?.remove) content.find(options.remove).remove();
  content.find('script, style, ins, noscript, iframe').remove();

  if (options?.baseUrl) {
    content.find('img').each((_: number, el: any) => {
      const node = $(el);
      const src = node.attr('src') || '';
      if (!src || src.startsWith('data:')) return;
      if (src.startsWith('//')) {
        node.attr('src', `https:${src}`);
      } else if (!/^[a-z][a-z\d+.-]*:/i.test(src)) {
        try {
          node.attr('src', new URL(src, options.baseUrl).href);
        } catch {
          // Keep the source URL if it cannot be resolved.
        }
      }
    });
  }

  content.find('[hidden]').remove();
  content.find('[style]').each((_: number, el: any) => {
    const node = $(el);
    if (isHiddenStyle(node.attr('style') || '')) node.remove();
  });

  // Unwrap unsupported elements instead of dropping their readable text.
  let unsupported = content.find('*').not(allowedTags);
  while (unsupported.length) {
    unsupported.each((_: number, el: any) => {
      const node = $(el);
      node.replaceWith(node.html() || '');
    });
    unsupported = content.find('*').not(allowedTags);
  }

  // Remove empty layout wrappers left behind by advertisements.
  const divs = content.find('div').toArray().reverse();
  for (const el of divs) {
    const node = $(el);
    if (!node.children().length && !node.text().trim()) node.remove();
  }

  content.find('*').each((_: number, el: any) => {
    const node = $(el);
    for (const name of Object.keys(el.attribs || {})) {
      if (/^on/i.test(name)) {
        node.removeAttr(name);
        continue;
      }
      if (name === 'href' || name === 'src') {
        const value = String(el.attribs[name] || '')
          .split('')
          .filter((char: string) => char.charCodeAt(0) > 32)
          .join('')
          .toLowerCase();
        if (
          /^(javascript|vbscript):/.test(value) ||
          (value.startsWith('data:') && !value.startsWith('data:image/'))
        ) {
          node.removeAttr(name);
          continue;
        }
      }
      if (
        el.attribs[name] &&
        !/^[A-Za-z_:][A-Za-z0-9_.:-]*$/.test(name)
      ) {
        node.removeAttr(name);
      }
    }
  });

  return (content.html() || '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, '')
    .trim();
};

const fetchChapterHtml = async (
  url: string,
  fetchHtml: () => Promise<string>,
): Promise<string> => {
  try {
    return await fetchHtml();
  } catch (error) {
    const failure = error as { status?: number; code?: string };
    if (
      failure.status !== 406 &&
      failure.code !== PluginError.Captcha &&
      failure.code !== PluginError.Cloudflare
    ) {
      throw error;
    }
    const result = await fetchViaWebview(url, {
      waitForSelector:
        'body, .post-body.entry-content, .chapter-reader-body, article',
      timeoutMs: 45000,
      settleMs: 2500,
    });
    if (!result?.html) throw error;
    assertNoChallenge(result.html, url, url);
    return result.html;
  }
};

const SITE = 'https://zerokaito.blogspot.com';
const LIST_PAGE = 30;
// Blogger renders a different template per user agent and the mobile one has
// no article markup at all, which left search and detail empty inside the app
// while the JSON feed kept working. A desktop UA keeps the HTML predictable.
const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
};
// `content` carries the whole post, so the index post can be read straight
// from the feed instead of opening one page per candidate.
const FEED_FIELDS =
  'entry(title,link,category,published,media$thumbnail,content)';
const FEED_PAGE = 150;
const MAX_FEED_PAGES = 40;

const collapse = (text: string) => text.replace(/\s+/g, ' ').trim();

// Remove only an exact title repeated as two identical halves.
const displayTitle = (value: string): string => {
  const title = collapse(value);
  const words = title.split(' ');
  if (words.length >= 4 && words.length % 2 === 0) {
    const midpoint = words.length / 2;
    const first = words.slice(0, midpoint).join(' ');
    const second = words.slice(midpoint).join(' ');
    if (first.toLocaleLowerCase() === second.toLocaleLowerCase()) return first;
  }
  return title;
};

// Feed thumbnails are 72px; Blogger serves a bigger rendition of the same file.
const hdCover = (url?: string) =>
  url ? url.replace(/\/(?:s|w)\d+(?:-[^/]*)?\/([^/]+)$/, '/s640/$1') : '';

// Titles that mark a real chapter post. The series index post (the one that
// carries the synopsis) never matches, so it can be told apart from chapters.
const CHAPTER_TITLE =
  /chapter|bab|prolog|prelude|epilog|interlude|ilustrasi|illustrasi|afterword|oneshot|jilid|volume|\bvol\b|kata penutup|prekuel|prequel|selingan|side story|bonus/i;

// Labels that describe a post, not a series. Kaito tags every post of a
// finished series with "Tamat" and its English releases with "English", so the
// first category is often not the series name.
const STATUS_LABEL =
  /^(tamat|completed|complete|ongoing|berjalan|hiatus|dropped|drop|english|indonesia|oneshot|ln|wn)$/i;

const GENERIC_LABELS = new Set([
  'novel', 'light novel', 'web novel', 'ln', 'wn', 'manga', 'manhwa',
  'action', 'adventure', 'comedy', 'drama', 'fantasy', 'horror', 'romance',
  'sci-fi', 'science fiction', 'slice of life', 'supernatural', 'mystery',
  'psychological', 'school life', 'seinen', 'shoujo', 'shounen', 'josei',
  'martial arts', 'historical', 'mecha', 'tragedy', 'gender bender',
  'isekai', 'reincarnation', 'cultivation', 'xianxia', 'xuanhuan',
]);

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
  `(?=(?:${META_NAMES})\s*:|Daftar isi|List Volume|Baca Juga|` +
  'Volume\s*\\d|Chapter\s*\\d|Prolog|Epilog|Ilustrasi|[I|]lustrasi|' +
  '\\[Tamat\\]|\\(Tamat\\)|$)';

// 2018-era posts wrap every field in <span>/<td> instead of <p>, so the
// paragraph walk finds nothing; match the flattened text instead.
const metaText = (plain: string, label: string): string => {
  const match = plain.match(
    new RegExp(`(?:${label})\s*:\s*([^]*?)${META_TAIL}`, 'i'),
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

type FeedEntry = {
  title: { $t: string };
  published?: { $t: string };
  content?: { $t: string };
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

const safeDecode = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

// The app may hand back a label encoded as %20, as +, or double-encoded.
const normalizeLabel = (raw: string) =>
  safeDecode(safeDecode(raw.replace(/\+/g, ' ')))
    .replace(/\s+/g, ' ')
    .trim();

const isStatusLabel = (term: string) =>
  STATUS_LABEL.test(term.replace(/[[\]]/g, '').trim());

// Kaito stores the series name in one of the categories; the others are status
// or language tags added by the translator.
const entryLabel = (entry: FeedEntry): string => {
  const terms = (entry.category || [])
    .map(category => normalizeLabel(category.term))
    .filter(Boolean);
  const candidates = terms.filter(
    term =>
      !isStatusLabel(term) &&
      !GENERIC_LABELS.has(term.toLowerCase().replace(/\s+/g, ' ').trim()),
  );
  const postTitle = collapse(entry.title.$t).toLowerCase();
  // Prefer the label that corresponds to the index post's own title when
  // genre/category labels happen to appear before the series label.
  const titleMatch = candidates.find(term => {
    const key = term.toLowerCase();
    return postTitle.includes(key) || key.includes(postTitle);
  });
  return titleMatch || candidates[0] || '';
};

const catalogueEntryLabel = (entry: FeedEntry): string => {
  const title = collapse(entry.title.$t);
  if (CHAPTER_TITLE.test(title)) return '';
  const content = entry.content?.$t || '';
  // Index posts carry a synopsis. If an older feed omits content, retain the
  // non-chapter fallback rather than dropping an otherwise valid series.
  if (content && !/sinopsis/i.test(content)) return '';
  return entryLabel(entry);
};

const entryLabels = (entry: FeedEntry): string[] =>
  (entry.category || []).map(category => normalizeLabel(category.term));

// Every series is a Blogger label, so the label path stays valid even when a
// chapter post is renamed or deleted (post paths do not).
const labelPath = (label: string) =>
  `/search/label/${encodeURIComponent(label)}`;

const labelFromPath = (path: string): string => {
  const match = path.match(/\/search\/label\/([^?#]+)/i);
  return match ? normalizeLabel(match[1]) : '';
};

const cleanTitle = (title: string) =>
  collapse(title)
    .replace(/\s*Bahasa Indonesia\s*$/i, '')
    .trim();

const toDate = (text?: string): string | undefined => {
  if (!text) return undefined;
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return undefined;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

type IndexMeta = {
  summary?: string;
  genres?: string;
  author?: string;
  artist?: string;
  status: string;
};

// Index posts list the metadata as plain paragraphs, with the value either
// inline ("Author(s):Sansan Sun") or in the paragraph right below the heading.
// The scope is the post body on a page, or the whole fragment from a feed.
const metaFromIndex = ($: ReturnType<typeof parseHTML>): IndexMeta => {
  const body = $('.post-body.entry-content').first();
  // A feed entry is a bare fragment, so fall back to the wrapping body element.
  const scope = body.length ? body : $('body');
  const paras: { text: string; hasLink: boolean }[] = [];
  scope.find('p').each((_, el) => {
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
  const plain = collapse(scope.text());
  const needsFallback = !parts.length && !genres && !statusText;
  const fallbackGenre = needsFallback
    ? metaText(plain, 'Genre') || genresBeforeAuthor(plain)
    : '';
  const fallbackSummary = needsFallback ? metaText(plain, 'Sinopsis') : '';
  const fallbackStatus = needsFallback ? metaText(plain, 'Status') : '';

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
      statusText || fallbackStatus,
    )
      ? NovelStatus.Completed
      : statusText || fallbackStatus
        ? NovelStatus.Ongoing
        : NovelStatus.Unknown,
  };
};

type IndexPost = {
  path: string;
  $: ReturnType<typeof parseHTML>;
  thumbnail?: string;
};

// The index post is the only non-chapter post whose body carries a synopsis.
// Feeds send its content inline, so the usual case costs no extra request;
// older feeds omit `content`, hence the small bounded fallback.
const pickIndex = async (
  entries: FeedEntry[],
  fetchPage: (path: string) => Promise<string>,
): Promise<IndexPost | undefined> => {
  const candidates = entries
    .filter(entry => !CHAPTER_TITLE.test(collapse(entry.title.$t)))
    .sort((a, b) =>
      (a.published?.$t || '').localeCompare(b.published?.$t || ''),
    );

  for (let rank = 0; rank < candidates.length; rank++) {
    const entry = candidates[rank];
    if (rank >= 10) break;
    const content = entry.content?.$t || '';
    if (!content) continue;
    const $ = parseHTML(content);
    if (!/sinopsis/i.test(collapse($.root().text()))) continue;
    return {
      path: entryPath(entry),
      $,
      thumbnail: hdCover(entry.media$thumbnail?.url),
    };
  }

  for (let rank = 0; rank < candidates.length; rank++) {
    const entry = candidates[rank];
    if (rank >= 3) break;
    const path = entryPath(entry);
    const body = await fetchPage(path).catch(() => '');
    if (!body) continue;
    const $ = parseHTML(body);
    const text = collapse($('.post-body.entry-content').first().text());
    if (!/sinopsis/i.test(text)) continue;
    return {
      path,
      $,
      thumbnail: hdCover(entry.media$thumbnail?.url),
    };
  }

  return undefined;
};

const catalogue = {
  items: [] as Plugin.NovelItem[],
  byLabel: new Map<string, Plugin.NovelItem>(),
  // Oldest post seen per label. That post is the series index, whose thumbnail
  // is the actual cover instead of an illustration pulled from a chapter.
  oldest: new Map<string, string>(),
  start: 1,
  done: false,
};

// Global search ranking. Kept inline: plugins cannot share a local module.
const searchKey = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9\u3040-\u30ff\u3400-\u9fff\uac00-\ud7a3]+/g, ' ')
    .trim();

// True when two words differ by at most one typo.
const nearWord = (a: string, b: string) => {
  if (a.length < 4 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return (
    a.slice(i + 1) === b.slice(i + 1) ||
    a.slice(i + 1) === b.slice(i) ||
    a.slice(i) === b.slice(i + 1) ||
    (a[i] === b[i + 1] &&
      a[i + 1] === b[i] &&
      a.slice(i + 2) === b.slice(i + 2))
  );
};

const searchScore = (title: string, term: string): number => {
  const name = searchKey(title);
  const query = searchKey(term);
  if (!name || !query) return 0;
  if (name === query) return 100;
  if (name.indexOf(query) === 0) return 85;
  if ((' ' + name).indexOf(' ' + query) >= 0) return 75;
  const words = name.split(' ');
  const tokens = query.split(' ');
  const starts = (token: string) => words.some(w => w.indexOf(token) === 0);
  if (tokens.every(starts)) return 65;
  const joined = query.replace(/ /g, '');
  if (joined.length >= 3 && name.replace(/ /g, '').indexOf(joined) >= 0)
    return 55;
  if (tokens.every(t => name.indexOf(t) >= 0)) return 45;
  if (tokens.every(t => starts(t) || words.some(w => nearWord(t, w))))
    return 35;
  return 0;
};

const rankByTitle = (
  items: Plugin.NovelItem[],
  term: string,
): Plugin.NovelItem[] => {
  const seen: Record<string, boolean> = {};
  return items
    .filter(item => {
      if (!item.path || seen[item.path]) return false;
      seen[item.path] = true;
      return true;
    })
    .map(item => ({ item, score: searchScore(item.name, term) }))
    .filter(result => result.score > 0)
    .sort(
      (a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name),
    )
    .map(result => result.item);
};

class ZeroKaitoPlugin implements Plugin.PluginBase {
  id = 'zerokaito.blogspot.com';
  name = 'Zero Kaito';
  // Query keeps the icon URL stable per artwork: the app caches bitmaps by URL.
  icon = 'zerokaito.png';
  site = SITE;
  version = '1.0.13';

  private async fetchHtml(url: string, isSearch = false): Promise<string> {
    // A cold connection to Blogger sometimes dies before the TLS handshake
    // finishes; one retry is enough to hide that.
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await fetchApi(url, { headers: HEADERS });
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
    // A label feed lives under a path segment, so `-/label` must not follow `?`,
    // otherwise Blogger rejects the URL and every chapter list comes back empty.
    return params.startsWith('-/')
      ? `${SITE}/feeds/posts/default/${params}`
      : `${SITE}/feeds/posts/default?${params}`;
  }

  // The feed answers with ~10 entries by default, so walk it by start-index.
  private async feedPosts(label: string): Promise<FeedEntry[]> {
    const entries: FeedEntry[] = [];
    let start = 1;
    for (let page = 0; page < MAX_FEED_PAGES; page++) {
      const batch = await this.fetchFeed(
        this.feedUrl(
          `-/${encodeURIComponent(label)}?alt=json&max-results=${FEED_PAGE}` +
            `&start-index=${start}&fields=${FEED_FIELDS}`,
        ),
      );
      if (!batch.length) break;
      entries.push(...batch);
      start += batch.length;
      // Do NOT break on short page; Blogger may return partial pages mid-feed.
      // Only stop when feed is empty or we hit the page limit.
    }
    return entries;
  }

  private seriesItems(entries: FeedEntry[]): Plugin.NovelItem[] {
    const items: Plugin.NovelItem[] = [];
    const seen = new Set<string>();
    for (const entry of entries) {
      const label = catalogueEntryLabel(entry);
      if (!label || seen.has(label)) continue;
      seen.add(label);
      items.push({
        name: displayTitle(label),
        path: labelPath(label),
        cover: hdCover(entry.media$thumbnail?.url),
      });
    }
    return items;
  }

  // A post path saved by an older release may already be gone, so the label is
  // resolved from the path itself, then the entry feed, then the post page.
  private async resolveLabel(cleanPath: string): Promise<string> {
    const fromPath = labelFromPath(cleanPath);
    if (fromPath) return fromPath;

    const self = (
      await this.fetchFeed(
        this.feedUrl(
          `path=${encodeURIComponent(cleanPath)}&alt=json&fields=${FEED_FIELDS}`,
        ),
      ).catch(() => [] as FeedEntry[])
    )[0];
    if (self) return entryLabel(self);

    const page = await this.fetchHtml(this.resolveUrl(cleanPath)).catch(
      () => '',
    );
    if (!page) return '';
    const $ = parseHTML(page);
    const href = $('a[href*="/search/label/"]').first().attr('href') || '';
    return labelFromPath(href.replace(SITE, ''));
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
    for (const entry of entries) {
      const label = catalogueEntryLabel(entry);
      if (!label) continue;
      const date = entry.published?.$t || '';
      const cover = hdCover(entry.media$thumbnail?.url);
      const known = catalogue.byLabel.get(label);
      if (!known) {
        const item = { name: displayTitle(label), path: labelPath(label), cover };
        catalogue.byLabel.set(label, item);
        catalogue.oldest.set(label, date);
        catalogue.items.push(item);
        continue;
      }
      const oldest = catalogue.oldest.get(label) || '';
      if (date && (!oldest || date < oldest)) {
        catalogue.oldest.set(label, date);
        known.cover = cover || known.cover;
      }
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
    const label = await this.resolveLabel(cleanPath);
    if (!label) {
      throw createPluginError(PluginError.NovelNotFound, {
        url: this.resolveUrl(novelPath, true),
      });
    }

    const entries = await this.feedPosts(label);
    if (!entries.length) {
      throw createPluginError(PluginError.NovelNotFound, {
        url: this.resolveUrl(labelPath(label), true),
      });
    }

    // The index post carries the synopsis, so chapter posts can be told apart
    // from it and the metadata can be read from one document.
    const index = await pickIndex(entries, path =>
      this.fetchHtml(this.resolveUrl(path)),
    );
    const meta = index ? metaFromIndex(index.$) : undefined;
    const pageCover = index
      ? hdCover(
          index.$('img').first().attr('src') ||
            index.$('img').first().attr('data-src'),
        )
      : '';

    // The feed is newest-first; reverse it into reading order.
    const seen = new Set<string>();
    const chapters: Plugin.ChapterItem[] = [];
    for (const entry of [...entries].reverse()) {
      const path = entryPath(entry);
      if (!path || path === index?.path || seen.has(path)) continue;
      seen.add(path);
      // Chapter numbers repeat across volumes, so they cannot be the identity.
      chapters.push({
        name: cleanTitle(entry.title.$t),
        path,
        chapterNumber: chapters.length + 1,
        releaseTime: toDate(entry.published?.$t),
      });
    }

    if (!chapters.length) {
      // A series with no readable chapter is a real failure, not an empty page.
      throw createPluginError(PluginError.EmptyContent, {
        url: this.resolveUrl(labelPath(label)),
      });
    }

    // Kaito marks finished series with a "Tamat" label on every post, which is
    // the only status hint on posts whose index has no Status line.
    const doneLabel = entries.some(entry =>
      entryLabels(entry).some(
        term => isStatusLabel(term) && /tamat|complete/i.test(term),
      ),
    );
    const status =
      meta?.status && meta.status !== NovelStatus.Unknown
        ? meta.status
        : doneLabel
          ? NovelStatus.Completed
          : NovelStatus.Unknown;

    const oldest = [...entries].sort((a, b) =>
      (a.published?.$t || '').localeCompare(b.published?.$t || ''),
    )[0];

    return {
      name: label,
      // The app stores the novel under the path it opened, so keep it stable.
      path: novelPath,
      cover:
        pageCover ||
        index?.thumbnail ||
        hdCover(oldest?.media$thumbnail?.url) ||
        '',
      author: meta?.author,
      artist: meta?.artist,
      summary: meta?.summary,
      genres: meta?.genres,
      status,
      chapters,
    };
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const url = this.resolveUrl(chapterPath);
    const body = await fetchChapterHtml(url, () => this.fetchHtml(url));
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

  // The site search page is rendered by the theme, but the feed answers the
  // same query with stable JSON, so results do not depend on the template.
  async searchNovels(
    searchTerm: string,
    pageNo: number,
  ): Promise<Plugin.NovelItem[]> {
    const term = searchTerm.trim().replace(/\s+/g, ' ');
    if (!term) return [];

    let failure: unknown;
    const entries = await this.fetchFeed(
      this.feedUrl(
        `q=${encodeURIComponent(term)}&alt=json&max-results=150&fields=${FEED_FIELDS}`,
      ),
      true,
    ).catch(error => {
      failure = error;
      return [] as FeedEntry[];
    });
    const remote = this.seriesItems(entries);
    let ranked = rankByTitle(remote.concat(catalogue.items), term);
    // Reading the whole catalogue is slow: only when no title matched so far.
    if (!ranked.length) {
      try {
        while (!catalogue.done) await this.extendCatalogue();
      } catch (error) {
        failure = error;
      }
      ranked = rankByTitle(remote.concat(catalogue.items), term);
    }
    // Report an unreachable site as an error, not as "no results".
    if (!ranked.length && failure) throw failure;

    const offset = (Math.max(1, pageNo) - 1) * LIST_PAGE;
    return ranked.slice(offset, offset + LIST_PAGE);
  }

  resolveUrl = (path: string, _isNovel?: boolean): string => {
    if (path.startsWith('http')) return path;
    return `${SITE}${path.startsWith('/') ? '' : '/'}${path}`;
  };
}

export default new ZeroKaitoPlugin();
