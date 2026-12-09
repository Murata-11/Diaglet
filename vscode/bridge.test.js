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
  assert.deepEqual(preview.shape_geometry.map((shape) => shape.id), preview.shape_ids);
  assert.match(preview.view_box, /^-?\d/);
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

test('one editor bridge call moves only selected shapes and keeps a manual route', async () => {
  const shape = (x) => ({
    kind: 'rectangle', geometry: { x, y: 10, width: 20, height: 20 },
  });
  const original = {
    version: 1,
    shapes: { a: shape(0), b: shape(40), c: shape(80) },
    connections: { route: { source: 'a', target: 'c', waypoints: [[35, 50], [75, 50]] } },
  };
  const response = await runCore(python, {
    document: JSON.stringify(original),
    edit: { operation: 'move_many', ids: ['a', 'b'], dx: 1, dy: 0 },
  });
  const result = JSON.parse(response.document);
  assert.equal(result.shapes.a.geometry.x, 1);
  assert.equal(result.shapes.b.geometry.x, 41);
  assert.deepEqual(result.shapes.c, original.shapes.c);
  assert.deepEqual(result.connections, original.connections);
});
