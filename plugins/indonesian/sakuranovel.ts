import { CheerioAPI, load as parseHTML } from 'cheerio';
import { fetchApi } from '@libs/fetch';
import { Plugin } from '@/types/plugin';
import { Filters, FilterTypes } from '@libs/filterInputs';

// The obfuscated wrapper is the source's current chapter container.
const CHAPTER_CONTENT_SELECTORS = [
  '.tldariinggrissendiribrojangancopy .entry-content',
  '.entry-content',
];

const PROMO_TEXT = 'Baca novel lain di sakuranovel';

class SakuraNovel implements Plugin.PluginBase {
  id = 'sakura.id';
  name = 'SakuraNovel';
  icon = 'src/id/sakuranovel/icon.png';
  site = 'https://sakuranovel.id/';
  version = '1.0.2';

  parseNovels(loadedCheerio: CheerioAPI) {
    const novels: Plugin.NovelItem[] = [];

    loadedCheerio('.flexbox2-item').each((i, el) => {
      const novelName = loadedCheerio(el)
        .find('.flexbox2-title span')
        .first()
        .text()
        .trim();
      const novelCover = loadedCheerio(el).find('img').attr('src');
      const novelUrl = loadedCheerio(el)
        .find('.flexbox2-content > a')
        .attr('href');

      if (!novelUrl) return;

      novels.push({
        name: novelName || 'Untitled',
        cover: novelCover,
        path: novelUrl.replace(this.site, ''),
      });
    });

    return novels;
  }

  async popularNovels(
    page: number,
    { filters }: Plugin.PopularNovelsOptions<typeof this.filters>,
  ): Promise<Plugin.NovelItem[]> {
    let link = `${this.site}advanced-search/page/${page}/?title&author&yearx`;
    link += `&status=${filters.status.value}`;
    link += `&type=${filters.type.value}`;
    link += `&order=${filters.sort.value}`;

    if (filters.lang.value.length)
      link += filters.lang.value.map(i => `&country[]=${i}`).join('');
    if (filters.genre.value.length)
      link += filters.genre.value.map(i => `&genre[]=${i}`).join('');

    const result = await fetchApi(link);
    const body = await result.text();
    return this.parseNovels(parseHTML(body));
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const url = new URL(novelPath, this.site).href;
    const result = await fetchApi(url);
    const body = await result.text();
    const $ = parseHTML(body);

    $('.series-synops div').remove();

    const novel: Plugin.SourceNovel = {
      path: novelPath,
      name: $('.series-title h2').text().trim() || 'Untitled',
      cover: $('.series-thumb img').attr('src'),
      author: $(".series-infolist > li b:contains('Author') +").text().trim(),
      status: $('.status').text().trim(),
      summary: $('.series-synops').text().trim(),
      chapters: [],
    };

    novel.genres = $('.series-genres')
      .children('a')
      .map((i, el) => $(el).text())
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
    const chapters: Plugin.ChapterItem[] = [];

    $('.series-flexright li').each((i, el) => {
      const chapterName = $(el)
        .find('a span')
        .first()
        .text()
        .replace(chapterTitle, '')
        .replace(imageTitle || '', '')
        .replace(/Bahasa Indonesia/i, '')
        .replace(/\s+/g, ' ')
        .trim();

      const dateParts = $(el)
        .find('.date')
        .text()
        .trim()
        .split('/')
        .map(Number);
      const chapterUrl = $(el).find('a').attr('href');

      if (!chapterUrl) return;

      const releaseTime =
        dateParts.length === 3 && dateParts.every(Number.isFinite)
          ? new Date(dateParts[2], dateParts[1] - 1, dateParts[0]).toISOString()
          : '';

      chapters.push({
        name: chapterName || $(el).find('a').text().trim() || 'Chapter',
        releaseTime,
        path: chapterUrl,
      });
    });

    novel.chapters = chapters.reverse();
    return novel;
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const url = new URL(chapterPath, this.site).href;
    const result = await fetchApi(url);
    const body = await result.text();
    const $ = parseHTML(body);

    $('script, style, ins, noscript').remove();

    for (const selector of CHAPTER_CONTENT_SELECTORS) {
      const content = $(selector).first();
      if (!content.length) continue;
      content.find(`p:contains('${PROMO_TEXT}')`).remove();
      const chapterText = (content.html() || '').trim();
      if (chapterText) return chapterText;
    }

    const paragraphs = $('p.ds-markdown-paragraph')
      .map((i, el) => {
        const paragraph = $(el);
        if (paragraph.text().includes(PROMO_TEXT)) return '';
        return $.html(el) || '';
      })
      .get()
      .join('');
    if (paragraphs.trim()) return paragraphs;

    const legacy = $('.entry-pagination')
      .first()
      .nextUntil('.entry-pagination')
      .filter((i, el) => {
        const sibling = $(el);
        return !!sibling.text().trim() || sibling.find('img').length > 0;
      })
      .first();

    legacy.find(`p:contains('${PROMO_TEXT}')`).remove();
    const legacyInner = legacy.find('div').first();
    const legacyInnerClass = legacyInner.attr('class');
    if (
      legacyInnerClass &&
      !legacyInner.text().trim() &&
      !legacyInner.find('img').length
    ) {
      legacy.find(`.${legacyInnerClass.split(' ')[0]}`).remove();
    }

    return (legacy.html() || '').trim();
  }

  async searchNovels(
    searchTerm: string,
    page: number,
  ): Promise<Plugin.NovelItem[]> {
    const url = `${this.site}page/${page}/?s=${encodeURIComponent(searchTerm)}`;
    const result = await fetchApi(url);
    const body = await result.text();
    return this.parseNovels(parseHTML(body));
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
