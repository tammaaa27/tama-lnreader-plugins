import { load } from 'cheerio';
import { fetchApi, fetchViaWebview } from '@libs/fetch';

import { Plugin } from '@/types/plugin';
import { NovelStatus } from '@libs/novelStatus';
import { FilterTypes } from '@libs/filterInputs';
import {
  assertNoChallenge,
  checkResponse,
  createPluginError,
  PluginError,
} from '@libs/pluginError';

const fetchChapterHtml = async (
  url: string,
  fetchHtml: () => Promise<string>,
): Promise<string> => {
  try {
    return await fetchHtml();
  } catch (error) {
    const failure = error as {
      status?: number;
      code?: string;
      message?: string;
      response?: { status?: number };
    };
    const status = failure.status ?? failure.response?.status;
    const message = String(failure.message || '');
    const shouldUseWebview =
      status === 400 ||
      status === 406 ||
      failure.code === PluginError.Captcha ||
      failure.code === PluginError.Cloudflare ||
      /Could not reach site\\s*\\((?:400|406)\\)/i.test(message);
    if (!shouldUseWebview) throw error;
    const result = await fetchViaWebview(url, {
      waitForSelector:
        'body, #readerarea, .reader-content, .reading-content, .entry-content, article',
      timeoutMs: 45000,
      settleMs: 2500,
    });
    if (!result?.html) throw error;
    assertNoChallenge(result.html, url, url);
    return result.html;
  }
};

const SITE = 'https://litenovel.id';
const PAGE_SIZE = 24;

const GENRES = [
  {
    "label": "Action",
    "slug": "action"
  },
  {
    "label": "Adult",
    "slug": "adult"
  },
  {
    "label": "Adventure",
    "slug": "adventure"
  },
  {
    "label": "Comedy",
    "slug": "comedy"
  },
  {
    "label": "Drama",
    "slug": "drama"
  },
  {
    "label": "Ecchi",
    "slug": "ecchi"
  },
  {
    "label": "Fantasy",
    "slug": "fantasy"
  },
  {
    "label": "Gender Bender",
    "slug": "gender-bender"
  },
  {
    "label": "Harem",
    "slug": "harem"
  },
  {
    "label": "Historical",
    "slug": "historical"
  },
  {
    "label": "Horror",
    "slug": "horror"
  },
  {
    "label": "Josei",
    "slug": "josei"
  },
  {
    "label": "Martial Arts",
    "slug": "martial-arts"
  },
  {
    "label": "Mature",
    "slug": "mature"
  },
  {
    "label": "Mecha",
    "slug": "mecha"
  },
  {
    "label": "Mystery",
    "slug": "mystery"
  },
  {
    "label": "Psychological",
    "slug": "psychological"
  },
  {
    "label": "Romance",
    "slug": "romance"
  },
  {
    "label": "School Life",
    "slug": "school-life"
  },
  {
    "label": "Sci-fi",
    "slug": "sci-fi"
  },
  {
    "label": "Seinen",
    "slug": "seinen"
  },
  {
    "label": "Shoujo",
    "slug": "shoujo"
  },
  {
    "label": "Shounen",
    "slug": "shounen"
  },
  {
    "label": "Slice of Life",
    "slug": "slice-of-life"
  },
  {
    "label": "Supernatural",
    "slug": "supernatural"
  },
  {
    "label": "Tragedy",
    "slug": "tragedy"
  },
  {
    "label": "Yuri",
    "slug": "yuri"
  }
];

const collapse = (value: string) => value.replace(/\s+/g, ' ').trim();

const absoluteUrl = (value: string, base = SITE): string => {
  try {
    return new URL(value, base).href.split('#')[0];
  } catch {
    return '';
  }
};

