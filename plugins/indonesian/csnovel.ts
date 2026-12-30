import { load } from 'cheerio';
import { fetchApi } from '@libs/fetch';

import { Plugin } from '@/types/plugin';
import { NovelStatus } from '@libs/novelStatus';
import {
  assertNoChallenge,
  checkResponse,
  createPluginError,
  PluginError,
} from '@libs/pluginError';

const SITE = 'https://csnovel.blogspot.com';
const PAGE_SIZE = 24;
const FEED_FIELDS =
  'entry(title,link,published,updated,content,summary,category,media$thumbnail),openSearch$totalResults';

type FeedEntry = {
  title?: { $t?: string };
  published?: { $t?: string };
  updated?: { $t?: string };
  content?: { $t?: string; type?: string };
  summary?: { $t?: string };
  link?: Array<{ rel?: string; href?: string }>;
  category?: Array<{ term?: string }>;
  media$thumbnail?: { url?: string };
};

type FeedJson = {
  feed?: {
    entry?: FeedEntry[];
    'openSearch$totalResults'?: { $t?: string | number };
  };
};

const collapse = (value: string) => value.replace(/\s+/g, ' ').trim();

const absoluteUrl = (value: string, base = SITE): string => {
  try {
    return new URL(value, base).href;
  } catch {
    return '';
  }
};

const postPath = (entry: FeedEntry): string => {
  const url = entry.link?.find(link => link.rel === 'alternate')?.href || '';
  try {
    const parsed = new URL(url, SITE);
    return parsed.pathname + parsed.search;
  } catch {
    return '';
  }
};

const hdCover = (url?: string): string => {
  if (!url) return '';
  return url
    .replace(/\/(?:s|w)\d+(?:-[a-z0-9-]+)*(?=\/)/i, '/s1600')
    .replace(/=(?:s|w)\d+(?:-[a-z0-9-]+)*/i, '=s1600');
};

const safeTitle = (entry: FeedEntry): string =>
  collapse(entry.title?.$t || '').replace(/\s*[-|]\s*CSNovel\s*$/i, '');

const stripUnsafe = ($: ReturnType<typeof load>, content: any, baseUrl: string) => {
  content.find(
    'script,style,noscript,iframe,form,button,header,footer,nav,aside,.sidebar,.widget,.comments,.comment-form,.related-posts,.adsbygoogle',
  ).remove();
  content.find('[hidden]').remove();

  content.find('img').each((_: number, el: any) => {
    const node = $(el);
    const src =
      node.attr('src') ||
      node.attr('data-src') ||
      node.attr('data-lazy-src') ||
      '';
    if (src) node.attr('src', absoluteUrl(src, baseUrl));
    node.removeAttr('srcset');
    node.removeAttr('onerror');
    node.removeAttr('onclick');
  });

  content.find('a').each((_: number, el: any) => {
    const node = $(el);
    const href = node.attr('href') || '';
    if (/^\s*(javascript|vbscript):/i.test(href)) node.removeAttr('href');
    else if (href) node.attr('href', absoluteUrl(href, baseUrl));
    node.attr('target', '_blank');
    node.attr('rel', 'noopener noreferrer');
  });

  content.find('*').each((_: number, el: any) => {
    const node = $(el);
    for (const name of Object.keys(el.attribs || {})) {
      if (/^on/i.test(name)) node.removeAttr(name);
    }
  });
};

class CSNovelPlugin implements Plugin.PluginBase {
  id = 'csnovel.blogspot.com';
  name = 'CSNovel';
  icon = 'csnovel.png';
  site = SITE + '/';
  version = '1.0.2';

