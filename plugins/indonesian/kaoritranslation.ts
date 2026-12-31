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

const SITE = 'https://kaoritranslation.blogspot.com';
const LIST_PAGE = 30;
// Blogger caps feed pages well below max-results and the cap varies per feed,
// so always advance start-index by the number of entries actually returned.
const FEED_PAGE = 25;
const FEED_FIELDS = 'entry(title,link,category,published,media$thumbnail)';

// Labels that are not a series title.
const SKIP_LABELS = new Set([
  'event', 'events', 'info', 'pengumuman', 'tamat', 'completed', 'complete',
  'ongoing', 'berjalan', 'hiatus', 'dropped', 'drop', 'english', 'indonesia',
  'bahasa indonesia', 'ln', 'wn', 'novel', 'light novel', 'web novel',
  'action', 'adventure', 'comedy', 'drama', 'fantasy', 'horror', 'romance',
  'sci-fi', 'science fiction', 'slice of life', 'supernatural', 'mystery',
  'psychological', 'school life', 'seinen', 'shoujo', 'shounen', 'josei',
]);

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

// Blogger's q= is literal, so "Doraku" misses a title written "Dōraku";
// local matching compares deaccented text instead.
const deaccent = (text: string) =>
  text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');

// Blogger feed thumbnails are tiny (often 72px). Request the largest
// standard Blogger rendition instead of the feed-sized image. Handle both
// legacy path variants (/s72-c/name.jpg, /w72-h72/...) and modern
// query-style variants (...=s72-c).
const hdCover = (url?: string): string => {
  if (!url) return '';
  return url
    .replace(/\/(?:s|w)\d+(?:-[a-z0-9-]+)*(?=\/)/i, '/s1600')
    .replace(/=(?:s|w)\d+(?:-[a-z0-9-]+)*/i, '=s1600');
};

const stripIndexSuffix = (name: string) =>
  collapse(name)
    .replace(
      /\s*\[(LN|WN|Novel|Manga|Manhwa|Completed|Indonesia|Bahasa Indonesia)[^\]]*\]\s*/gi,
      ' ',
    )
    .replace(/\s{2,}/g, ' ')
    .trim();

const safeDecode = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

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
  /chapter|prolog|prelude|epilog|interlude|illustrasi|ilustrasi|afterword|oneshot|\bvol(?:ume)?\.?\s*\d+\b|\bv\d+\b/i.test(
    title,
  );

const entryPath = (entry?: FeedEntry) =>
  (entry?.link?.find(link => link.rel === 'alternate')?.href || '')
    .replace(SITE, '')
    .split('?')[0];

const entryLabel = (entry?: FeedEntry) =>
  (entry?.category || [])
    .map(category => collapse(category.term))
    .find(term => term && !SKIP_LABELS.has(term.toLowerCase())) || '';

// Every series is a Blogger label and the site has no server-rendered
// catalogue, so the list is assembled from two cheap feeds: the newest posts
// (which is the only way to see fresh series that lack a "Sinopsis" block) and
// Blogger's q= index, which returns one entry per series for most titles.
type Series = {
  label: string;
  latest: string;
  cover: string;
  index: string;
};

const catalogue = {
  series: new Map<string, Series>(),
  order: [] as string[],
  queryStart: 1,
  queryDone: false,
  seeded: false,
  listed: null as Series[] | null,
};

const seriesItem = (series: Series): Plugin.NovelItem => ({
  name: displayTitle(stripIndexSuffix(series.label) || series.label),
  path: `/search/label/${encodeURIComponent(series.label)}`,
  cover: series.cover,
});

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

class KaoriTranslationPlugin implements Plugin.PluginBase {
  id = 'kaoritranslation.blogspot.com';
  name = 'Kaori Translation';
  // Query keeps the icon URL stable per artwork: the app caches bitmaps by URL.
  icon = 'kaoritranslation.png';
  site = SITE;
  version = '1.1.13';

