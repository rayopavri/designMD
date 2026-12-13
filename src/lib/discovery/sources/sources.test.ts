import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseAlgoliaHits } from './hackernews';
import { githubSearchQuery, parseGitHubSearch } from './github';
import {
  AWWWARDS_MIN_SCORE,
  AWWWARDS_SOTD_URL,
  AwwwardsFetchError,
  awwwardsListingUrl,
  cardToCandidate,
  classifyLoadedPage,
  classifyStatus,
  createAwwwardsFetcher,
  isAwwwardsListing,
  parseAwwwardsListing,
  parseAwwwardsScore,
} from './awwwards';

describe('hacker news adapter', () => {
  it('keeps link posts and drops text posts', () => {
    const out = parseAlgoliaHits({
      hits: [
        { objectID: '1', url: 'https://example.com', title: 'Show HN: Example', author: 'maker', points: 12 },
        { objectID: '2', url: null, title: 'Show HN: no link' },
        { url: 'https://nobody.example' },
      ],
    });
    assert.equal(out.length, 1);
    assert.equal(out[0].sourceId, '1');
    assert.equal(out[0].authorUrl, 'https://news.ycombinator.com/user?id=maker');
    assert.equal(JSON.parse(out[0].rawContent).title, 'Show HN: Example');
  });
});

describe('github adapter', () => {
  const repo = {
    id: 99,
    full_name: 'acme/rocket',
    description: 'A rocket',
    homepage: 'rocket.dev',
    html_url: 'https://github.com/acme/rocket',
    stargazers_count: 400,
    topics: ['ui'],
    owner: { login: 'acme', html_url: 'https://github.com/acme' },
    license: { spdx_id: 'MIT' },
  };

  it('uses the homepage as the candidate URL and keeps attribution', () => {
    const [c] = parseGitHubSearch({ items: [repo] });
    assert.equal(c.sourceId, '99');
    assert.equal(c.sourceUrl, 'https://rocket.dev/');
    assert.equal(c.authorHandle, 'acme');
    assert.equal(c.license, 'MIT');
    assert.equal(JSON.parse(c.rawContent).stars, 400);
  });

  it('skips repos without a product homepage, forks and archived repos', () => {
    const out = parseGitHubSearch({
      items: [
        { ...repo, id: 1, homepage: '' },
        { ...repo, id: 2, homepage: 'https://github.com/acme/rocket#readme' },
        { ...repo, id: 3, fork: true },
        { ...repo, id: 4, archived: true },
        { ...repo, id: 5, homepage: 'javascript:alert(1)' },
        { ...repo, id: 6, license: { spdx_id: 'NOASSERTION' } },
      ],
    });
    assert.deepEqual(out.map((c) => c.sourceId), ['6']);
    assert.equal(out[0].license, null);
  });

  it('builds a dated query', () => {
    assert.equal(
      githubSearchQuery(new Date('2026-12-15T00:00:00Z')),
      'created:>=2026-12-01 stars:>=50 fork:false archived:false',
    );
  });
});

