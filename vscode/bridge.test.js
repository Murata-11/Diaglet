'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runCore } = require('./bridge');

const python = process.env.DIAGLET_TEST_PYTHON || 'python3';

test('the installed Python SDK previews and edits an unsaved document snapshot', async () => {
  const original = JSON.stringify({
    version: 1,
    shapes: {
      origin: {
        kind: 'rectangle',
        geometry: { x: 1, y: 2, width: 50, height: 30 },
        metadata: { memo: '編集者' },
      },
    },
    connections: {},
  });
  const added = await runCore(python, {
    document: original,
    edit: { operation: 'add', id: 'second', x: 70, y: 0, label: '<image href="elsewhere">' },
  });
  const preview = await runCore(python, { document: added.document });
  assert.deepEqual(preview.shape_ids, ['origin', 'second']);
  const image = Buffer.from(preview.image, 'base64').toString('utf8');
  assert.match(image, /<svg /);
  assert.match(image, /&lt;image/);
  assert.doesNotMatch(image, /<image/);
  const moved = await runCore(python, {
    document: added.document,
    edit: { operation: 'move', id: 'second', x: 90, y: -21 },
  });
  assert.equal(JSON.parse(moved.document).shapes.second.geometry.x, 90);
  await assert.rejects(runCore(python, {
    document: moved.document,
    edit: { operation: 'move', id: 'second', x: null, y: 1 },
  }), /coordinates/);
  const deleted = await runCore(python, {
    document: moved.document,
    edit: { operation: 'delete', id: 'second' },
  });
  assert.deepEqual(JSON.parse(deleted.document), JSON.parse(original));
});

test('the installed Python bridge validates unsaved text without rendering', async () => {
  const document = '{\r\n  "日本語😀": ,\r\n}';
  await assert.rejects(runCore(python, { document, validate: true }), (error) => {
    assert.equal(error.code, 'invalid_json');
    assert.equal(error.path, '');
    assert.equal(error.line, 2);
    assert.equal(error.column, 11);
    return true;
  });
  assert.deepEqual(await runCore(python, {
    document: '{"version":1,"shapes":{},"connections":{}}', validate: true,
  }), { valid: true });
});
