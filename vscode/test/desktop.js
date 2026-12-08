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

    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    const basePath = path.join(path.dirname(uri.fsPath), 'review-base.diaglet');
    const targetPath = path.join(path.dirname(uri.fsPath), 'review-target.diaglet');
    const shape = (x, label) => ({
      kind: 'rectangle', geometry: { x, y: 0, width: 100, height: 52 }, label,
    });
    const reviewBase = {
      version: 1, shapes: { a: shape(0, 'Keep me'), b: shape(150, 'Keep this too') },
      connections: { link: { source: 'a', target: 'b' } },
    };
    const reviewTarget = {
      version: 1, shapes: { a: shape(45, 'Selected update'), c: shape(300, 'Unselected') },
      connections: {},
    };
    const original = JSON.stringify(reviewBase);
    const proposal = JSON.stringify(reviewTarget);
    await fs.writeFile(basePath, original);
    await fs.writeFile(targetPath, proposal);
    await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(basePath), 'diaglet.diagramEditor');
    const reviewFrame = await editorFrame(browser);
    await reviewFrame.getByRole('button', { name: 'Compare Saved Diagram…' }).click();
    const picker = reviewFrame.page().locator('.quick-input-widget:visible input').first();
    await picker.fill(targetPath, { timeout: 10000 });
    await picker.press('Enter');
    await waitFor('four rows from the saved diagrams', async () => (
      await reviewFrame.locator('#review-changes li').count() === 4
    ));
    const apply = reviewFrame.getByRole('button', { name: 'Apply Visible Selection to Preview' });
    assert.equal(await apply.isDisabled(), true);
    const remove = reviewFrame.getByRole('checkbox', { name: 'shapes / b / remove' });
    await remove.check();
    await apply.click();
    await waitFor('the reference refusal', async () => (
      (await reviewFrame.locator('#review-status').textContent()).includes('/connections/link/target')
    ));
    assert.match(await diagramImage(reviewFrame), /Keep this too/);
    assert.equal(await fs.readFile(basePath, 'utf8'), original);
    await remove.uncheck();
    const diffImage = reviewFrame.getByRole('img', { name: 'Before and after with changes highlighted' });
    const visualSource = async () => {
      const src = await diffImage.getAttribute('src');
      return Buffer.from(src.split(',')[1], 'base64').toString('utf8');
    };
    const visual = await visualSource();
    assert.match(visual, /data-operation="add"/);
    assert.match(visual, /data-operation="remove"/);
    assert.match(visual, /data-operation="modify"/);
    const originalPreview = await diagramImage(reviewFrame);
    const add = reviewFrame.getByRole('checkbox', { name: 'shapes / c / add' });
    await add.press('Space');
    const filter = reviewFrame.getByRole('combobox', { name: 'Change type' });
    await filter.press('End'); // Modified is the last option.
    await waitFor('the modified-only SVG', async () => (
      await diffImage.isVisible() && !(await visualSource()).includes('data-operation="add"')
    ));
    assert.equal(await apply.isDisabled(), true);
    assert.match(await reviewFrame.locator('#review-selection').textContent(), /1 hidden and excluded/);
    assert.equal(await diagramImage(reviewFrame), originalPreview);
    await filter.press('Home'); // Show all and confirm the checkbox was retained.
    await waitFor('the full visual diff again', async () => (
      await diffImage.isVisible() && (await visualSource()).includes('data-operation="add"')
    ));
    assert.equal(await add.isChecked(), true);
    await filter.press('End');
    await reviewFrame.getByRole('checkbox', { name: 'shapes / a / modify' }).press('Space');
    await apply.click();
    await waitFor('the selected change in the preview', async () => (
      (await diagramImage(reviewFrame)).includes('Selected update')
    ));
    assert.match(await diagramImage(reviewFrame), /Keep this too/);
    assert.doesNotMatch(await diagramImage(reviewFrame), /Unselected/);
    assert.equal(await fs.readFile(basePath, 'utf8'), original);
    await vscode.commands.executeCommand('workbench.action.files.save');
    const approved = JSON.parse(await fs.readFile(basePath, 'utf8'));
    assert.deepEqual(approved.shapes, { a: reviewTarget.shapes.a, b: reviewBase.shapes.b });
    assert.deepEqual(approved.connections, reviewBase.connections);
    assert.equal(await fs.readFile(targetPath, 'utf8'), proposal);
    await reviewFrame.getByRole('button', { name: 'Compare Saved Diagram…' }).click();
    await picker.fill(targetPath, { timeout: 10000 });
    await picker.press('Enter');
    await waitFor('the three remaining changes after re-comparing', async () => (
      await reviewFrame.locator('#review-changes li').count() === 3
    ));
    assert.equal(await reviewFrame.getByRole('checkbox', { name: 'shapes / a / modify' }).count(), 0);
    assert.equal(await apply.isDisabled(), true);
    console.log('Reviewed visual diff, rejected a dangling connection, excluded a hidden selection, and re-compared');

    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    const gitDir = await fs.mkdtemp(path.join(path.dirname(uri.fsPath), 'synthetic-git-'));
    const gitPath = path.join(gitDir, 'git-review.diaglet');
    const gitEnvironment = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
    const git = (...args) => exec('git', [
      '-c', 'user.email=diaglet@example.invalid', '-c', 'user.name=Diaglet Fixture',
      '-c', 'commit.gpgSign=false', ...args,
    ], {
      cwd: gitDir,
      env: { ...gitEnvironment, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: '' },
    });
    await git('init', '--template=');
    await fs.writeFile(gitPath, proposal);
    await git('add', '--', 'git-review.diaglet');
    await git('commit', '--no-verify', '-m', 'Synthetic diagram');
    const commit = (await git('rev-parse', 'HEAD')).stdout.trim();
    await fs.writeFile(gitPath, original);
    await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(gitPath), 'diaglet.diagramEditor');
    const gitFrame = await editorFrame(browser);
    await gitFrame.getByRole('button', { name: 'Compare with Git Commit…' }).click();
    const revision = gitFrame.page().locator('.quick-input-widget:visible input').first();
    await revision.press('Enter', { timeout: 10000 }); // HEAD resolves to the synthetic commit.
    await waitFor('the resolved Git commit and its differences', async () => (
      (await gitFrame.locator('#review-status').textContent()).includes(commit)
      && await gitFrame.locator('#review-changes li').count() === 4
    ));
    const gitImage = gitFrame.getByRole('img', { name: 'Before and after with changes highlighted' });
    await gitImage.waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(await fs.readFile(gitPath, 'utf8'), original);

    if (process.env.DIAGLET_TEST_SCREENSHOT) {
      await vscode.commands.executeCommand('notifications.clearAll');
      await gitFrame.page().locator('.notifications-toasts').waitFor({ state: 'hidden', timeout: 5000 });
      await gitFrame.page().screenshot({ path: process.env.DIAGLET_TEST_SCREENSHOT });
    }
    await gitFrame.getByRole('checkbox', { name: 'shapes / a / modify' }).check();
    await gitFrame.getByRole('button', { name: 'Apply Visible Selection to Preview' }).click();
    await waitFor('the chosen Git change in the preview', async () => (
      (await diagramImage(gitFrame)).includes('Selected update')
    ));
    assert.equal(await fs.readFile(gitPath, 'utf8'), original);
    assert.doesNotMatch(await diagramImage(gitFrame), /Unselected/);
    await vscode.commands.executeCommand('workbench.action.files.save');
    const gitApproved = JSON.parse(await fs.readFile(gitPath, 'utf8'));
    assert.deepEqual(gitApproved, { ...reviewBase, shapes: { a: reviewTarget.shapes.a, b: reviewBase.shapes.b } });
    assert.equal((await git('rev-parse', 'HEAD')).stdout.trim(), commit);
    assert.equal((await git('show', 'HEAD:git-review.diaglet')).stdout, proposal);
    console.log('Compared the saved working diagram with a pinned Git commit and saved only the selected change');

    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    const selectionPath = path.join(path.dirname(uri.fsPath), 'selection.diaglet');
    const selectionBase = {
      version: 1,
      shapes: {
        a: shape(0, 'A'), b: shape(150, 'B'), c: shape(300, 'C'),
      },
      connections: {
        route: { source: 'a', target: 'c', waypoints: [[120, 80], [280, 80]] },
      },
    };
    const selectionText = JSON.stringify(selectionBase);
    await fs.writeFile(selectionPath, selectionText);
    await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(selectionPath), 'diaglet.diagramEditor');
    const selectionFrame = await editorFrame(browser);
    const canvas = selectionFrame.locator('#canvas');
    const hotspot = (id) => selectionFrame.locator(`#selection-overlay [data-shape-id="${id}"]`);
    await hotspot('a').click();
    await hotspot('b').click({ modifiers: ['Shift'] });
    assert.match(await selectionFrame.locator('#selection-status').textContent(), /2 selected · focus: b/);
    assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab.isDirty, false);
    assert.equal(await fs.readFile(selectionPath, 'utf8'), selectionText);
    await hotspot('b').click({ modifiers: ['Shift'] });
    assert.match(await selectionFrame.locator('#selection-status').textContent(), /1 selected · focus: a/);
    await hotspot('b').click({ modifiers: ['Shift'] });
    await canvas.focus();
    await canvas.press('Escape');
    assert.match(await selectionFrame.locator('#selection-status').textContent(), /0 selected/);
    assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab.isDirty, false);
    await hotspot('a').click();
    await hotspot('b').click({ modifiers: ['Shift'] });
    await canvas.focus();
    await canvas.press('ArrowRight');
    await waitFor('two selected shapes to move in one edit', async () => (
      await hotspot('a').getAttribute('x') === '1'
      && await hotspot('b').getAttribute('x') === '151'
    ));
    assert.equal(await hotspot('c').getAttribute('x'), '300');
    assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab.isDirty, true);
    await vscode.commands.executeCommand('undo');
    await waitFor('one undo to restore both selected shapes', async () => (
      await hotspot('a').getAttribute('x') === '0'
      && await hotspot('b').getAttribute('x') === '150'
    ));
    await vscode.commands.executeCommand('redo');
    await waitFor('one redo to move both selected shapes', async () => (
      await hotspot('a').getAttribute('x') === '1'
      && await hotspot('b').getAttribute('x') === '151'
    ));
    await vscode.commands.executeCommand('workbench.action.files.save');
    const selectionSaved = JSON.parse(await fs.readFile(selectionPath, 'utf8'));
    assert.equal(selectionSaved.shapes.a.geometry.x, 1);
    assert.equal(selectionSaved.shapes.b.geometry.x, 151);
    assert.deepEqual(selectionSaved.shapes.c, selectionBase.shapes.c);
    assert.deepEqual(selectionSaved.connections, selectionBase.connections);
    console.log('Selected and toggled two canvas shapes without dirtying; moved both with one undo and preserved the third shape and route');

    const overlay = selectionFrame.locator('#selection-overlay');
    const overlayBox = await overlay.boundingBox();
    const viewWidth = Number((await overlay.getAttribute('viewBox')).split(/\s+/)[2]);
    const pixelsPerUnit = overlayBox.width / viewWidth;
    const diagramDx = Math.max(24, Math.ceil(12 / pixelsPerUnit));
    const screenDx = diagramDx * pixelsPerUnit;
    const pointer = selectionFrame.page().mouse;
    const shapeX = async (id) => Number(await hotspot(id).getAttribute('x'));
    const grabA = async () => {
      const box = await hotspot('a').boundingBox();
      const origin = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      await pointer.move(origin.x, origin.y);
      await pointer.down();
      return origin;
    };
    const origin = await grabA();
    await pointer.move(origin.x + screenDx, origin.y, { steps: 5 });
    const previewDelta = Number((await hotspot('a').getAttribute('transform')).match(/translate\(([-\d.]+)/)[1]);
    assert.ok(Math.abs(previewDelta - diagramDx) < 0.01);
    assert.equal(await hotspot('b').getAttribute('transform'), await hotspot('a').getAttribute('transform'));
    assert.equal(await hotspot('c').getAttribute('transform'), null);
    await pointer.up();
    await waitFor('the direct drag to move both selected shapes', async () => (
      Math.abs(await shapeX('a') - (1 + previewDelta)) < 0.01
      && Math.abs(await shapeX('b') - (151 + previewDelta)) < 0.01
    ));
    assert.match(await selectionFrame.locator('#selection-status').textContent(), /2 selected/);
    assert.equal(await shapeX('c'), 300);
    await vscode.commands.executeCommand('undo');
    await waitFor('one undo to restore the direct drag', async () => (
      await shapeX('a') === 1 && await shapeX('b') === 151
    ));
    await vscode.commands.executeCommand('redo');
    await waitFor('one redo to restore the direct drag', async () => (
      Math.abs(await shapeX('a') - (1 + previewDelta)) < 0.01
      && Math.abs(await shapeX('b') - (151 + previewDelta)) < 0.01
    ));
    await vscode.commands.executeCommand('workbench.action.files.save');
    const draggedText = await fs.readFile(selectionPath, 'utf8');
    const dragged = JSON.parse(draggedText);
    assert.ok(Math.abs(dragged.shapes.a.geometry.x - (1 + previewDelta)) < 0.01);
    assert.ok(Math.abs(dragged.shapes.b.geometry.x - (151 + previewDelta)) < 0.01);
    assert.deepEqual(dragged.shapes.c, selectionBase.shapes.c);
    assert.deepEqual(dragged.connections, selectionBase.connections);

    await selectionFrame.locator('#controls:not([disabled])').waitFor({ state: 'attached' });
    assert.match(await selectionFrame.locator('#selection-status').textContent(), /2 selected/);
    const canceledOrigin = await grabA();
    await pointer.move(canceledOrigin.x + screenDx, canceledOrigin.y, { steps: 5 });
    assert.notEqual(await hotspot('a').getAttribute('transform'), null);
    await canvas.focus();
    await canvas.press('Escape');
    await pointer.move(canceledOrigin.x, canceledOrigin.y);
    await pointer.up();
    assert.match(await selectionFrame.locator('#selection-status').textContent(), /2 selected/);
    assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab.isDirty, false);
    assert.equal(await fs.readFile(selectionPath, 'utf8'), draggedText);
    console.log('Dragged two selected shapes at the measured canvas scale, restored them with one undo, and canceled a later drag without changing the saved diagram');

  } finally {
    await browser.close();
  }
}

module.exports = { run };