  // A cold connection to Blogger sometimes dies before the TLS handshake
  // finishes, which shows up as a raw fetch failure; one retry is enough.
  private async request(url: string, isSearch = false): Promise<string> {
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

  private async fetchHtml(url: string, isSearch = false): Promise<string> {
    return this.request(url, isSearch);
  }

  private async fetchFeedPage(
    url: string,
    isSearch = false,
  ): Promise<FeedEntry[]> {
    const text = await this.request(url, isSearch);
    let json: FeedJson;
    try {
      json = JSON.parse(text) as FeedJson;
    } catch {
      throw createPluginError(PluginError.InvalidResponse, { url });
    }
    return json.feed?.entry || [];
  }

  private takeEntries(entries: FeedEntry[]): void {
    for (const entry of entries) {
      // Chapter posts often carry a volume-specific label; only index posts
      // should introduce a series into the catalogue.
      if (isChapterTitle(entry.title.$t)) continue;
      const label = entryLabel(entry);
      if (!label) continue;
      let series = catalogue.series.get(label);
      if (!series) {
        series = { label, latest: '', cover: '', index: '' };
        catalogue.series.set(label, series);
        catalogue.order.push(label);
      }
      if (!isChapterTitle(entry.title.$t) && !series.index) {
        series.index = entryPath(entry);
      }
      if (!series.cover && entry.media$thumbnail?.url) {
        series.cover = hdCover(entry.media$thumbnail.url);
      }
      const published = entry.published?.$t || '';
      if (published > series.latest) series.latest = published;
    }
    catalogue.listed = null;
  }

  // Series that only ever got an index post still belong to the list; a
  // volume label ("Oregairu Vol 14") is not a series of its own.
  private listed(): Series[] {
    if (catalogue.listed) return catalogue.listed;
    const all = catalogue.order
      .map(label => catalogue.series.get(label))
      .filter((series): series is Series => {
        if (!series) return false;
        return !SKIP_LABELS.has(series.label.toLowerCase());
      });
    const kept = all.filter(series => {
      const base = series.label.replace(
        /\s+(?:vol(?:ume)?\.?|jilid|v)\s*\d+(?:\s*[-–]\s*\d+)?$/i,
        '',
      ).trim();
      // Remove only explicit volume variants when the base series exists.
      // Prefix-only filtering incorrectly hid real sequels and spin-offs.
      return (
        base.toLowerCase() === series.label.toLowerCase() ||
        !all.some(
          other =>
            other !== series &&
            other.label.toLowerCase() === base.toLowerCase(),
        )
      );
    });
    kept.sort((a, b) => b.latest.localeCompare(a.latest));
    // Two labels can clean up to the same title ("[LN] X" and "X").
    const names = new Set<string>();
    const unique = kept.filter(series => {
      const name = (
        stripIndexSuffix(series.label) || series.label
      ).toLowerCase();
      if (names.has(name)) return false;
      names.add(name);
      return true;
    });
    catalogue.listed = unique;
    return unique;
  }

  private async scanQuery(): Promise<void> {
    const entries = await this.fetchFeedPage(
      `${SITE}/feeds/posts/default?q=Sinopsis&alt=json&max-results=150` +
        `&start-index=${catalogue.queryStart}&fields=${FEED_FIELDS}`,
    );
    if (!entries.length) {
      catalogue.queryDone = true;
      return;
    }
    this.takeEntries(entries);
    catalogue.queryStart += entries.length;
  }

  // The newest posts are the only way to see a fresh series that has no
  // "Sinopsis" block yet, so one page of them is merged into the catalogue.
  private async scanLatest(): Promise<void> {
    const entries = await this.fetchFeedPage(
      `${SITE}/feeds/posts/default?alt=json&max-results=${FEED_PAGE}` +
        `&fields=${FEED_FIELDS}`,
    );
    this.takeEntries(entries);
  }

  // The q= index knows most series in one or two requests. With 43 entries
  // per page and 337 labels, the two sources above are the whole catalogue.
  private async ensureCatalogue(target: number): Promise<void> {
    if (!catalogue.seeded) {
      catalogue.seeded = true;
      await this.scanLatest();
    }
    while (!catalogue.queryDone && this.listed().length < target) {
      await this.scanQuery();
    }
  }

  async popularNovels(
    pageNo: number,
    _options: Plugin.PopularNovelsOptions,
  ): Promise<Plugin.NovelItem[]> {
    await this.ensureCatalogue(pageNo * LIST_PAGE);
    const offset = (pageNo - 1) * LIST_PAGE;
    return this.listed()
      .slice(offset, offset + LIST_PAGE)
      .map(seriesItem);
  }

  private matches(label: string, tokens: string[]): boolean {
    const haystack = deaccent(collapse(label).toLowerCase());
    return tokens.every(token => haystack.includes(token));
  }

  private seriesFromEntries(entries: FeedEntry[]): Plugin.NovelItem[] {
    const covers = new Map<string, string>();
    const labels: string[] = [];
    for (const entry of entries) {
      if (isChapterTitle(entry.title.$t)) continue;
      const label = entryLabel(entry);
      if (!label || covers.has(label) || SKIP_LABELS.has(label.toLowerCase())) {
        continue;
      }
      covers.set(label, hdCover(entry.media$thumbnail?.url));
      labels.push(label);
    }
    const kept = labels.filter(label => {
      const base = label.replace(
        /\s+(?:vol(?:ume)?\.?|jilid|v)\s*\d+(?:\s*[-–]\s*\d+)?$/i,
        '',
      ).trim();
      return (
        base.toLowerCase() === label.toLowerCase() ||
        !labels.some(
          other =>
            other !== label &&
            other.toLowerCase() === base.toLowerCase(),
        )
      );
    });
    return kept.map(label => ({
      name: displayTitle(stripIndexSuffix(label) || label),
      path: `/search/label/${encodeURIComponent(label)}`,
      cover: covers.get(label) || '',
    }));
  }

  async searchNovels(
    searchTerm: string,
    pageNo: number,
  ): Promise<Plugin.NovelItem[]> {
    const term = searchTerm.trim().replace(/\s+/g, ' ');
    if (!term) return [];

    let failure: unknown;
    const entries = await this.fetchFeedPage(
      `${SITE}/feeds/posts/default?q=${encodeURIComponent(term)}` +
        `&alt=json&max-results=150&fields=${FEED_FIELDS}`,
      true,
    ).catch(error => {
      failure = error;
      return [] as FeedEntry[];
    });
    // Search results may contain the series' actual index post even when
    // its label feed only exposes chapter posts. Cache those index URLs now:
    // parseNovel runs immediately after the user taps the result and can use
    // the exact post instead of trying to rediscover it from the label page.
    if (entries.length) this.takeEntries(entries);
    const remote = this.seriesFromEntries(entries);
    let ranked = rankByTitle(remote.concat(this.listed().map(seriesItem)), term);
    // Reading the whole catalogue is slow: only when no title matched so far.
    if (!ranked.length) {
      try {
        await this.ensureCatalogue(Number.MAX_SAFE_INTEGER);
      } catch (error) {
        failure = error;
      }
      ranked = rankByTitle(remote.concat(this.listed().map(seriesItem)), term);
    }
    // Report an unreachable site as an error, not as "no results".
    if (!ranked.length && failure) throw failure;

    const offset = (Math.max(1, pageNo) - 1) * LIST_PAGE;
    return ranked.slice(offset, offset + LIST_PAGE);
  }

  // Chapter posts sometimes live under a volume label while the index post
  // sits under the bare title, so a single label feed can miss every chapter.
  private async relatedLabels(label: string): Promise<string[]> {
    const base = collapse(label).toLowerCase();
    const labels = new Set<string>([label]);
    const related = (name: string) => {
      if (!name || name === label) return;
      const key = collapse(name).toLowerCase();
      if (key.startsWith(base) || base.startsWith(key)) labels.add(name);
    };
    catalogue.order.forEach(related);
    if (labels.size > 1) return Array.from(labels);

    const entries = await this.fetchFeedPage(
      `${SITE}/feeds/posts/default?q=${encodeURIComponent(label)}` +
        `&alt=json&max-results=${LIST_PAGE}&fields=${FEED_FIELDS}`,
    ).catch(() => [] as FeedEntry[]);
    entries.forEach(entry => related(entryLabel(entry)));
    return Array.from(labels);
  }

  private async labelPosts(label: string): Promise<FeedEntry[]> {
    const entries: FeedEntry[] = [];
    let start = 1;
    while (start <= 5000) {
      const page = await this.fetchFeedPage(
        `${SITE}/feeds/posts/default/-/${encodeURIComponent(label)}` +
          `?alt=json&max-results=${FEED_PAGE}&start-index=${start}` +
          `&fields=${FEED_FIELDS}`,
      );
      if (!page.length) break;
      entries.push(...page);
      start += page.length;
    }
    return entries;
  }

  // The index post lists every chapter as a link, so one page replaces a walk
  // through the label feed; volume headings give the links their context.
  private chaptersFromIndex(
    $: ReturnType<typeof parseHTML>,
  ): Plugin.ChapterItem[] {
    const postBody = $('.post-body.entry-content').first();
    const chapters: Plugin.ChapterItem[] = [];
    const seen = new Set<string>();
    let volume = '';
    postBody.find('*').each((_, el) => {
      const node = $(el);
      const tag = (el as { tagName?: string }).tagName?.toLowerCase() || '';
      // Volume headings are plain paragraphs on some posts and bold text on
      // others, so a heading is any link-free element that reads "Volume N".
      const heading = node.find('a').length
        ? null
        : collapse(node.text()).match(/^volume\s*(\d+)$/i);
      if (heading) volume = `Volume ${heading[1]}`;
      if (tag !== 'a') return;
      const text = collapse(node.text());
      const href = (node.attr('href') || '').replace(SITE, '').split('?')[0];
      if (!href.startsWith('/20') || !isChapterTitle(text) || seen.has(href)) {
        return;
      }
      seen.add(href);
      chapters.push({
        name: volume ? `${volume} ${text}` : text,
        path: href,
        chapterNumber: chapters.length + 1,
      });
    });
    return chapters;
  }

  private chaptersFromEntries(entries: FeedEntry[], indexPath: string) {
    const chapters: Plugin.ChapterItem[] = [];
    const seen = new Set<string>();
    for (const entry of entries) {
      const path = entryPath(entry);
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
    chapters.sort((a, b) =>
      (a.releaseTime || '').localeCompare(b.releaseTime || ''),
    );
    return chapters;
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const cleanPath = novelPath.split('?')[0];
    const labelMatch = cleanPath.match(/\/search\/label\/(.+)$/i);
    let label = labelMatch ? safeDecode(labelMatch[1]) : '';

    // Post paths (search results, library entries) carry no label in the URL;
    // `path=` resolves that exact entry without a fuzzy title query.
    if (!label) {
      const entries = await this.fetchFeedPage(
        `${SITE}/feeds/posts/default?alt=json&path=${encodeURIComponent(cleanPath)}` +
          `&fields=${FEED_FIELDS}`,
      ).catch(() => [] as FeedEntry[]);
      label = entryLabel(entries[0]);
    }

    const known = catalogue.series.get(label);
    let entries: FeedEntry[] = [];
    let indexPath = known?.index || '';

    if (!indexPath && label) {
      // Blogger label feeds can intermittently return an empty/error response
      // for encoded labels. Search the posts feed as a fallback and recover
      // the index post from its category instead of failing the novel page.
      try {
        entries = await this.labelPosts(label);
      } catch {
        entries = [];
      }
      const indexEntry = entries.find(
        entry => !isChapterTitle(entry.title.$t),
      );
      indexPath = entryPath(indexEntry || entries[0]) || '';

      if (!indexPath) {
        const fallback = await this.fetchFeedPage(
          `${SITE}/feeds/posts/default?q=${encodeURIComponent(label)}` +
            `&alt=json&max-results=150&fields=${FEED_FIELDS}`,
        ).catch(() => [] as FeedEntry[]);
        const matching = fallback.filter(entry =>
          (entry.category || []).some(
            category =>
              collapse(category.term).toLowerCase() === label.toLowerCase(),
          ),
        );
        entries = matching.length ? matching : fallback;
        const fallbackIndex = entries.find(
          entry => !isChapterTitle(entry.title.$t),
        );
        indexPath = entryPath(fallbackIndex || entries[0]) || '';
      }
    }

    const body = indexPath
      ? await this.fetchHtml(this.resolveUrl(indexPath)).catch(() => '')
      : '';
    const $ = body ? parseHTML(body) : undefined;
    const postBody = $?.('.post-body.entry-content').first();

    // Cheerio text() glues adjacent blocks together ("IrisuIllustrator"),
    // so labels are matched on their own name plus colon instead of on word
    // boundaries. Newer posts write the Sinopsis heading without a colon.
    const plain = collapse(postBody?.text() || '');
    const META_LABELS =
      'Judul|Alternatif|Alternate Tittle|Japanese Tittle|Genre|Author|Artist|' +
      'Illustrator|Ilustrator|Type|Status In COO|Status|Year|Tahun Rilis|' +
      'Source|Sumber|Sinopsis';
    const metaLine = (metaLabel: string, optionalColon = false): string => {
      const tail =
        `(?=(?:(?:${META_LABELS})\s*:)|Sinopsis|List Volume|` +
        'Daftar (?:Volume|Chapter|Isi)|Baca Juga|Related Posts|' +
        'Volume\\s*\\d+|Illustrasi|Ilustrasi|Chapter\\s*\\d+|' +
        'Prolog|Epilog|Afterword|$)';
      const re = new RegExp(
        `(?:${metaLabel})${optionalColon ? '\\s*:?\\s*' : '\\s*:\\s*'}([^]*?)${tail}`,
        'i',
      );
      const m = plain.match(re);
      return m ? collapse(m[1]).replace(/[\s—–-]+$/, '') : '';
    };

    let chapters = $ ? this.chaptersFromIndex($) : [];
    if (!chapters.length && label) {
      // Keep detail parsing resilient when the label feed is unavailable.
      if (!entries.length) {
        entries = await this.labelPosts(label).catch(() => [] as FeedEntry[]);
      }
      chapters = this.chaptersFromEntries(entries, indexPath);
      if (!chapters.length) {
        const labels = await this.relatedLabels(label);
        for (const name of labels) {
          const related = await this.labelPosts(name).catch(
            () => [] as FeedEntry[],
          );
          entries.push(...related);
        }
        chapters = this.chaptersFromEntries(entries, indexPath);
      }
    }

    const genreText = metaLine('Genre');
    const author = metaLine('Author');
    const artist = metaLine('Artist|Illustrator|Ilustrator');
    // Newer posts write the heading without a colon.
    const sinopsis = metaLine('Sinopsis') || metaLine('Sinopsis', true);
    const type = metaLine('Type');
    const statusText = metaLine('Status In COO');
    const status = /complete|tamat|selesai/i.test(statusText)
      ? NovelStatus.Completed
      : statusText
        ? NovelStatus.Ongoing
        : NovelStatus.Unknown;
    const title = $?.('h1.entry-title').first().text().trim() || '';
    const pageCover = postBody?.find('img').first().attr('src') || '';

    return {
      name: displayTitle(stripIndexSuffix(label || title) || 'Tanpa Judul'),
      // The app stores the novel under the path that opened it, so the detail
      // path must stay identical to the tapped item (label path or post path).
      path: novelPath,
      cover:
        known?.cover || hdCover(entries[0]?.media$thumbnail?.url) || pageCover,
      author: author || undefined,
      artist: artist || undefined,
      summary: sinopsis || undefined,
      status,
      genres: genreText || undefined,
      info: [
        ...(type ? [{ label: 'Type', value: type }] : []),
        ...(label ? [{ label: 'Label', value: label }] : []),
      ],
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
      // The theme injects a related-post skeleton inside the post body.
      remove: 'ins.adsbygoogle, .adsbygoogle, .related-middle, input#lightbox',
    });
    if (!html) {
      throw createPluginError(PluginError.EmptyContent, { url });
    }
    return html;
  }

  resolveUrl = (path: string, _isNovel?: boolean): string => {
    if (path.startsWith('http')) return path;
    return `${SITE}${path.startsWith('/') ? '' : '/'}${path}`;
  };
}

export default new KaoriTranslationPlugin();
