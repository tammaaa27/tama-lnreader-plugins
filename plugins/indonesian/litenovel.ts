import { load } from 'cheerio';
import { fetchApi, fetchViaWebview } from '@libs/fetch';

import { Plugin } from '@/types/plugin';
import { NovelStatus } from '@libs/novelStatus';
import {
  assertNoChallenge,
  checkResponse,
  createPluginError,
  PluginError,
} from '@libs/pluginError';

const SITE = 'https://litenovel.id';
const PAGE_SIZE = 24;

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
    'script, style, noscript, iframe, form, button, .adsbygoogle, .sharedaddy, .jp-relatedposts, .navigation, .nav-links, .post-navigation',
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
  version = '1.0.2';

  private async fetchHtml(url: string, search = false): Promise<string> {
    try {
      const response = await fetchApi(url, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          Referer: SITE + '/',
        },
      });
      checkResponse(response, { search });
      const html = await response.text();
      assertNoChallenge(html, url, response.url);
      return html;
    } catch (error) {
      const failure = error as { code?: string };
      if (
        failure.code !== PluginError.Captcha &&
        failure.code !== PluginError.Cloudflare
      ) {
        throw error;
      }
      const result = await fetchViaWebview(url, {
        waitForSelector: 'body, .series-content, .entry-content, article',
        timeoutMs: 45000,
        settleMs: 2000,
      });
      if (!result?.html) throw error;
      assertNoChallenge(result.html, url, url);
      return result.html;
    }
  }

  private seriesItems(html: string): Plugin.NovelItem[] {
    const $ = load(html);
    const items = new Map<string, Plugin.NovelItem>();

    $('a[href*="/series/"]').each((_: number, element: any) => {
      const anchor = $(element);
      const href = absoluteUrl(anchor.attr('href') || '');
      const slug = slugFromSeriesUrl(href);
      const name = cleanTitle(
        anchor.attr('title') || anchor.find('img').attr('alt') ||
        anchor.text() || '',
      );
      if (!slug || !name || name.toLowerCase() === 'series') return;

      const image = anchor.find('img').first();
      const cover = absoluteUrl(
        image.attr('data-src') || image.attr('data-lazy-src') ||
        image.attr('src') || '',
      );
      items.set(slug, {
        name,
        path: `/series/${slug}/`,
        cover: cover || undefined,
      });
    });

    return [...items.values()];
  }

  async popularNovels(
    pageNo: number,
    _options: Plugin.PopularNovelsOptions,
  ): Promise<Plugin.NovelItem[]> {
    const page = Math.max(1, pageNo || 1);
    const urls = page === 1
      ? [SITE + '/', SITE + '/series/']
      : [`${SITE}/series/page/${page}/`, `${SITE}/page/${page}/`];

    for (const url of urls) {
      try {
        const items = this.seriesItems(await this.fetchHtml(url));
        if (items.length) {
          const start = (page - 1) * PAGE_SIZE;
          return items.slice(start, start + PAGE_SIZE);
        }
      } catch {
        // Try the next known archive route.
      }
    }
    return [];
  }

  async searchNovels(
    searchTerm: string,
    pageNo: number,
  ): Promise<Plugin.NovelItem[]> {
    const term = searchTerm.trim();
    if (!term) return [];
    const page = Math.max(1, pageNo || 1);
    const makeAdvancedUrl = (includeCountries: boolean) => {
      const params = new URLSearchParams();
      params.set('author', '');
      params.set('yearx', '');
      params.set('status', '');
      params.set('title', term);
      params.set('type', '');
      params.set('order', 'title');
      // Do not force every country filter: the site's form treats these as
      // selected taxonomy filters and they can narrow results unexpectedly.
      if (includeCountries) {
        for (const country of ['china', 'jepang', 'korea', 'unknown']) {
          params.append('country[]', country);
        }
      }
      if (page > 1) params.set('paged', String(page));
      return `${SITE}/advanced-search/?${params.toString()}`;
    };

    // Search the site's title field first without imposing country filters.
    for (const url of [makeAdvancedUrl(false), makeAdvancedUrl(true)]) {
      try {
        const items = this.seriesItems(await this.fetchHtml(url, true));
        if (items.length) return items.slice(0, PAGE_SIZE);
      } catch {
        // Try the next compatible search route.
      }
    }

    // WordPress's default search may exclude the custom "series" post type,
    // so explicitly request it as a final fallback.
    const fallbackUrl =
      `${SITE}/?s=${encodeURIComponent(term)}&post_type=series&paged=${page}`;
    try {
      const fallbackItems = this.seriesItems(
        await this.fetchHtml(fallbackUrl, true),
      );
      return fallbackItems.slice(0, PAGE_SIZE);
    } catch {
      return [];
    }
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
    const summaryNode = $('.series-synopsis, .summary, .description, .series-content .synopsis').first();
    const summary = collapse(summaryNode.text());

    return {
      path: novelPath,
      name: title,
      cover: cover || undefined,
      author: getMeta('Author') || getMeta('Penulis') || undefined,
      artist: getMeta('Artist') || getMeta('Illustrator') || undefined,
      genres: getMeta('Tags') || getMeta('Genre') || undefined,
      status: statusFrom(getMeta('Status')),
      summary: summary || undefined,
      chapters,
    };
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const url = absoluteUrl(chapterPath);
    const html = await this.fetchHtml(url);
    const $ = load(html);

    const selectors = [
      '.reader-content',
      '.reading-content',
      '.chapter-content',
      '.text-left',
      '.entry-content',
      'article',
    ];
    let content: any;
    let bestLength = 0;
    for (const selector of selectors) {
      const candidate = $(selector).first();
      const length = candidate.text().trim().length;
      if (length > bestLength) {
        content = candidate;
        bestLength = length;
      }
    }
    if (!content || bestLength < 80) {
      throw createPluginError(PluginError.EmptyContent, { url });
    }

    const result = sanitizeContent($, content, url);
    if (!result) throw createPluginError(PluginError.EmptyContent, { url });
    return result;
  }

  resolveUrl = (path: string): string =>
    path.startsWith('http') ? path : absoluteUrl(path);
}

export default new LiteNovelPlugin();
