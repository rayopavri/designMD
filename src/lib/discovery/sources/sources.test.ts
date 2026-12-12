import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseAlgoliaHits } from './hackernews';
import { githubSearchQuery, parseGitHubSearch } from './github';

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
