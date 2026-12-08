'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { chromium } = require('playwright-core');

function editorHtml() {
  let provider;
  const vscode = {
    EventEmitter: class { constructor() { this.event = () => {}; } },
    Uri: { joinPath: (...parts) => parts.join('/') },
    window: { registerCustomEditorProvider: (_name, instance) => {
      provider = instance;
      return { dispose() {} };
    } },
  };
  const context = {
    module: { exports: {} },
    require(name) {
      if (name === 'vscode') return vscode;
      if (name === './document') return { DiagramDocument: {} };
      if (name === './review') return { Review: class {} };
      return require(name);
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'extension.js'), 'utf8'), context);
  context.module.exports.activate({ extensionUri: '/extension', subscriptions: [] });
  return provider.html({ asWebviewUri: (uri) => uri, cspSource: 'test:' }, '/extension/media')
    .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '')
    .replace(/<script nonce="[^"]+" src="[^"]+"><\/script>/g, '');
}

test('canvas keys respect form, IME, prior handlers, and preview focus', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.DIAGLET_TEST_CHROMIUM || '/usr/bin/chromium', headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(editorHtml());
  await page.evaluate(() => {
    window.sent = [];
    window.acquireVsCodeApi = () => ({ postMessage: (message) => window.sent.push(message) });
  });
  for (const filename of ['selection.js', 'editor.js']) {
    await page.addScriptTag({ path: path.join(__dirname, '..', 'media', filename) });
  }
  const refresh = (shapes = ['a', 'b']) => page.evaluate((ids) => {
    window.dispatchEvent(new MessageEvent('message', { data: {
      type: 'preview', version: 1, image: '', shape_ids: ids, view_box: '0 0 100 100',
      shape_geometry: ids.map((id, index) => ({ id, kind: 'rectangle',
        geometry: { x: index * 40, y: 0, width: 20, height: 20 } })),
    } }));
  }, shapes);
  const key = (selector, name, options = {}) => page.evaluate(({ selector, name, options }) => {
    const target = document.querySelector(selector);
    target.focus();
    const event = new KeyboardEvent('keydown', { key: name, bubbles: true,
      cancelable: true, ...options });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  }, { selector, name, options });
  const status = () => page.locator('#selection-status').textContent();
  const sent = () => page.evaluate(() => window.sent.filter((message) => message.type === 'edit'));

  await refresh();
  await page.locator('#selection-overlay [data-shape-id="a"]').click();
  assert.match(await status(), /1 selected/);
  assert.equal(await key('#id', 'Escape'), false);
  assert.match(await status(), /1 selected/);
  assert.equal(await key('#id', 'ArrowRight'), false);
  assert.deepEqual(await sent(), []);

  assert.equal(await key('#selection-overlay [data-shape-id="b"]', 'Enter', { isComposing: true }), false);
  assert.match(await status(), /1 selected · focus: a/);
  assert.equal(await key('#selection-overlay [data-shape-id="b"]', 'Enter'), true);
  assert.match(await status(), /1 selected · focus: b/);
  await page.evaluate(() => {
    document.querySelector('#selection-overlay').addEventListener('keydown', (event) => {
      if (event.key === ' ') event.preventDefault();
    }, { capture: true });
  });
  assert.equal(await key('#selection-overlay [data-shape-id="a"]', ' '), true);
  assert.match(await status(), /1 selected · focus: b/);
  assert.equal(await key('#canvas', 'Escape', { isComposing: true }), false);
  assert.match(await status(), /1 selected/);
  assert.equal(await key('#canvas', 'ArrowRight', { isComposing: true }), false);
  assert.deepEqual(await sent(), []);
  await page.evaluate(() => {
    const editable = document.createElement('div');
    editable.id = 'canvas-text';
    editable.contentEditable = 'true';
    document.querySelector('#canvas').append(editable);
  });
  assert.equal(await key('#canvas-text', 'Escape'), false);
  assert.equal(await key('#canvas-text', 'ArrowRight'), false);
  assert.match(await status(), /1 selected/);
  assert.deepEqual(await sent(), []);

  await page.locator('#selection-overlay [data-shape-id="b"]').focus();
  await refresh();
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.shapeId), 'b');
  assert.equal(await page.evaluate(() => document.activeElement?.parentElement?.id), 'selection-overlay');
  assert.equal(await key('#selection-overlay [data-shape-id="b"]', 'ArrowRight'), true);
  assert.equal((await sent()).length, 1);
  await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', {
    data: { type: 'editEnded' },
  })));

  await page.locator('#shape-selection button[data-shape-id="a"]').focus();
  await refresh();
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.shapeId), 'a');
  assert.equal(await page.evaluate(() => document.activeElement?.parentElement?.id), 'shape-selection');
  await refresh(['b']);
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'canvas');
  assert.equal(await key('#canvas', 'Escape'), true);
  assert.match(await status(), /0 selected/);

  await page.locator('#id').focus();
  await refresh(['a', 'b']);
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'id');
});
