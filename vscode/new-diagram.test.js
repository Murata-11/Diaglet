'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { registerNewDiagram } = require('./new-diagram');

test('new diagram command opens distinct untitled custom editors without saving', async () => {
  let command;
  const opened = [];
  let next = 0;
  const vscode = {
    workspace: { openTextDocument(...args) {
      assert.deepEqual(args, []);
      return Promise.resolve({ uri: { scheme: 'untitled', path: `Untitled-${++next}` } });
    } },
    commands: {
      registerCommand(id, handler) {
        assert.equal(id, 'diaglet.newDiagram');
        command = handler;
        return { dispose() {} };
      },
      executeCommand(...args) { opened.push(args); return Promise.resolve(); },
    },
  };
  registerNewDiagram(vscode);
  await command();
  await command();
  assert.equal(opened.length, 2);
  for (const [id, uri, viewType, options] of opened) {
    assert.equal(id, 'vscode.openWith');
    assert.equal(uri.scheme, 'untitled');
    assert.match(uri.path, /^Untitled-\d+$/);
    assert.equal(viewType, 'diaglet.diagramEditor');
    assert.deepEqual(options, { preview: false });
  }
  assert.notEqual(opened[0][1].path, opened[1][1].path);
});