const slugFromSeriesUrl = (value: string): string | undefined =>
  value.match(/\/series\/([^/?#]+)\/?(?:[?#]|$)/)?.[1];

const cleanTitle = (value: string): string =>
  collapse(value)
    .replace(/\s*[–—-]\s*Litenovel.*$/i, '')
    .replace(/\s*Bahasa Indonesia\s*$/i, '')
    .trim();

const statusFrom = (value: string): string => {
  const status = value.toLowerCase();
  if (/completed|complete|tamat|selesai|ended/.test(status))
    return NovelStatus.Completed;
  if (/hiatus/.test(status)) return NovelStatus.OnHiatus;
  if (/cancel|dropped/.test(status)) return NovelStatus.Cancelled;
  if (/ongoing|berjalan/.test(status)) return NovelStatus.Ongoing;
  return NovelStatus.Unknown;
};

const sanitizeContent = ($: ReturnType<typeof load>, content: any, baseUrl: string): string => {
  content.find(
    'script, style, noscript, iframe, form, button, header, footer, nav, aside, .header, .footer, .sidebar, .widget-area, .comments-area, .comment-respond, .adsbygoogle, .sharedaddy, .jp-relatedposts, .navigation, .nav-links, .post-navigation, .advertisement, .ads, .cookie-notice',
  ).remove();
  content.find('[hidden]').remove();

  content.find('img').each((_: number, element: any) => {
    const node = $(element);
    const src = node.attr('src') || node.attr('data-src') || '';
    if (src) node.attr('src', absoluteUrl(src, baseUrl));
    node.removeAttr('srcset');
    node.removeAttr('onerror');
    node.removeAttr('onclick');
  });

  content.find('*').each((_: number, element: any) => {
    const node = $(element);
    for (const name of Object.keys(element.attribs || {})) {
      if (/^on/i.test(name)) node.removeAttr(name);
      if ((name === 'href' || name === 'src') &&
          /^\s*(javascript|vbscript):/i.test(node.attr(name) || '')) {
        node.removeAttr(name);
      }
    }
  });

  return (content.html() || '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, '')
    .trim();
};

class LiteNovelPlugin implements Plugin.PluginBase {
  id = 'litenovel.id';
  name = 'LiteNovel';
  icon = 'litenovel.png';
  site = SITE + '/';
  version = '1.1.0';

  private async fetchHtml(url: string, search = false): Promise<string> {
    try {
      // Use the same native request profile as the working Archive Novel extension.
      const response = await fetchApi(url);
      const html = await response.text();
      assertNoChallenge(html, url, response.url);
      checkResponse(response, { search });
      return html;
    } catch (error) {
      const failure = error as {
        code?: string;
        status?: number;
        message?: string;
        response?: { status?: number };
      };
      // Some LNReader runtimes wrap the HTTP status in the message rather
      // than preserving error.status. Detect both forms before giving up.
      const status = failure.status ?? failure.response?.status;
      const message = String(failure.message || '');
      const shouldUseWebview =
        status === 400 ||
        status === 406 ||
        failure.code === PluginError.Captcha ||
        failure.code === PluginError.Cloudflare ||
        /Could not reach site\\s*\\((?:400|406)\\)/i.test(message);
      if (!shouldUseWebview) throw error;
      const result = await fetchViaWebview(url, {
        waitForSelector: 'body, .series-content, .entry-content, #readerarea, .reader-content, article',
        timeoutMs: 45000,
        settleMs: 2500,
      });
      if (!result?.html) throw error;
      assertNoChallenge(result.html, url, url);
      return result.html;
    }
  }
  private restSeriesItems(payload: string): Plugin.NovelItem[] {
    let records: any;
    try {
      records = JSON.parse(payload);
    } catch {
      return [];
    }
    if (!Array.isArray(records)) return [];

    const items = new Map<string, Plugin.NovelItem>();
    for (const record of records) {
      const rawUrl = record?.url || record?.link ||
        (record?.slug ? `/series/${record.slug}/` : '');
      const url = absoluteUrl(rawUrl);
      const slug = slugFromSeriesUrl(url) || record?.slug;
      if (!slug) continue;

      const rawTitle = typeof record?.title === 'string'
        ? record.title
        : record?.title?.rendered || record?.name || '';
      const name = cleanTitle(rawTitle);
      if (!name) continue;

      const media = record?._embedded?.['wp:featuredmedia']?.[0];
      const cover = absoluteUrl(
        media?.source_url || record?.featured_image || record?.cover || '',
      );
      if (!items.has(slug)) {
        items.set(slug, {
          name,
          path: `/series/${slug}/`,
          cover: cover || undefined,
        });
      }
    }
    return [...items.values()];
  }

  private seriesItems(html: string): Plugin.NovelItem[] {
    const $ = load(html);
    const items = new Map<string, Plugin.NovelItem>();

    // LiteNovel's theme has used several card layouts. Find series links
    // independently of the card class so a theme change does not blank search.
    $('a[href]').each((_: number, element: any) => {
      const anchor = $(element);
      const href = absoluteUrl(anchor.attr('href') || '');
      const slug = slugFromSeriesUrl(href);
      if (!slug) return;

      const card = anchor.closest(
        'article, .item, .bs, .bsx, .series-item, .book-item, .listupd, .utao, .swiper-slide',
      );
      const name = cleanTitle(
        anchor.attr('title') ||
        anchor.find('img').first().attr('alt') ||
        anchor.find('h1, h2, h3, h4, .tt, .title').first().text() ||
        card.find('h1, h2, h3, h4, .tt, .title').first().text() ||
        anchor.text(),
      );
      if (!name || name.toLowerCase() === 'series') return;

      const image = anchor.find('img').first().length
        ? anchor.find('img').first()
        : card.find('img').first();
      const cover = absoluteUrl(
        image.attr('data-src') ||
        image.attr('data-lazy-src') ||
        image.attr('data-original') ||
        image.attr('src') ||
        '',
      );

      if (!items.has(slug)) {
        items.set(slug, {
          name,
          path: `/series/${slug}/`,
          cover: cover || undefined,
        });
      }
    });

    return [...items.values()];
  }

  async popularNovels(
    pageNo: number,
    options: Plugin.PopularNovelsOptions<typeof this.filters>,
  ): Promise<Plugin.NovelItem[]> {
    const page = Math.max(1, pageNo || 1);
    const selectedGenre = String(options?.filters?.genre?.value || '').trim();
    const genre = selectedGenre
      ? GENRES.find(item => item.slug === selectedGenre || item.label.toLowerCase() === selectedGenre.toLowerCase())
      : undefined;
    const urls = genre
      ? [
          `${SITE}/genre/${genre.slug}/${page > 1 ? `page/${page}/` : ''}`,
          `${SITE}/genre/${genre.slug}/page/${page}/`,
        ]
      : page === 1
        ? [SITE + '/', SITE + '/series/']
        : [`${SITE}/series/page/${page}/`, `${SITE}/page/${page}/`];

    let lastError: unknown;
    for (const url of urls) {
      try {
        const items = this.seriesItems(await this.fetchHtml(url));
        if (items.length) return items.slice(0, PAGE_SIZE);
      } catch (error) {
        lastError = error;
      }
    }
    if (lastError) throw lastError;
    return [];
  }
  async searchNovels(
    searchTerm: string,
    pageNo: number,
  ): Promise<Plugin.NovelItem[]> {
    const term = collapse(searchTerm);
    if (!term) return [];
    const page = Math.max(1, pageNo || 1);
    const offset = (page - 1) * PAGE_SIZE;

    // The site's Advanced Search form submits these fields together.
    // Omitting its country[] fields can cause the backend to return an empty
    // result set even when the title exists.
    const makeAdvancedUrl = (order: string, type = '') => {
      const params = new URLSearchParams();
      params.set('author', '');
      params.append('country[]', 'china');
      params.append('country[]', 'jepang');
      params.append('country[]', 'korea');
      params.append('country[]', 'unknown');
      params.set('order', order);
      params.set('status', '');
      params.set('title', term);
      params.set('type', type);
      params.set('yearx', '');
      return `${SITE}/advanced-search/?${params.toString()}`;
    };

    // Try the site's Advanced Search form first.
    const urls = [
      makeAdvancedUrl('title'),
      makeAdvancedUrl('popular'),
      makeAdvancedUrl('latest'),
      makeAdvancedUrl('title', 'Light Novel'),
    ];

    let lastError: unknown;
    for (const url of urls) {
      try {
        const items = this.seriesItems(await this.fetchHtml(url, true));
        if (items.length) return items.slice(offset, offset + PAGE_SIZE);
      } catch (error) {
        lastError = error;
      }
    }

    // LiteNovel runs on WordPress. Its public REST endpoints provide a
    // structured fallback when the theme's result-card markup changes.
    const restParams = new URLSearchParams({
      search: term,
      per_page: String(PAGE_SIZE),
      page: String(page),
      _embed: '1',
    });
    const restUrls = [
      `${SITE}/wp-json/wp/v2/search?${new URLSearchParams({
        search: term,
        type: 'post',
        subtype: 'series',
        per_page: String(PAGE_SIZE),
        page: String(page),
      }).toString()}`,
      `${SITE}/wp-json/wp/v2/series?${restParams.toString()}`,
      `${SITE}/?rest_route=/wp/v2/series&${restParams.toString()}`,
    ];

    for (const url of restUrls) {
      try {
        const items = this.restSeriesItems(await this.fetchHtml(url, true));
        if (items.length) return items;
      } catch (error) {
        lastError = error;
      }
    }

    // Keep the standard WordPress search routes as the final fallback.
    const wordpressUrls = [
      `${SITE}/?s=${encodeURIComponent(term)}&post_type=series`,
      `${SITE}/?s=${encodeURIComponent(term)}`,
      `${SITE}/search/${encodeURIComponent(term)}/`,
    ];
    for (const url of wordpressUrls) {
      try {
        const items = this.seriesItems(await this.fetchHtml(url, true));
        if (items.length) return items.slice(offset, offset + PAGE_SIZE);
      } catch (error) {
        lastError = error;
      }
    }

    // If every endpoint failed, surface the network/challenge error instead
    // of silently presenting it as a normal "no results" response.
    if (lastError) throw lastError;
    return [];
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const url = absoluteUrl(novelPath);
    const slug = slugFromSeriesUrl(url);
    if (!slug) {
      throw createPluginError(PluginError.InvalidResponse, { url });
    }

    const html = await this.fetchHtml(url);
    const $ = load(html);
    const title = cleanTitle(
      $('h1.entry-title, .series-title, .post-title, h1').first().text() ||
      $('meta[property="og:title"]').attr('content') || slug.replace(/-/g, ' '),
    );

    const chapterMap = new Map<string, Plugin.ChapterItem>();
    $('a[href]').each((_: number, element: any) => {
      const anchor = $(element);
      const href = absoluteUrl(anchor.attr('href') || '', url);
      const label = collapse(anchor.text());
      if (
        !href.startsWith(SITE) ||
        href.includes('/series/') ||
        href === url ||
        !label ||
        /^(previous|next|daftar isi|bookmark|home)$/i.test(label)
      ) return;
      if (
        !/(chapter|bab|volume|vol\.?|prolog|epilog|afterword|kata penutup|cerita pendek|side story|tamat)/i.test(label)
      ) return;
      if (!/^https:\/\/litenovel\.id\//.test(href)) return;
      chapterMap.set(href, {
        name: cleanTitle(label),
        path: href.replace(SITE, ''),
        chapterNumber: chapterMap.size + 1,
      });
    });

    const chapters = [...chapterMap.values()].reverse();
    const bodyText = collapse($('.series-content, .entry-content, article, main').first().text() || $.root().text());
    const getMeta = (label: string) => {
      const match = bodyText.match(new RegExp(label + '\\s*:?\\s*([^|\\n]{1,120})', 'i'));
      return match ? collapse(match[1]) : '';
    };
    const cover = absoluteUrl(
      $('meta[property="og:image"]').attr('content') ||
      $('.series-cover img, .book-cover img, .thumb img').first().attr('src') || '',
      url,
    );
    const summaryNode = $('.series-synopsis, .summary, .description, .series-content .synopsis, .entry-content .description').first();
    const summary = collapse(
      summaryNode.text() ||
      $('meta[name="description"]').attr('content') ||
      $('meta[property="og:description"]').attr('content') || '',
    );
    const genreNames = new Set<string>();
    $('a[href*="/genre/"], .genre a, .genres a, .manga-genres a').each((_: number, element: any) => {
      const anchor = $(element);
      const label = collapse(anchor.text());
      if (label) genreNames.add(label);
    });
    const genreText = [...genreNames].join(', ') ||
      getMeta('Genre') || getMeta('Genres') || getMeta('Tags');

    return {
      path: novelPath,
      name: title,
      cover: cover || undefined,
      author: getMeta('Author') || getMeta('Penulis') || undefined,
      artist: getMeta('Artist') || getMeta('Illustrator') || undefined,
      genres: genreText || undefined,
      status: statusFrom(getMeta('Status')),
      summary: summary || undefined,
      chapters,
    };
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const url = absoluteUrl(chapterPath);
    const html = await fetchChapterHtml(url, () => this.fetchHtml(url));
    const $ = load(html);

    // Support LiteNovel reader wrappers used by older and newer WordPress themes.
    const selectors = [
      '#readerarea', '#reader', '.reader-content', '.reading-content',
      '.reader-area', '.reading-area', '.chapter-content', '.chapter-body',
      '.chapter-text', '.text-content', '.text-left', '.post-content',
      '.post-body', '.entry-content', '.content-area', '#content', '.content',
      'article', 'main', 'body',
    ];
    let content: any;
    let bestLength = 0;
    for (const selector of selectors) {
      const candidate = $(selector).first();
      const length = collapse(candidate.text()).length;
      if (length > bestLength) {
        content = candidate;
        bestLength = length;
      }
    }
    if (!content || bestLength < 80) {
      // Some themes expose chapter text as unwrapped paragraph nodes.
      const paragraphs = $('p').filter((_: number, element: any) =>
        collapse($(element).text()).length >= 20,
      );
      const paragraphText = collapse(paragraphs.text());
      if (paragraphText.length >= 80) {
        content = $('<div class="reader-content"></div>');
        paragraphs.each((_: number, element: any) => content.append($(element).clone()));
        $('body').append(content);
        bestLength = paragraphText.length;
      }
    }
    if (!content || bestLength < 80) {
      throw createPluginError(PluginError.EmptyContent, { url });
    }
    const result = sanitizeContent($, content, url);
    if (collapse(load(result).root().text()).length < 80) {
      throw createPluginError(PluginError.EmptyContent, { url });
    }
    return result;
  }

  resolveUrl = (path: string): string =>
    path.startsWith('http') ? path : absoluteUrl(path);

  filters = {
    genre: {
      label: 'Genre',
      value: '',
      type: FilterTypes.Picker,
      options: [
        { label: 'Semua Genre', value: '' },
        ...GENRES.map(genre => ({ label: genre.label, value: genre.slug })),
      ],
    },
  } satisfies Plugin.Filters;
}

export default new LiteNovelPlugin();
