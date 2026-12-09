'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { mkdir, mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { runCore } = require('./bridge');

const python = process.env.DIAGLET_TEST_PYTHON || 'python3';

test('missing Python, missing SDK, and SDK startup failures give distinct guidance', async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'diaglet-bridge-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const execute = promisify(execFile);
  await execute(python, ['-I', '-m', 'venv', '--without-pip', directory]);
  const isolated = process.platform === 'win32'
    ? path.join(directory, 'Scripts', 'python.exe')
    : path.join(directory, 'bin', 'python');
  // The large request can still be in the pipe while the child exits.
  const request = { document: ' '.repeat(1024 * 1024) };
  await assert.rejects(runCore(path.join(directory, 'missing-python'), request), {
    message: 'Python was not found. Set Diaglet: Python Path.',
  });
  await assert.rejects(runCore(isolated, request), (error) => {
    assert.match(error.message, /The selected Python cannot run the Diaglet SDK/);
    assert.match(error.message, /Diaglet: Python Path/);
    assert.match(error.message, /python -m pip install --no-index <local-wheel\.whl>/);
    assert.match(error.message, /public distribution source is not yet decided/);
    assert.ok(!error.message.includes(directory));
    return true;
  });
  const { stdout } = await execute(isolated, ['-I', '-c', 'import sysconfig; print(sysconfig.get_path("purelib"))']);
  const sdk = path.join(stdout.trim(), 'diaglet');
  await mkdir(sdk);
  await writeFile(path.join(sdk, 'editor.py'), 'import missing_diaglet_dependency\n');
  await assert.rejects(runCore(isolated, request), {
    message: 'The Diaglet SDK call failed. Check the configured Python and its Diaglet installation.',
  });
});

test('the installed Python SDK previews and edits an unsaved document snapshot', async () => {
  await assert.rejects(runCore(python, { document: '{' }), { code: 'invalid_json' });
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
