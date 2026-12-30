import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { describeGates, frameCode, liveCapture, openCode, readCode, readOutput, replacedThePage, type LiveBrowserClient } from './live-capture';

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (...args: string[]) => unknown;

/** A session whose calls print these lines, in order. Records the deletes. */
function fake(outputs: Array<object | null>) {
  const deleted: string[] = [];
  let i = 0;
  const client = {
    browser: async () => ({ success: true, id: 's1' }),
    browserExecute: async () => {
      const o = outputs[i++];
      if (!o) throw new Error('timed out');
      return { success: true, stdout: `noise\n${JSON.stringify(o)}\n` };
    },
    deleteBrowser: async (id: string) => {
      deleted.push(id);
      return { success: true };
    },
  } as unknown as LiveBrowserClient;
  return { client, deleted };
}

const jpeg = (s: string) => Buffer.from(s).toString('base64');
const age = JSON.stringify({ kind: 'age', label: 'YES', click: true });

describe('live capture', () => {
  it('sends code that parses', () => {
    for (const code of [openCode('https://a.com/?q="\'`${x}', 5000), frameCode(100, 3), frameCode(100, 0, true), readCode()]) {
      assert.doesNotThrow(() => new AsyncFunction('page', code));
    }
  });

  it('returns frames, gates and page text, and closes the session', async () => {
    const { client, deleted } = fake([
      { url: 'https://a.com/', failed: '' },
      { gates: [age], jpeg: jpeg('one') },
      null,
      { gates: [], jpeg: jpeg('three') },
      { url: 'https://a.com/en', measured: null, text: 'Hello', html: '<html></html>' },
    ]);
    const c = await liveCapture(client, 'https://a.com');
    assert.deepEqual(c.frames.map(String), ['one', 'three']);
    assert.deepEqual(c.gates.map((g) => g.label), ['YES']);
    assert.equal(c.text, 'Hello');
    assert.equal(c.finalUrl, 'https://a.com/en');
    assert.deepEqual(deleted, ['s1']);
  });

  it('closes the session when the page or every frame fails', async () => {
    for (const outputs of [[null], [{ url: 'chrome-error://chromewebdata/' }], [{ url: 'https://a.com/' }, null, null, null]]) {
      const { client, deleted } = fake(outputs);
      await assert.rejects(liveCapture(client, 'https://a.com'));
      assert.deepEqual(deleted, ['s1']);
    }
  });

  it('treats cut-off output as missing', () => {
    assert.equal(readOutput('{"jpeg":"abc'), null);
    assert.equal(readOutput(undefined), null);
  });

  it('knows which gates hid the page itself', () => {
    const g = (kind: 'age' | 'consent' | 'popup') => ({ kind, label: '', click: true });
    assert.equal(replacedThePage([g('consent'), g('popup')]), false);
    assert.equal(replacedThePage([g('consent'), g('age')]), true);
    assert.equal(describeGates([g('age'), g('consent'), g('age')]), 'age check, cookie banner');
  });
});

it('openCode keeps the address intact and escapes script-ending characters', () => {
  const url = 'https://a.com/?q=</script>\u2028"x';
  const code = openCode(url, 0);
  assert.ok(!code.includes('</script>'));
  assert.equal(JSON.parse(/page\.goto\((".*?"), \{ waitUntil/.exec(code)![1]), url);
});
