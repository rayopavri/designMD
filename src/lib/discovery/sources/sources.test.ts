import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseAlgoliaHits } from './hackernews';
import { githubSearchQuery, parseGitHubSearch } from './github';
import { parseAwwwardsSotd } from './awwwards';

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

  it('uses the visit link as the candidate URL and credits the author', () => {
    const [c] = parseAwwwardsSotd(`<ul>${card(fineActs, 'https://fineacts.co/')}</ul>`);
    assert.equal(c.sourceId, '66893');
    assert.equal(c.sourceUrl, 'https://fineacts.co/');
    assert.equal(c.authorHandle, 'HOLOGRAPHIK');
    assert.equal(c.authorUrl, 'https://www.awwwards.com/HOLOGRAPHIK/');
    const raw = JSON.parse(c.rawContent);
    assert.equal(raw.title, 'Fine Acts');
    assert.deepEqual(raw.tags, ['Art & Illustration', 'Colorful', 'Portfolio']);
    assert.equal(raw.awwwardsUrl, 'https://www.awwwards.com/sites/fine-acts');
    assert.equal(raw.awardedAt, '2026-12-13T00:00:00.000Z');
  });

  it('skips cards without a live site, Awwwards links, unsafe schemes, repeats and other types', () => {
    const html = [
      card({ ...fineActs, id: 1 }, null),
      card({ ...fineActs, id: 2 }, 'https://www.awwwards.com/sites/fine-acts'),
      card({ ...fineActs, id: 3 }, 'javascript:alert(1)'),
      card({ ...fineActs, id: 4, type: 'collection' }, 'https://collection.example'),
      card({ ...fineActs, id: 5 }, 'https://keep.example/en'),
      card({ ...fineActs, id: 5 }, 'https://keep.example/en'),
    ].join('');
    const out = parseAwwwardsSotd(html);
    assert.deepEqual(out.map((c) => c.sourceId), ['5']);
    assert.equal(out[0].sourceUrl, 'https://keep.example/en');
  });

  it('returns nothing for a page without cards', () => {
    assert.deepEqual(parseAwwwardsSotd('<html><body>Just a moment...</body></html>'), []);
    assert.deepEqual(parseAwwwardsSotd(''), []);
  });
});
