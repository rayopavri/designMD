import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sourceImagePath } from './upload-sources';

describe('sourceImagePath', () => {
  it('keys the original by bundle id with its type extension', () => {
    const id = '90935885-a36b-4514-b92d-0651a7798e82';
    assert.equal(sourceImagePath(id, 'image/png'), `${id}.png`);
    assert.equal(sourceImagePath(id, 'image/jpeg'), `${id}.jpg`);
    assert.equal(sourceImagePath(id, 'image/webp'), `${id}.webp`);
  });

  it('refuses types uploads never accept', () => {
    assert.equal(sourceImagePath('x', 'image/gif'), null);
    assert.equal(sourceImagePath('x', 'text/html'), null);
  });
});
