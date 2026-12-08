'use strict';

const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require('playwright-core');
const vscode = require('vscode');

const exec = promisify(execFile);

async function waitFor(description, check) {
  const deadline = Date.now() + 20000;
  do {
    const value = await check();
    if (value) {
      return value;
    }
    await delay(100);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${description}`);
}

async function editorFrame(browser) {
  return waitFor('Diaglet Webview form', async () => {
    for (const context of browser.contexts()) {
      for (const page of context.pages()) {
        for (const frame of page.frames()) {
          try {
            if (await frame.locator('#edit #controls:not([disabled])').count()) {
              return frame;
            }
          } catch (error) {
            if (!/Execution context was destroyed|Frame was detached/i.test(error.message)) {
              throw error;
            }
            // Reopening a webview can replace its frame while the scan is running.
          }
        }
      }
    }
    return undefined;
  });
}

async function diagramImage(frame) {
  const source = await frame.locator('#preview').getAttribute('src', { timeout: 2000 });
  return Buffer.from(source.split(',')[1], 'base64').toString('utf8');
}

async function run() {
  const uri = vscode.Uri.file(process.env.DIAGLET_TEST_FIXTURE);
  const endpoint = `http://127.0.0.1:${process.env.DIAGLET_TEST_DEBUG_PORT}`;
  const browser = await chromium.connectOverCDP(endpoint, { timeout: 20000 });
  try {
    await vscode.commands.executeCommand('vscode.openWith', uri, 'diaglet.diagramEditor');
    const frame = await editorFrame(browser);
    assert.match(await diagramImage(frame), /<svg /);
    console.log(`Opened the Diaglet custom editor in VS Code Desktop ${vscode.version}`);

    await frame.locator('#id').fill('smoke');
    await frame.locator('#label').fill('Desktop fixture');
    await frame.getByRole('button', { name: 'Apply' }).click();
    await frame.locator('#shape-ids option[value="smoke"]').waitFor({ state: 'attached', timeout: 10000 });
    assert.match(await diagramImage(frame), /Desktop fixture/);

    await frame.locator('#operation').selectOption('move');
    await frame.locator('#x').fill('45');
    await frame.locator('#y').fill('30');
    await frame.getByRole('button', { name: 'Apply' }).click();
    await waitFor('the moved SVG preview', async () => /\bx="45" y="30"/.test(await diagramImage(frame)));
    assert.deepEqual(JSON.parse(await fs.readFile(uri.fsPath, 'utf8')).shapes, {});
    console.log('Added and moved the shape through the Webview form');

    await vscode.commands.executeCommand('workbench.action.files.save');
    await waitFor('the saved file', async () => {
      const data = JSON.parse(await fs.readFile(uri.fsPath, 'utf8'));
      return data.shapes.smoke?.geometry?.x === 45;
    });
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    await waitFor('the custom editor tab to close', () => (
      vscode.window.tabGroups.all.every((group) => group.tabs.every((tab) => (
        tab.input?.uri?.toString() !== uri.toString()
      )))
    ));

    const saved = JSON.parse(await fs.readFile(uri.fsPath, 'utf8'));
    assert.deepEqual(saved.shapes.smoke.geometry, { x: 45, y: 30, width: 100, height: 52 });
    await vscode.commands.executeCommand('vscode.openWith', uri, 'diaglet.diagramEditor');
    const reopened = await editorFrame(browser);
    assert.notEqual(reopened, frame);
    assert.match(await diagramImage(reopened), /\bx="45" y="30"/);
    console.log('Saved through VS Code, closed, and reopened with coordinates (45, 30)');

    await reopened.locator('#operation').selectOption('delete');
    await reopened.locator('#id').fill('smoke');
    await reopened.getByRole('button', { name: 'Apply' }).click();
    await reopened.locator('#shape-ids option[value="smoke"]').waitFor({ state: 'detached', timeout: 10000 });
    assert.doesNotMatch(await diagramImage(reopened), /Desktop fixture/);
    await vscode.commands.executeCommand('workbench.action.files.save');
    await waitFor('the saved deletion', async () => {
      const data = JSON.parse(await fs.readFile(uri.fsPath, 'utf8'));
      return Object.keys(data.shapes).length === 0;
    });
    console.log('Deleted the shape through the Webview and saved the empty diagram');

    await exec(process.env.DIAGLET_TEST_PYTHON, ['-I', '-c', `
from diaglet import load, save
import sys
filename = sys.argv[1]
diagram = load(filename)
diagram.add_shape("external", x=0, y=0, width=100, height=52, label="SDK update")
save(diagram, filename)
`, uri.fsPath]);
    await waitFor('clean SDK reload', async () => /SDK update/.test(await diagramImage(reopened)));
    await reopened.locator('#operation').selectOption('move');
    await reopened.locator('#id').fill('external');
    await reopened.locator('#x').fill('33');
    await reopened.locator('#y').fill('44');
    await reopened.getByRole('button', { name: 'Apply' }).click();
    await waitFor('dirty move', async () => /\bx="33" y="44"/.test(await diagramImage(reopened)));
    await vscode.commands.executeCommand('undo');
    await waitFor('undo preview', async () => /\bx="0" y="0"/.test(await diagramImage(reopened)));
    await vscode.commands.executeCommand('redo');
    await waitFor('redo preview', async () => /\bx="33" y="44"/.test(await diagramImage(reopened)));

    const disk = JSON.parse(await fs.readFile(uri.fsPath, 'utf8'));
    disk.shapes.external.label = 'External editor update';
    const externalBytes = JSON.stringify(disk);
    await fs.writeFile(uri.fsPath, externalBytes);
    await waitFor('the conflict notice', async () => (
      (await reopened.locator('#notice').textContent()).includes('changed on disk')
    ));
    await vscode.commands.executeCommand('workbench.action.files.save').catch(() => {});
    assert.equal(await fs.readFile(uri.fsPath, 'utf8'), externalBytes);
    assert.match(await diagramImage(reopened), /\bx="33" y="44"/);
    assert.match(await diagramImage(reopened), /SDK update/);
    const activeTab = vscode.window.tabGroups.activeTabGroup.activeTab;
    assert.equal(activeTab.isDirty, true, 'a refused save must leave the editor dirty');
    console.log('Rejected normal Save after an external write and kept both the disk and unsaved versions');

    const recovery = path.join(path.dirname(uri.fsPath), 'recovered.diaglet');
    const saveAs = vscode.commands.executeCommand('workbench.action.files.saveAs');
    const input = reopened.page().locator('.quick-input-widget:visible input').first();
    await input.fill(recovery, { timeout: 10000 });
    await input.press('Enter');
    await saveAs;
    const recoveryData = JSON.parse(await fs.readFile(recovery, 'utf8'));
    assert.equal(recoveryData.shapes.external.geometry.x, 33);
    assert.equal(recoveryData.shapes.external.geometry.y, 44);
    assert.equal(recoveryData.shapes.external.label, 'SDK update');
    assert.equal(await fs.readFile(uri.fsPath, 'utf8'), externalBytes);
    console.log('Saved the unsaved version to a new file with Save As and kept the external version');

  } finally {
    await browser.close();
  }
}

module.exports = { run };
