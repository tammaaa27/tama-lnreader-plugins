import { load } from 'cheerio';
import { fetchApi, fetchViaWebview } from '@libs/fetch';

import { Plugin } from '@/types/plugin';
import { NovelStatus } from '@libs/novelStatus';
import { Filters, FilterTypes } from '@libs/filterInputs';
import {
  PluginError,
  assertNoChallenge,
  checkResponse,
  createPluginError,
  isChallengeHtml,
  type PluginErrorCode,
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

const SITE = 'https://archtranslation.com';
const API = `${SITE}/wp-json/archnovel/v1`;

type ApiNovel = {
  id: string;
  slug: string;
  title: string;
  author?: string;
  artist?: string;
  synopsis?: string;
  coverImage?: string;
  status?: string;
  storyStatus?: string;
  releaseYear?: string;
  country?: string;
  format?: string;
  rating?: number;
  genres?: string[];
  isAdult?: boolean;
  volumes?: ApiVolume[];
};

type ApiVolume = {
  volumeName?: string;
  chapters?: ApiChapter[];
};

type ApiChapter = {
  id: string;
  slug: string;
  title?: string;
  subTitle?: string;
  chapterNumber?: string;
  sort?: number;
  releaseDate?: string;
  isFree?: boolean;
};

const PAGE_SIZE = 24;

// Some source feeds accidentally concatenate the same complete title twice.
// Remove only an exact two-half repetition; keep ordinary repeated words intact.
const displayTitle = (value: string): string => {
  const title = value.replace(/\s+/g, ' ').trim();
  const words = title.split(' ');
  if (words.length >= 4 && words.length % 2 === 0) {
    const midpoint = words.length / 2;
    const first = words.slice(0, midpoint).join(' ');
    const second = words.slice(midpoint).join(' ');
    if (first.toLocaleLowerCase() === second.toLocaleLowerCase()) return first;
  }
  return title;
};

// Read chapters from the novel page itself (Next.js data, then plain links).
const volumesFromPage = (html: string, slug: string): ApiVolume[] => {
  let data = '';
  const push = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;
  for (let m = push.exec(html); m; m = push.exec(html)) {
    try {
      data += JSON.parse(m[1]);
    } catch {
      // Skip a malformed chunk.
    }
  }

  const arraysAfter = (key: RegExp): any[][] => {
    const found: any[][] = [];
    for (let m = key.exec(data); m; m = key.exec(data)) {
      const start = m.index + m[0].length - 1;
      let depth = 0;
      let quoted = false;
      for (let i = start; i < data.length; i++) {
        const c = data[i];
        if (quoted) {
          if (c === '\\') i++;
          else if (c === '"') quoted = false;
        } else if (c === '"') quoted = true;
        else if (c === '[') depth++;
        else if (c === ']' && --depth === 0) {
          try {
            found.push(JSON.parse(data.slice(start, i + 1)));
          } catch {
            // Not plain JSON.
          }
          break;
        }
      }
    }
    return found;
  };

  for (const list of arraysAfter(/"[A-Za-z]*[Vv]olumes":\[/g)) {
    if (list.some(v => v?.chapters?.some((c: any) => c?.slug))) return list;
  }

  const seen = new Set<string>();
  const chapters: ApiChapter[] = [];
  const add = (chapter: any) => {
    if (!chapter?.slug || seen.has(chapter.slug)) return;
    seen.add(chapter.slug);
    chapters.push(chapter);
  };
  arraysAfter(/"[A-Za-z]*[Cc]hapters":\[/g).forEach(list => list.forEach(add));

  if (!chapters.length) {
    const $ = load(html);
    $(`a[href*="/novel/${slug}/chapter/"]`).each((_, el) => {
      const link = $(el);
      const chapterSlug = (link.attr('href') || '')
        .split('/chapter/')[1]
        ?.split(/[?#/]/)[0];
      add({
        id: chapterSlug,
        slug: chapterSlug,
        title: link.text().trim() === 'Mulai baca' ? 'Bab pertama' : link.text().trim(),
      });
    });
  }
  return chapters.length ? [{ chapters }] : [];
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

class ArchivesNovelPlugin implements Plugin.PluginBase {
  id = 'archtranslation';
  name = 'Archives Novel';
  icon = 'archtranslation.png';
  site = `${SITE}/`;
  version = '1.1.5';

  private catalogCache?: Promise<ApiNovel[]>;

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
      const failure = error as { code?: PluginErrorCode };
      const code = failure.code;
      // Keep the original behavior: WebView fallback is only for recognized
      // CAPTCHA/Cloudflare challenges. A 406 response may be an API rejection;
      // returning WebView HTML here would break JSON endpoints.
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
   * The hidden WebView never completes an interactive challenge on its own;
   * once the user passes it once, the app shares those cookies with fetchApi.
   */
  private async fetchViaWebview(url: string): Promise<string | undefined> {
    try {
      const result = await fetchViaWebview(url, {
        waitForSelector:
          'body, .post-title, .novel-detail, #chapter-content, article',
        timeoutMs: 45000,
        settleMs: 2500,
      });
      if (result.html && !isChallengeHtml(result.html)) return result.html;
      return undefined;
    } catch {
      return undefined;
    }
  }

  private async fetchJson<T>(url: string): Promise<T> {
    // The shared fetch helper defaults to Accept: */* and
    // Accept-Language: *. Use explicit API-friendly headers here because
    // the site's REST endpoints may reject that generic request profile.
    const response = await fetchApi(url, {
      headers: {
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
        Referer: `${SITE}/`,
        // The site's /api/ routes refuse requests that look cross-origin.
        Origin: SITE,
        'Sec-Fetch-Site': 'same-origin',
        'Sec-Fetch-Mode': 'cors',
        'Sec-Fetch-Dest': 'empty',
      },
    });
    const text = await response.text();
    assertNoChallenge(text, url, response.url);
    checkResponse(response, { notFoundCode: PluginError.NotFound });
    try {
      return JSON.parse(text) as T;
    } catch {
      throw createPluginError(PluginError.InvalidResponse, { url });
    }
  }

  private getCatalog(): Promise<ApiNovel[]> {
    if (!this.catalogCache) {
      this.catalogCache = (async () => {
        const all: ApiNovel[] = [];
        const seen = new Set<string>();
        const pageSize = 100;

        // WordPress REST collections are paginated. A single oversized
        // per_page request can be capped by the server, silently hiding titles.
        for (let page = 1; ; page++) {
          const batch = await this.fetchJson<ApiNovel[]>(
            `${API}/novels?per_page=${pageSize}&page=${page}`,
          );
          if (!Array.isArray(batch) || !batch.length) break;

          let added = 0;
          for (const novel of batch) {
            const key = novel.slug || novel.id;
            if (!key || seen.has(key)) continue;
            seen.add(key);
            all.push(novel);
            added++;
          }

          // Also protects against APIs that ignore the page parameter.
          if (batch.length < pageSize || added === 0) break;
        }
        return all;
      })().catch(error => {
        this.catalogCache = undefined;
        throw error;
      });
    }
    return this.catalogCache;
  }

  private coverUrl(novel: ApiNovel): string | undefined {
    if (!novel.coverImage) return undefined;
    return novel.coverImage.startsWith('/')
      ? SITE + novel.coverImage
      : novel.coverImage;
  }

  private toItem(novel: ApiNovel): Plugin.NovelItem {
    return {
      name: displayTitle(novel.title),
      cover: this.coverUrl(novel),
      path: `novel/${novel.slug}`,
    };
  }

  private statusOf(novel: ApiNovel): string {
    const status = (novel.storyStatus || novel.status || '').toLowerCase();
    if (status.includes('ongoing')) return NovelStatus.Ongoing;
    if (status.includes('completed') || status.includes('tamat'))
      return NovelStatus.Completed;
    if (status.includes('hiatus')) return NovelStatus.OnHiatus;
    if (status.includes('cancel') || status.includes('dropped'))
      return NovelStatus.Cancelled;
    return NovelStatus.Unknown;
  }

  async popularNovels(
    pageNo: number,
    {
      filters,
      showLatestNovels,
    }: Plugin.PopularNovelsOptions<typeof this.filters>,
  ): Promise<Plugin.NovelItem[]> {
    const page = Math.max(1, pageNo || 1);
    const novels = await this.getCatalog();

    const genre = (filters?.genre?.value || '').toLowerCase();
    const status = filters?.status?.value || '';
    const country = filters?.country?.value || '';
    const sort = showLatestNovels ? '' : filters?.sort?.value || '';

    let list = novels.filter(novel => {
      if (
        genre &&
        !(novel.genres || []).some(g => g.toLowerCase().includes(genre))
      )
        return false;
      if (status && this.statusOf(novel) !== status) return false;
      if (country && novel.country !== country) return false;
      return true;
    });

    if (sort === 'az') {
      list = [...list].sort((a, b) => displayTitle(a.title).localeCompare(displayTitle(b.title)));
    } else if (sort === 'rating') {
      list = [...list].sort((a, b) => (b.rating || 0) - (a.rating || 0));
    }

    const start = (page - 1) * PAGE_SIZE;
    return list
      .slice(start, start + PAGE_SIZE)
      .map(novel => this.toItem(novel));
  }

  private async getNovelVolumes(slug: string): Promise<ApiVolume[]> {
    const encodedSlug = encodeURIComponent(slug);
    const endpoints = [
      `${API}/novels/${encodedSlug}/volumes`,
      `${SITE}/api/novels/${encodedSlug}/volumes`,
    ];
    let lastError: unknown;

    for (const endpoint of endpoints) {
      try {
        const result = await this.fetchJson<unknown>(endpoint);
        // The site's custom REST route has returned more than one envelope
        // shape across deployments. Normalize the supported list containers.
        const payload = result as {
          volumes?: unknown;
          data?: unknown;
          results?: unknown;
          items?: unknown;
        };
        const candidates = [
          Array.isArray(result) ? result : undefined,
          payload?.volumes,
          Array.isArray(payload?.data) ? payload.data : undefined,
          (payload?.data as { volumes?: unknown } | undefined)?.volumes,
          payload?.results,
          payload?.items,
        ];
        const volumes = candidates.find(Array.isArray);
        if (volumes) return volumes as ApiVolume[];
        lastError = createPluginError(PluginError.InvalidResponse, {
          url: endpoint,
        });
      } catch (error) {
        lastError = error;
      }
    }

    throw (
      lastError ||
      createPluginError(PluginError.InvalidResponse, {
        url: endpoints[0],
      })
    );
  }

  private async fetchPage(url: string): Promise<string> {
    try {
      return await this.fetchHtml(url);
    } catch (error) {
      // A real browser view may be accepted where a plain request is refused.
      const html = await this.fetchViaWebview(url);
      if (html) return html;
      throw error;
    }
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const slug = novelPath.replace(/^novel\//, '').replace(/\/+$/, '');
    const problems: string[] = [];
    const note = (step: string, error: unknown) => {
      const e = error as { code?: string; status?: number; message?: string };
      problems.push(`${step}: ${e?.status || ''} ${e?.code || e?.message || e}`);
    };

    let page = '';
    const getPage = async () =>
      page || (page = await this.fetchPage(`${SITE}/novel/${slug}`));

    const catalog = await this.getCatalog().catch(error => {
      note('katalog', error);
      return [] as ApiNovel[];
    });
    let novel = catalog.find(item => item.slug === slug);
    if (!novel) {
      novel = { id: slug, slug, title: slug.replace(/-/g, ' ') };
      try {
        const $ = load(await getPage());
        novel.title = $('h1').first().text().trim() || novel.title;
        novel.coverImage = $('meta[property="og:image"]').attr('content');
        novel.synopsis = $('meta[name="description"]').attr('content');
      } catch (error) {
        note('halaman', error);
      }
    }

    let volumes: ApiVolume[] = [];
    try {
      volumes = await this.getNovelVolumes(slug);
    } catch (error) {
      note('daftar bab', error);
      try {
        volumes = volumesFromPage(await getPage(), slug);
      } catch (pageError) {
        note('halaman', pageError);
      }
    }

    const chapters: Plugin.ChapterItem[] = [];
    for (const volume of volumes) {
      for (const chapter of volume.chapters || []) {
        chapters.push({
          name:
            (volume.volumeName ? `${volume.volumeName} — ` : '') +
            (chapter.title || chapter.chapterNumber || chapter.slug),
          path: `novel/${novel.slug}/chapter/${chapter.slug}`,
          chapterNumber: chapter.sort,
          releaseTime: chapter.releaseDate || undefined,
        });
      }
    }

    return {
      path: `novel/${novel.slug}`,
      name: displayTitle(novel.title),
      cover: this.coverUrl(novel),
      author: novel.author || undefined,
      artist: novel.artist || undefined,
      // Keep request failures out of the reader-facing synopsis.
      // Chapter retrieval errors should not be appended to the novel description.
      summary: novel.synopsis || undefined,
      genres: (novel.genres || []).join(', ') || undefined,
      status: this.statusOf(novel),
      rating:
        typeof novel.rating === 'number' && novel.rating > 0
          ? novel.rating
          : undefined,
      info: [
        { label: 'Asal', value: novel.country || '' },
        { label: 'Format', value: novel.format || '' },
        { label: 'Rilis', value: novel.releaseYear || '' },
      ].filter(item => Boolean(item.value)),
      chapters,
    };
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const match = chapterPath.match(/^novel\/([^/]+)\/chapter\/([^/]+)\/?$/);
    if (!match) {
      throw createPluginError(PluginError.InvalidResponse, {
        url: chapterPath,
      });
    }
    const [, novelSlug, chapterSlug] = match;
    const url = `${SITE}/novel/${novelSlug}/chapter/${chapterSlug}`;
    const html = await fetchChapterHtml(url, () => this.fetchHtml(url, {
      notFoundCode: PluginError.NotFound,
    }));
    const $ = load(html);
    const content = $('.chapter-reader-body').first();
    if (!content.length) {
      throw createPluginError(PluginError.EmptyContent, { url });
    }
    const chapterText = sanitizeContent($, content, { baseUrl: SITE });
    if (!chapterText) {
      throw createPluginError(PluginError.EmptyContent, { url });
    }
    return chapterText;
  }

  async searchNovels(
    searchTerm: string,
    pageNo: number,
  ): Promise<Plugin.NovelItem[]> {
    const page = Math.max(1, pageNo || 1);
    const normalize = (value: string) =>
      value
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLocaleLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
    const query = normalize(searchTerm);
    if (!query) return [];

    const tokens = query.split(/\s+/).filter(Boolean);
    const novels = await this.getCatalog();
    const ranked = novels
      .map(novel => {
        const author = normalize(novel.author || '');
        const synopsis = normalize(novel.synopsis || '');
        const matchedMetadataTokens = tokens.filter(
          token => author.includes(token) || synopsis.includes(token),
        ).length;
        const score =
          searchScore(novel.title, searchTerm) ||
          (matchedMetadataTokens === tokens.length ? 20 : 0);
        return { novel, score };
      })
      .filter(result => result.score > 0)
      .sort(
        (a, b) =>
          b.score - a.score ||
          a.novel.title.localeCompare(b.novel.title),
      );

    const start = (page - 1) * PAGE_SIZE;
    return ranked
      .slice(start, start + PAGE_SIZE)
      .map(({ novel }) => this.toItem(novel));
  }

  resolveUrl = (path: string): string => {
    if (path.startsWith('http')) return path;
    return `${SITE}/${path.replace(/^\/+/, '')}`;
  };

  filters = {
    sort: {
      label: 'Urutkan',
      value: '',
      type: FilterTypes.Picker,
      options: [
        { label: 'Terbaru', value: '' },
        { label: 'A-Z', value: 'az' },
        { label: 'Rating Tertinggi', value: 'rating' },
      ],
    },
    genre: {
      label: 'Genre',
      value: '',
      type: FilterTypes.TextInput,
    },
    status: {
      label: 'Status',
      value: '',
      type: FilterTypes.Picker,
      options: [
        { label: 'Semua', value: '' },
        { label: 'Ongoing', value: NovelStatus.Ongoing },
        { label: 'Completed', value: NovelStatus.Completed },
        { label: 'On Hiatus', value: NovelStatus.OnHiatus },
        { label: 'Cancelled', value: NovelStatus.Cancelled },
      ],
    },
    country: {
      label: 'Asal',
      value: '',
      type: FilterTypes.Picker,
      options: [
        { label: 'Semua', value: '' },
        { label: 'Jepang', value: 'JP' },
        { label: 'Korea', value: 'KR' },
        { label: 'China', value: 'CN' },
        { label: 'Indonesia', value: 'ID' },
      ],
    },
  } satisfies Filters;
}

export default new ArchivesNovelPlugin();
