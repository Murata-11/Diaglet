'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { chromium } = require('playwright-core');
const { runCore } = require('../bridge');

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
  const image = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"/>').toString('base64');
  const refresh = (shapes = ['a', 'b']) => page.evaluate(({ ids, image }) => {
    window.dispatchEvent(new MessageEvent('message', { data: {
      type: 'preview', version: 1, image, shape_ids: ids, view_box: '0 0 100 100',
      shape_geometry: ids.map((id, index) => ({ id, kind: 'rectangle',
        geometry: { x: index * 40, y: 0, width: 20, height: 20 } })),
    } }));
  }, { ids: shapes, image });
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

test('drag previews a group and sends one viewBox-scaled move on release', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.DIAGLET_TEST_CHROMIUM || '/usr/bin/chromium', headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(editorHtml());
  await page.addStyleTag({ path: path.join(__dirname, '..', 'media', 'editor.css') });
  await page.evaluate(() => {
    window.sent = [];
    window.acquireVsCodeApi = () => ({ postMessage: (message) => window.sent.push(message) });
  });
  for (const filename of ['selection.js', 'editor.js']) {
    await page.addScriptTag({ path: path.join(__dirname, '..', 'media', filename) });
  }
  await page.evaluate(() => document.querySelector('#selection-overlay')
    .addEventListener('pointerdown', (event) => { window.dragPointerId = event.pointerId; }));
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200" viewBox="100 50 400 200"></svg>';
  const image = Buffer.from(svg).toString('base64');
  const shapes = ['a', 'b', 'c'].map((id, index) => ({ id, kind: 'rectangle',
    geometry: { x: 120 + index * 100, y: 70, width: 40, height: 30 } }));
  const refresh = (version = 1) => page.evaluate(({ image, shapes, version }) => {
    window.dispatchEvent(new MessageEvent('message', { data: {
      type: 'preview', version, image, shape_ids: shapes.map((shape) => shape.id),
      shape_geometry: shapes, view_box: '100 50 400 200',
    } }));
  }, { image, shapes, version });
  const edits = () => page.evaluate(() => window.sent.filter((message) => message.type === 'edit'));
  const target = (id) => page.locator(`#selection-overlay [data-shape-id="${id}"]`);
  const dragA = async (pixels) => {
    const box = await target('a').boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + pixels, y, { steps: 4 });
    return { x, y };
  };
  await refresh();
  await page.evaluate(() => {
    document.querySelector('#viewport').style.width = '200px';
    window.dispatchEvent(new Event('resize'));
  });
  await target('a').click();
  await target('b').click({ modifiers: ['Shift'] });
  assert.match(await page.locator('#selection-status').textContent(), /2 selected · focus: b/);

  await dragA(20);
  assert.equal(await target('a').getAttribute('transform'), 'translate(40 0)');
  assert.equal(await target('b').getAttribute('transform'), 'translate(40 0)');
  assert.equal(await target('c').getAttribute('transform'), null);
  assert.deepEqual(await edits(), []);
  await page.evaluate(() => {
    const other = document.querySelector('#selection-overlay [data-shape-id="b"]');
    for (const key of ['Enter', ' ']) {
      other.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    }
    document.querySelector('#shape-selection button[data-shape-id="b"]').click();
  });
  assert.match(await page.locator('#selection-status').textContent(), /2 selected · focus: b/);
  await page.mouse.up();
  assert.match(await page.locator('#selection-status').textContent(), /2 selected · focus: b/);
  const sent = await edits();
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].edit, { operation: 'move_many', ids: ['a', 'b'], dx: 40, dy: 0 });
  assert.equal(sent[0].version, 1);

  const original = { version: 1,
    shapes: Object.fromEntries(shapes.map(({ id, geometry, kind }) => [id, { kind, geometry }])),
    connections: { route: { source: 'a', target: 'c', waypoints: [[190, 150], [310, 150]] } },
  };
  const response = await runCore(process.env.DIAGLET_TEST_PYTHON || 'python3', {
    document: JSON.stringify(original), edit: sent[0].edit,
  });
  const moved = JSON.parse(response.document);
  assert.equal(moved.shapes.a.geometry.x, 160);
  assert.equal(moved.shapes.b.geometry.x, 260);
  assert.deepEqual(moved.shapes.c, original.shapes.c);
  assert.deepEqual(moved.connections, original.connections);

  await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { type: 'editEnded' } })));
  await refresh(2);
  await page.evaluate(() => {
    document.querySelector('#viewport').style.width = '400px';
    window.dispatchEvent(new Event('resize'));
  });
  await dragA(20);
  await page.mouse.up();
  assert.deepEqual((await edits())[1].edit, { operation: 'move_many', ids: ['a', 'b'], dx: 20, dy: 0 });

  await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { type: 'editEnded' } })));
  await refresh(3);
  const before = (await edits()).length;
  const origin = await dragA(20);
  await refresh(3);
  assert.equal(await target('a').getAttribute('transform'), 'translate(20 0)');
  await page.locator('#canvas').focus();
  await page.keyboard.press('Escape');
  assert.equal(await target('a').getAttribute('transform'), null);
  assert.match(await page.locator('#selection-status').textContent(), /2 selected/);
  await new Promise((resolve) => setTimeout(resolve, 80));
  await page.mouse.move(origin.x, origin.y);
  await page.mouse.up();
  assert.equal((await edits()).length, before);
  assert.match(await page.locator('#selection-status').textContent(), /2 selected · focus: b/);
  await target('c').click();
  assert.match(await page.locator('#selection-status').textContent(), /1 selected · focus: c/);
  await target('a').click();
  await target('b').click({ modifiers: ['Shift'] });

  await dragA(20);
  await page.evaluate(() => {
    const target = document.querySelector('#selection-overlay [data-shape-id="a"]');
    target.dispatchEvent(new PointerEvent('pointercancel', {
      bubbles: true, pointerId: window.dragPointerId,
    }));
  });
  await page.mouse.up();
  assert.equal((await edits()).length, before);
  assert.equal(await target('a').getAttribute('transform'), null);
  await target('c').click();
  assert.match(await page.locator('#selection-status').textContent(), /1 selected · focus: c/);

  await target('a').click();
  await target('b').click({ modifiers: ['Shift'] });
  await dragA(20);
  await refresh(4);
  assert.match(await page.locator('#selection-status').textContent(), /2 selected · focus: b/);
  await page.mouse.up();
  assert.equal((await edits()).length, before);
  assert.equal(await target('a').getAttribute('transform'), null);
  await dragA(2);
  await page.mouse.up();
  assert.equal((await edits()).length, before);
  assert.match(await page.locator('#selection-status').textContent(), /1 selected · focus: a/);
});
