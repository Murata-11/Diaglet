'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('one batch edit raises one VS Code undo event and restores the snapshot', async () => {
  let provider;
  const events = [];
  class EventEmitter {
    constructor() { this.event = () => {}; }
    fire(event) { events.push(event); }
    dispose() {}
  }
  const vscode = {
    EventEmitter,
    Uri: { joinPath: (...parts) => parts.join('/') },
    window: {
      registerCustomEditorProvider: (_name, instance) => {
        provider = instance;
        return { dispose() {} };
      },
    },
  };
  const core = async ({ document, edit }) => {
    if (!edit) return { image: '', shape_ids: [], shape_geometry: [], view_box: '0 0 1 1' };
    assert.deepEqual([...edit.ids], ['a', 'b']);
    const data = JSON.parse(document);
    for (const id of edit.ids) data.shapes[id].geometry.x += edit.dx;
    return { document: JSON.stringify(data) };
  };
  const source = fs.readFileSync(path.join(__dirname, 'extension.js'), 'utf8');
  const context = {
    module: { exports: {} },
    require(name) {
      if (name === 'vscode') return vscode;
      if (name === './document') return { DiagramDocument: {}, core };
      if (name === './review') return { Review: class {} };
      return require(name);
    },
  };
  vm.runInNewContext(source, context, { filename: 'extension.js' });
  context.module.exports.activate({ extensionUri: '/extension', subscriptions: [] });

  const before = JSON.stringify({
    version: 1,
    shapes: Object.fromEntries(['a', 'b', 'c'].map((id) => [
      id, { geometry: { x: 0, y: 0, width: 10, height: 10 }, kind: 'rectangle' },
    ])),
    connections: {},
  });
  const document = {
    text: before, savedText: before, version: 0, historyEpoch: 0, notice: '',
    enqueue: (operation) => Promise.resolve().then(operation),
    onChange: () => ({ dispose() {} }),
    scheduleDiskCheck() {},
    update(text) { this.text = text; this.version++; },
  };
  let receive;
  const webview = {
    cspSource: 'test:',
    asWebviewUri: (uri) => uri,
    postMessage: async () => true,
    onDidReceiveMessage: (callback) => {
      receive = callback;
      return { dispose() {} };
    },
  };
  provider.resolveCustomEditor(document, {
    webview,
    onDidDispose: () => ({ dispose() {} }),
  });
  await receive({
    type: 'edit', version: 0,
    edit: { operation: 'move_many', ids: ['a', 'b'], dx: 1, dy: 0 },
  });
  assert.equal(events.length, 1);
  const after = document.text;
  assert.notEqual(after, before);
  await events[0].undo();
  assert.equal(document.text, before);
  await events[0].redo();
  assert.equal(document.text, after);
});
