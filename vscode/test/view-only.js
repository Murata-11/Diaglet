'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { chromium } = require('playwright-core');
const vscode = require('vscode');

async function waitFor(check) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const result = await check();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Timed out waiting for the diagram view');
}

async function frameFor(browser) {
  return waitFor(async () => {
    for (const context of browser.contexts()) {
      for (const page of context.pages()) {
        for (const frame of page.frames()) {
          try {
            if (await frame.locator('#viewport #preview').count()) return frame;
          } catch (error) {
            if (!/Execution context was destroyed|Frame was detached/i.test(error.message)) throw error;
          }
        }
      }
    }
    return undefined;
  });
}

async function run() {
  const file = process.env.DIAGLET_TEST_FIXTURE;
  const original = {
    version: 1,
    shapes: {
      a: { kind: 'rectangle', geometry: { x: -20.5, y: -10.25, width: 100, height: 52 }, label: 'A' },
      b: { kind: 'ellipse', geometry: { x: 500.25, y: 300.5, width: 120, height: 80 }, label: 'B' },
    },
    connections: {},
  };
  await fs.writeFile(file, JSON.stringify(original));
  const uri = vscode.Uri.file(file);
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${process.env.DIAGLET_TEST_DEBUG_PORT}`);
  try {
    await vscode.commands.executeCommand('vscode.openWith', uri, 'diaglet.diagramEditor');
    const frame = await frameFor(browser);
    const viewport = frame.locator('#viewport');
    const level = frame.locator('#zoom-level');
    const before = await fs.readFile(file, 'utf8');
    for (let index = 0; index < 4; index += 1) {
      await frame.getByRole('button', { name: 'Zoom in' }).click();
    }
    assert.equal(await level.textContent(), '244%');
    await viewport.focus();
    await viewport.press('ArrowRight');
    await viewport.press('ArrowDown');
    const offset = await viewport.evaluate((element) => [element.scrollLeft, element.scrollTop]);
    assert.ok(offset[0] > 0 && offset[1] > 0);
    assert.equal(await fs.readFile(file, 'utf8'), before);
    assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab.isDirty, false);

    await frame.getByRole('button', { name: 'Reset View' }).click();
    assert.equal(await level.textContent(), '100%');
    assert.deepEqual(await viewport.evaluate((element) => [element.scrollLeft, element.scrollTop]), [0, 0]);
    await frame.locator('#x').focus();
    await frame.locator('#x').press('Equal');
    assert.equal(await level.textContent(), '100%', 'input focus must keep its keys');
    await viewport.focus();
    await viewport.press('Equal');
    assert.equal(await level.textContent(), '125%');
    await viewport.press('Minus');
    assert.equal(await level.textContent(), '100%');
    await viewport.press('Digit0');
    assert.equal(await level.textContent(), '100%');

    await frame.locator('#operation').selectOption('move');
    await frame.locator('#id').fill('a');
    await frame.locator('#x').fill('-10.25');
    await frame.locator('#y').fill('-14.5');
    await frame.getByRole('button', { name: 'Apply' }).click();
    await waitFor(async () => vscode.window.tabGroups.activeTabGroup.activeTab.isDirty);
    await vscode.commands.executeCommand('undo');
    await waitFor(async () => !vscode.window.tabGroups.activeTabGroup.activeTab.isDirty);
    assert.equal(await level.textContent(), '100%');
    await vscode.commands.executeCommand('redo');
    await vscode.commands.executeCommand('workbench.action.files.save');
    await waitFor(async () => JSON.parse(await fs.readFile(file, 'utf8')).shapes.a.geometry.x === -10.25);
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    await vscode.commands.executeCommand('vscode.openWith', uri, 'diaglet.diagramEditor');
    const reopened = await frameFor(browser);
    const saved = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.deepEqual(saved.shapes.a.geometry, { x: -10.25, y: -14.5, width: 100, height: 52 });
    assert.deepEqual(saved.shapes.b, original.shapes.b);
    assert.equal(await reopened.locator('#zoom-level').textContent(), '100%');
    console.log('View-only zoom, pan, reset, form edit, Undo, save and reopen succeeded');
  } finally {
    await browser.close();
  }
}

module.exports = { run };