describe('awwwards adapter', () => {
  const card = (model: Record<string, unknown>, visit: string | null, author = 'HOLOGRAPHIK') => {
    const json = JSON.stringify(model).replace(/"/g, '&quot;').replace(/\//g, '\\/');
    const visitLink = visit
      ? `<a class="figure-rollover__bt" href="${visit}" target="_blank" rel="noopener nofollow" data-controller="visit-count" data-visit-count-identifier-value="x"><svg></svg></a>`
      : '';
    return `<li class="col-3 js-collectable" data-controller="collectable" data-collectable-model-value="${json}">
      <a aria-label="t" class="figure-rollover__link" href="https://www.awwwards.com/sites/${String(model.slug)}"></a>
      <div class="figure-rollover__bts">${visitLink}</div>
      <figure class="avatar-name"><a class="avatar-name__link" href="https://www.awwwards.com/${author}/">
      <figcaption class="avatar-name__name"><h3 class="avatar-name__title">${author}</h3></figcaption></a></figure></li>`;
  };
  const fineActs = {
    collectableIdentifier: 'fine-acts',
    id: 66893,
    slug: 'fine-acts',
    title: 'Fine Acts',
    createdAt: 1797120000,
    tags: ['Art & Illustration', 'Colorful', 'Portfolio'],
    type: 'submission',
  };

  it('reads the live site, Awwwards page and author from a card', () => {
    const [c] = parseAwwwardsListing(`<ul>${card(fineActs, 'https://fineacts.co/')}</ul>`);
    assert.equal(c.id, '66893');
    assert.equal(c.siteUrl, 'https://fineacts.co/');
    assert.equal(c.awwwardsUrl, 'https://www.awwwards.com/sites/fine-acts');
    assert.equal(c.authorHandle, 'HOLOGRAPHIK');
    assert.equal(c.authorUrl, 'https://www.awwwards.com/HOLOGRAPHIK/');
    assert.equal(c.awardedAt?.toISOString(), '2026-12-13T00:00:00.000Z');
    assert.deepEqual(c.tags, ['Art & Illustration', 'Colorful', 'Portfolio']);
  });

  it('skips cards without a live site or slug, Awwwards links, unsafe schemes, repeats and other types', () => {
    const html = [
      card({ ...fineActs, id: 1 }, null),
      card({ ...fineActs, id: 2 }, 'https://www.awwwards.com/sites/fine-acts'),
      card({ ...fineActs, id: 3 }, 'javascript:alert(1)'),
      card({ ...fineActs, id: 4, type: 'collection' }, 'https://collection.example'),
      card({ ...fineActs, id: 6, slug: '../admin' }, 'https://bad-slug.example'),
      card({ ...fineActs, id: 5 }, 'https://keep.example/en'),
      card({ ...fineActs, id: 5 }, 'https://keep.example/en'),
    ].join('');
    const out = parseAwwwardsListing(html);
    assert.deepEqual(out.map((c) => c.id), ['5']);
    assert.equal(out[0].siteUrl, 'https://keep.example/en');
  });

  it('returns nothing for a page without cards', () => {
    assert.deepEqual(parseAwwwardsListing('<html><body>Just a moment...</body></html>'), []);
    assert.deepEqual(parseAwwwardsListing(''), []);
  });

  it('reads the overall score from the page header, not the category scores', () => {
    const page = `<div class="box-score"><div class="box-score__top"><strong>SOTD</strong></div>
      <div class="box-score__bottom"><div class="box-score__note"> <strong>7.33</strong> <sub class="hidden-sm">/10</sub></div></div></div>
      <div class="layout-overall__score"><strong>7.44 / 10</strong></div>`;
    assert.equal(parseAwwwardsScore(page), 7.33);
    assert.equal(parseAwwwardsScore('<div class="layout-overall__score"><strong>7.44 / 10</strong></div>'), null);
    assert.equal(parseAwwwardsScore('<div class="box-score__note"><strong>42</strong></div>'), null);
  });

  it('keeps 7.40 exactly and drops anything below it', () => {
    assert.equal(AWWWARDS_MIN_SCORE, 7.4);
    const keep = (score: number) => score >= AWWWARDS_MIN_SCORE;
    assert.equal(keep(7.4), true);
    assert.equal(keep(7.39), false);
  });

  it('builds listing page URLs and recognises a real listing', () => {
    assert.equal(awwwardsListingUrl(1), AWWWARDS_SOTD_URL);
    assert.equal(awwwardsListingUrl(3), `${AWWWARDS_SOTD_URL}?page=3`);
    assert.equal(isAwwwardsListing(card(fineActs, 'https://fineacts.co/')), true);
    assert.equal(isAwwwardsListing('<html>Just a moment...</html>'), false);
  });

  it('sends one request at a time, spaced out', async () => {
    const originalFetch = globalThis.fetch;
    const times: number[] = [];
    globalThis.fetch = (async () => {
      times.push(Date.now());
      return new Response('<div class="box-score__note"><strong>7.5</strong></div>', { status: 200 });
    }) as typeof fetch;
    try {
      const fetcher = createAwwwardsFetcher({ minIntervalMs: 60 });
      const valid = (html: string) => parseAwwwardsScore(html) != null;
      await fetcher.get('https://www.awwwards.com/sites/a', valid);
      await fetcher.get('https://www.awwwards.com/sites/b', valid);
      assert.equal(fetcher.requests, 2);
      assert.equal(fetcher.viaFirecrawl, false);
      assert.ok(times[1] - times[0] >= 55, `gap ${times[1] - times[0]}ms`);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('tells a missing page, a refusal and a page without content apart', () => {
    assert.equal(classifyStatus(404), 'missing');
    assert.equal(classifyStatus(410), 'missing');
    assert.equal(classifyStatus(403), 'refused');
    assert.equal(classifyStatus(429), 'refused');
    assert.equal(classifyStatus(503), 'refused');
    assert.equal(classifyLoadedPage('<html><title>Just a moment...</title></html>'), 'refused');
    assert.equal(classifyLoadedPage('<div class="cf-turnstile"></div>'), 'refused');
    assert.equal(classifyLoadedPage('<html><h1>Some site</h1></html>'), 'no_content');
  });

  it('switches to Firecrawl only when Awwwards refuses, not for a missing or scoreless page', async () => {
    const originalFetch = globalThis.fetch;
    const responses: Record<string, Response> = {
      '/sites/gone': new Response('not found', { status: 404 }),
      '/sites/noscore': new Response('<html><h1>No score here</h1></html>', { status: 200 }),
      '/sites/refused': new Response('forbidden', { status: 403 }),
    };
    globalThis.fetch = (async (input: string | URL | Request) => {
      const path = new URL(String(input instanceof Request ? input.url : input)).pathname;
      return responses[path] ?? new Response('', { status: 500 });
    }) as typeof fetch;
    const kindOf = async (p: Promise<unknown>) => {
      try {
        await p;
        return 'ok';
      } catch (err) {
        return err instanceof AwwwardsFetchError ? err.kind : 'other';
      }
    };
    try {
      const fetcher = createAwwwardsFetcher({ minIntervalMs: 0 });
      const valid = (html: string) => parseAwwwardsScore(html) != null;
      assert.equal(await kindOf(fetcher.get('https://www.awwwards.com/sites/gone', valid)), 'missing');
      assert.equal(fetcher.viaFirecrawl, false);
      assert.equal(await kindOf(fetcher.get('https://www.awwwards.com/sites/noscore', valid)), 'no_content');
      assert.equal(fetcher.viaFirecrawl, false);
      // No Firecrawl key in tests: the refusal comes back as such, and the run has switched.
      assert.equal(await kindOf(fetcher.get('https://www.awwwards.com/sites/refused', valid)), 'refused');
      assert.equal(fetcher.viaFirecrawl, true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('records the score with the candidate', () => {
    const [c] = parseAwwwardsListing(card(fineActs, 'https://fineacts.co/'));
    const candidate = cardToCandidate(c, 7.52);
    assert.equal(candidate.sourceId, '66893');
    assert.equal(candidate.sourceUrl, 'https://fineacts.co/');
    const raw = JSON.parse(candidate.rawContent);
    assert.equal(raw.score, 7.52);
    assert.equal(raw.award, 'Awwwards Site of the Day');
  });
});
