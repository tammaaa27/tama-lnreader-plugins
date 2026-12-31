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
const sanitizeContent = (
  $: any,
  content: any,
  options?: { baseUrl?: string; remove?: string },
): string => {
  if (options?.remove) {
    content.find(options.remove).remove();
  }
  content.find('script, style, ins, noscript, iframe').remove();
  content.find('[hidden]').remove();
  content.find('[style]').each((_: number, el: any) => {
    const node = $(el);
    const style = node.attr('style') || '';
    if (
      /display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0/i.test(
        style,
      )
    ) {
      node.remove();
    }
  });
  if (options?.baseUrl) {
    content.find('img').each((_: number, el: any) => {
      const node = $(el);
      const src = node.attr('src') || '';
      if (!src || src.startsWith('data:')) return;
      try {
        node.attr('src', new URL(src, options.baseUrl).href);
      } catch {
        // Keep the original URL if it cannot be resolved.
      }
    });
  }
  content.find('*').each((_: number, el: any) => {
    const node = $(el);
    for (const name of Object.keys(el.attribs || {})) {
      const value = String(el.attribs[name] || '')
        .replace(/[\x00-\x20]+/g, '')
        .toLowerCase();
      if (
        /^on/i.test(name) ||
        ((name === 'href' || name === 'src') &&
          /^(javascript|vbscript):/.test(value))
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

const SITE = 'https://shinranovel.blogspot.com';
const FEED_SIZE = 50;
// A desktop UA keeps Blogger's HTML predictable.
const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
};

/*
 * Shinra has no per-series labels (only genre/format labels such as "PDF" or
 * "Romance"), so series are identified and grouped by post title.
 */
const POST_URL =
  /^(?:https?:\/\/shinranovel\.blogspot\.[a-z.]+)?(\/\d{4}\/\d{2}\/[^?#]+\.html)/i;
const CHAPTER_TITLE =
  /\b(?:chapter|bab|prolog|prelude|epilog|epilogue|interlude|ilustrasi|illustrasi|afterword|kata penutup|prekuel|prequel|selingan|side story)\b/i;
const NOT_NOVEL = /trakteer|donasi|donate|donation/i;
const VOLUME = /(?:\bvol(?:ume)?\.?|\bjilid)\s*(\d+(?:\.\d+)?)/i;

const collapse = (text: string) => text.replace(/\s+/g, ' ').trim();

const seriesName = (title: string) =>
  collapse(title)
    .replace(/^(?:\[(?:free|pdf|(?:vol(?:ume)?\.?|jilid)\s*\d+[^\]]*)\]\s*)+/i, '')
    .replace(/\s*[-:–—]?\s*(?:\bvol(?:ume)?\.?|\bjilid)\s*\d+(?:\.\d+)?\s*$/i, '')
    .trim();

const seriesKey = (title: string) =>
  seriesName(title).toLowerCase().replace(/[’']/g, "'");

const volumeOf = (title: string) => {
  const match = title.match(VOLUME);
  return match ? Number(match[1]) : 0;
};

const toPath = (href?: string) => (href || '').match(POST_URL)?.[1] || '';

const hdCover = (url?: string) =>
  url ? url.replace(/\/(?:s|w)\d+(?:-[^/]*)?\/([^/]+)$/, '/s640/$1') : '';

type Post = { title: string; path: string; cover: string; html: string };

type FeedEntry = {
  title: { $t: string };
  content?: { $t: string };
  summary?: { $t: string };
  link: Array<{ rel: string; href: string }>;
  media$thumbnail?: { url: string };
};

const isSeriesPost = (post: Post) =>
  Boolean(post.path && seriesName(post.title)) &&
  !CHAPTER_TITLE.test(post.title) &&
  !NOT_NOVEL.test(post.title);

// One item per series; prefer the post without a volume marker (the index).
const toItems = (posts: Post[]) => {
  const best: Record<string, Post> = {};
  const order: string[] = [];
  posts.filter(isSeriesPost).forEach(post => {
    const key = seriesKey(post.title);
    if (!best[key]) {
      best[key] = post;
      order.push(key);
    } else if (volumeOf(post.title) < volumeOf(best[key].title)) {
      best[key] = { ...post, cover: post.cover || best[key].cover };
    }
  });
  return order.map(key => ({
    key,
    item: {
      name: seriesName(best[key].title),
      path: best[key].path,
      cover: best[key].cover,
    } as Plugin.NovelItem,
  }));
};

// Internal post links of an index post are its table of contents.
const tocLinks = (html: string, selfPath: string) => {
  const $ = parseHTML(html);
  const links: { path: string; name: string }[] = [];
  $('a[href]').each((_, el) => {
    const path = toPath($(el).attr('href'));
    const name = collapse($(el).text());
    if (!path || path === selfPath || !name) return;
    if (/^(toc|next|prev|previous|daftar isi|home|baca juga)\b/i.test(name))
      return;
    links.push({ path, name });
  });
  return links;
};

const readMeta = (html: string) => {
  const $ = parseHTML(
    html.replace(/<(br|\/p|\/div|\/blockquote|\/h\d|\/li)\b[^>]*>/gi, '\n$&'),
  );
  const lines = $.root()
    .text()
    .split('\n')
    .map(collapse)
    .filter(Boolean);
  const field = (name: string) => {
    const re = new RegExp(`^(?:${name})(?:\\(s\\))?\\s*(?:[:|]|$)\\s*`, 'i');
    const index = lines.findIndex(line => re.test(line));
    if (index < 0) return '';
    return lines[index].replace(re, '') || lines[index + 1] || '';
  };

  const stop =
    /^(genre|author|artist|illustrator|ilustrator|status|translator|type|volume|jilid|ilustrasi|prolog|bab|chapter|↓)|\bPDF\b|\d\s*MB\b/i;
  const start = lines.findIndex(line => /^sinopsis\b/i.test(line));
  const parts: string[] = [];
  if (start >= 0) {
    const inline = lines[start].replace(/^sinopsis\s*:?\s*/i, '');
    if (inline) parts.push(inline);
    for (let i = start + 1; i < lines.length && !stop.test(lines[i]); i++) {
      parts.push(lines[i]);
    }
  } else {
    // Some index posts open with the synopsis, without a heading.
    for (let i = 0; i < lines.length && !stop.test(lines[i]); i++) {
      parts.push(lines[i]);
    }
  }

  const status = field('status');
  return {
    summary: parts.join('\n\n') || undefined,
    genres: field('genre') || undefined,
    author: field('author') || undefined,
    artist: field('artist|illustrator|ilustrator') || undefined,
    status: /complete|tamat|selesai/i.test(status)
      ? NovelStatus.Completed
      : /ongoing|berjalan/i.test(status)
        ? NovelStatus.Ongoing
        : NovelStatus.Unknown,
  };
};

class ShinraNovelPlugin implements Plugin.PluginBase {
  id = 'shinranovel.blogspot.com';
  name = 'Shinra Novel';
  icon = 'shinranovel.png';
  site = SITE;
  version = '1.2.1';

  private cursor = 1;
  private seen: Record<string, boolean> = {};

  private async fetchHtml(url: string, isSearch = false): Promise<string> {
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

  private async feed(params: string, isSearch = false): Promise<Post[]> {
    const url = `${SITE}/feeds/posts/default?alt=json&${params}`;
    const text = await this.fetchHtml(url, isSearch);
    let entries: FeedEntry[];
    try {
      entries = JSON.parse(text).feed?.entry || [];
    } catch {
      throw createPluginError(PluginError.InvalidResponse, { url });
    }
    return entries.map(entry => {
      // Blogs with a short feed send `summary` instead of `content`.
      const html = entry.content?.$t || entry.summary?.$t || '';
      return {
        title: collapse(entry.title.$t),
        path: toPath(entry.link.find(l => l.rel === 'alternate')?.href),
        cover: hdCover(
          entry.media$thumbnail?.url ||
            parseHTML(html)('img').first().attr('src'),
        ),
        html,
      };
    });
  }

  // Used when the feed is unavailable: read post links off the homepage.
  private async homepagePosts(): Promise<Post[]> {
    const $ = parseHTML(await this.fetchHtml(SITE));
    const posts: Record<string, Post> = {};
    const order: string[] = [];
    $('a[href]').each((_, el) => {
      const node = $(el);
      const path = toPath(node.attr('href'));
      if (!path) return;
      if (!posts[path]) {
        posts[path] = { title: '', path, cover: '', html: '' };
        order.push(path);
      }
      const img = node.find('img').first();
      posts[path].title =
        posts[path].title || collapse(node.text() || img.attr('alt') || '');
      posts[path].cover =
        posts[path].cover ||
        hdCover(img.attr('data-src') || img.attr('src'));
    });
    return order.map(path => posts[path]);
  }

  async popularNovels(
    pageNo: number,
    _options: Plugin.PopularNovelsOptions,
  ): Promise<Plugin.NovelItem[]> {
    if (pageNo === 1) {
      this.cursor = 1;
      this.seen = {};
    }
    const items: Plugin.NovelItem[] = [];
    const add = (posts: Post[]) =>
      toItems(posts).forEach(({ key, item }) => {
        if (this.seen[key]) return;
        this.seen[key] = true;
        items.push(item);
      });

    let feedError: unknown;
    try {
      // Keep reading while a batch holds mostly chapter posts.
      for (let i = 0; i < 5 && items.length < 10; i++) {
        const posts = await this.feed(
          `max-results=${FEED_SIZE}&start-index=${this.cursor}`,
        );
        if (!posts.length) break;
        this.cursor += posts.length;
        add(posts);
      }
    } catch (error) {
      feedError = error;
    }
    if (!items.length && pageNo === 1) add(await this.homepagePosts());
    if (!items.length && feedError) throw feedError;
    return items;
  }

  async searchNovels(
    searchTerm: string,
    pageNo: number,
  ): Promise<Plugin.NovelItem[]> {
    const term = searchTerm.trim();
    if (!term) return [];
    const start = (Math.max(1, pageNo) - 1) * FEED_SIZE + 1;
    const posts = await this.feed(
      `q=${encodeURIComponent(term)}&max-results=${FEED_SIZE}&start-index=${start}`,
      true,
    );
    return toItems(posts).map(result => result.item);
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const path = novelPath.split('?')[0];
    const url = this.resolveUrl(path);
    const $ = parseHTML(await this.fetchHtml(url));
    const body = $('.post-body, .entry-content').first();
    const title = collapse(
      $('meta[property="og:title"]').attr('content') ||
        $('.post-title').first().text(),
    );
    if (!body.length || !title) {
      throw createPluginError(PluginError.NovelNotFound, { url });
    }

    const current: Post = {
      title,
      path,
      cover: hdCover(
        $('meta[property="og:image"]').attr('content') ||
          body.find('img').first().attr('src'),
      ),
      html: body.html() || '',
    };
    const key = seriesKey(title);
    // Other volumes of the same series; the novel still opens if this fails.
    const siblings = await this.feed(
      `q=${encodeURIComponent(seriesName(title))}&max-results=${FEED_SIZE}`,
      true,
    ).catch(() => [] as Post[]);
    const pages = [current].concat(
      siblings.filter(
        post =>
          post.path !== path &&
          isSeriesPost(post) &&
          seriesKey(post.title) === key,
      ),
    );
    pages.sort((a, b) => volumeOf(a.title) - volumeOf(b.title));

    const known: Record<string, boolean> = {};
    pages.forEach(page => (known[page.path] = true));
    const chapters: Plugin.ChapterItem[] = [];
    const push = (chapterPath: string, name: string) => {
      chapters.push({
        name,
        path: chapterPath,
        chapterNumber: chapters.length + 1,
      });
    };
    const added: Record<string, boolean> = {};
    pages.forEach(page => {
      const links = tocLinks(page.html, page.path);
      const fresh = links.filter(link => !known[link.path]);
      const volume = volumeOf(page.title);
      // Volumes often link to each other; that must not hide the post itself.
      // Only an index post that just points at its volumes is left out.
      if (!fresh.length) {
        if (!links.length || volume) push(page.path, page.title);
        return;
      }
      fresh.forEach(link => {
        if (added[link.path]) return;
        added[link.path] = true;
        push(link.path, volume ? `Vol ${volume} - ${link.name}` : link.name);
      });
    });
    // Never fail to open a novel just because no table of contents matched.
    if (!chapters.length) {
      pages.forEach(page => push(page.path, page.title));
    }

    return {
      name: seriesName(title),
      path: novelPath,
      cover: pages[0].cover || current.cover,
      ...readMeta(pages[0].html || current.html),
      chapters,
    };
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const url = this.resolveUrl(chapterPath);
    const body = await fetchChapterHtml(url, () => this.fetchHtml(url));
    const $ = parseHTML(body);
    const content = $('.post-body, .entry-content').first();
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

  resolveUrl = (path: string, _isNovel?: boolean): string => {
    if (path.startsWith('http')) return path;
    return `${SITE}${path.startsWith('/') ? '' : '/'}${path}`;
  };
}

export default new ShinraNovelPlugin();