  private async request(url: string, search = false): Promise<string> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await fetchApi(url);
        const body = await response.text();
        assertNoChallenge(body, url, response.url);
        checkResponse(response, { search });
        return body;
      } catch (error) {
        lastError = error;
        const failure = error as { code?: string };
        if (attempt > 0 || failure.code === PluginError.Captcha || failure.code === PluginError.Cloudflare) {
          throw error;
        }
      }
    }
    throw lastError;
  }

  private async feed(url: string, search = false): Promise<FeedEntry[]> {
    const body = await this.request(url, search);
    let data: FeedJson;
    try {
      data = JSON.parse(body) as FeedJson;
    } catch {
      throw createPluginError(PluginError.InvalidResponse, { url });
    }
    return data.feed?.entry || [];
  }

  private async posts(page: number, query = ''): Promise<FeedEntry[]> {
    const start = (Math.max(1, page) - 1) * PAGE_SIZE + 1;
    const params = new URLSearchParams({
      alt: 'json',
      'max-results': String(PAGE_SIZE),
      'start-index': String(start),
      fields: FEED_FIELDS,
    });
    if (query) params.set('q', query);
    return this.feed(`${SITE}/feeds/posts/default?${params.toString()}`, !!query);
  }

  private toItem(entry: FeedEntry): Plugin.NovelItem | undefined {
    const path = postPath(entry);
    const name = safeTitle(entry);
    if (!path || !name) return undefined;
    return {
      name,
      path,
      cover: hdCover(entry.media$thumbnail?.url) || undefined,
    };
  }

  async popularNovels(pageNo: number): Promise<Plugin.NovelItem[]> {
    const entries = await this.posts(pageNo);
    return entries
      .map(entry => this.toItem(entry))
      .filter((item): item is Plugin.NovelItem => !!item);
  }

  async searchNovels(searchTerm: string, pageNo: number): Promise<Plugin.NovelItem[]> {
    const term = collapse(searchTerm);
    if (!term) return [];
    const entries = await this.posts(pageNo, term);
    return entries
      .map(entry => this.toItem(entry))
      .filter((item): item is Plugin.NovelItem => !!item);
  }

  private async fetchPost(path: string): Promise<{ html: string; url: string }> {
    const url = absoluteUrl(path);
    const html = await this.request(url);
    return { html, url };
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const { html, url } = await this.fetchPost(novelPath);
    const $ = load(html);
    const body = $('.post-body, .entry-content, article .post-body').first();
    const title =
      $('h1.post-title, h1.entry-title, h1').first().text().trim() ||
      $('meta[property="og:title"]').attr('content') ||
      'CSNovel';
    const cover =
      $('meta[property="og:image"]').attr('content') ||
      body.find('img').first().attr('src') ||
      '';
    const summary =
      $('meta[name="description"]').attr('content') ||
      $('meta[property="og:description"]').attr('content') ||
      collapse(body.text()).slice(0, 1200);
    const labels = $('a[rel="tag"], .post-labels a, .post-footer a')
      .map((_: number, el: any) => collapse($(el).text()))
      .get()
      .filter(Boolean);
    const published =
      $('time[datetime]').attr('datetime') ||
      $('meta[property="article:published_time"]').attr('content') ||
      '';

    return {
      path: novelPath,
      name: collapse(title),
      cover: cover ? absoluteUrl(cover, url) : undefined,
      summary: summary || undefined,
      genres: labels.join(', ') || undefined,
      status: NovelStatus.Unknown,
      info: published ? [{ label: 'Published', value: published }] : [],
      chapters: [
        {
          name: 'Baca PDF (dalam aplikasi)',
          path: novelPath,
          chapterNumber: 1,
          releaseTime: published || undefined,
        },
      ],
    };
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const { html, url } = await this.fetchPost(chapterPath);
    const $ = load(html);
    const body = $('.post-body, .entry-content, article .post-body').first();
    if (!body.length) {
      throw createPluginError(PluginError.ChapterNotFound, { url });
    }
    // CSNovel posts host complete novels as PDF files. Prefer Google Drive's
    // embedded preview so LNReader can display the book without downloading it.
    const driveLink = body
      .find('a[href*="drive.google.com/file/d/"]')
      .map((_: number, el: any) => $(el).attr('href') || '')
      .get()
      .find((href: string) => /drive\.google\.com\/file\/d\/([^/?#]+)/i.test(href));
    const driveId = driveLink?.match(/drive\.google\.com\/file\/d\/([^/?#]+)/i)?.[1];

    // Remove the site's download/mirror list from the reader content; the
    // selected Google Drive file is rendered inline below instead.
    body.find('a[href*="drive.google.com/file/d/"], a[href*="mediafire.com"], a[href*="mega.nz"]').remove();
    stripUnsafe($, body, url);
    const postContent = body.html()?.trim() || '';
    if (!postContent && !driveId) {
      throw createPluginError(PluginError.EmptyContent, { url });
    }

    // LNReader sanitizes chapter HTML and removes iframe elements, so use
    // a same-WebView navigation to Google's built-in PDF preview instead.
    const pdfViewer = driveId
      ? '<div style="padding:16px;border:1px solid #888;border-radius:12px;text-align:center;"><p><strong>PDF siap dibaca</strong></p><p>Tekan tombol di bawah untuk membuka pratinjau PDF di dalam LNReader tanpa mengunduh file.</p><p><a href="https://drive.google.com/file/d/' +
        driveId +
        '/preview" target="_self" rel="noopener noreferrer">Baca PDF sekarang</a></p></div>'
      : '<p>Pratinjau PDF otomatis tidak tersedia untuk postingan ini. Buka postingan asli untuk melihat pilihan file.</p>';
    return pdfViewer + postContent;
  }

  resolveUrl = (path: string): string => absoluteUrl(path);
}

export default new CSNovelPlugin();
