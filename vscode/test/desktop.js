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
    const shape = (x, label, y = 0) => ({
      kind: 'rectangle', geometry: { x, y, width: 100, height: 52 }, label,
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
        a: shape(-20.5, 'A', -10.25),
        b: shape(140.75, 'B', 25.5),
        c: shape(320.5, 'C', 130.75),
      },
      connections: {
        route: { source: 'a', target: 'c', waypoints: [[-50.5, -40.25], [850.5, 460.75]] },
      },
    };
    const selectionText = JSON.stringify(selectionBase);
    await fs.writeFile(selectionPath, selectionText);
    const selectionUri = vscode.Uri.file(selectionPath);
    await vscode.commands.executeCommand('vscode.openWith', selectionUri, 'diaglet.diagramEditor');
    const selectionFrame = await editorFrame(browser);
    const viewport = selectionFrame.locator('#viewport');
    const zoom = selectionFrame.locator('#zoom-level');
    const selected = selectionFrame.locator('#selection-status');
    const overlay = selectionFrame.locator('#selection-overlay');
    const hotspot = (id) => overlay.locator(`[data-shape-id="${id}"]`);
    const dirty = () => vscode.window.tabGroups.activeTabGroup.activeTab.isDirty;
    const offset = () => viewport.evaluate((element) => [element.scrollLeft, element.scrollTop]);
    const position = (id) => hotspot(id).evaluate((element) => [
      Number(element.getAttribute('x')), Number(element.getAttribute('y')),
    ]);
    const a0 = [-20.5, -10.25];
    const b0 = [140.75, 25.5];
    const c0 = [320.5, 130.75];
    const previewBefore = await diagramImage(selectionFrame);
    const clean = async () => {
      assert.equal(dirty(), false);
      assert.equal(await fs.readFile(selectionPath, 'utf8'), selectionText);
      assert.equal(await diagramImage(selectionFrame), previewBefore);
    };

    await viewport.press('Equal');
    await viewport.press('Equal');
    assert.equal(await zoom.textContent(), '156%');
    for (let step = 0; step < 20 && (await offset())[0] > 0; step += 1) await viewport.press('ArrowLeft');
    for (let step = 0; step < 20 && (await offset())[1] > 0; step += 1) await viewport.press('ArrowUp');
    await viewport.press('ArrowRight');
    await viewport.press('ArrowDown');
    const panned = await offset();
    assert.deepEqual(panned, [40, 40]);
    await clean();

    await hotspot('a').click();
    await hotspot('b').click({ modifiers: ['Shift'] });
    assert.match(await selected.textContent(), /2 selected · focus: b/);
    await hotspot('b').click({ modifiers: ['Shift'] });
    assert.match(await selected.textContent(), /1 selected · focus: a/);
    await hotspot('b').click({ modifiers: ['Shift'] });
    await clean();
    // This tests browser pointer events in Electron. The SVG, overlay, and scroll viewport
    // are real Webview elements and the drag distance uses the rendered axis scales.
    const [scaleX, scaleY] = await overlay.evaluate((element) => {
      const { a, d } = element.getScreenCTM();
      return [a, d];
    });
    const delta = [16, 16];
    const [screenDx, screenDy] = [delta[0] * scaleX, delta[1] * scaleY];
    const pointer = selectionFrame.page().mouse;
    const grabA = async () => {
      const box = await hotspot('a').boundingBox();
      const origin = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      await pointer.move(origin.x, origin.y);
      await pointer.down();
      return origin;
    };
    const dragA = async () => {
      const origin = await grabA();
      await pointer.move(origin.x + screenDx, origin.y + screenDy, { steps: 5 });
      return origin;
    };

    await dragA();
    assert.deepEqual(await offset(), panned);
    assert.equal(await hotspot('a').getAttribute('transform'), 'translate(16 16)');
    assert.equal(await hotspot('b').getAttribute('transform'), 'translate(16 16)');
    assert.equal(await hotspot('c').getAttribute('transform'), null);
    await clean();
    await pointer.up();

    const a1 = a0.map((value, index) => value + delta[index]);
    const b1 = b0.map((value, index) => value + delta[index]);
    const at = (id, pair) => position(id).then((point) => point.every((value, index) => value === pair[index]));
    const moved = async () => await at('a', a1) && await at('b', b1);
    await waitFor('both selected shapes to move by the measured drag delta', moved);
    assert.match(await selected.textContent(), /2 selected/);
    assert.deepEqual(await position('c'), c0);
    const movedPreview = await diagramImage(selectionFrame);
    const route = (svg) => svg.match(/<polyline id="route" points="([^"]+)"/)[1];
    assert.notEqual(route(movedPreview), route(previewBefore), 'the SDK must redraw the route');
    assert.equal(dirty(), true);
    assert.equal(await fs.readFile(selectionPath, 'utf8'), selectionText);

    await vscode.commands.executeCommand('undo');
    await waitFor('one undo to restore both shapes and clean status', async () => (
      await at('a', a0) && await at('b', b0) && !dirty()
    ));
    await clean();

    const canceledOrigin = await dragA();
    assert.equal(await hotspot('a').getAttribute('transform'), 'translate(16 16)');
    await selectionFrame.page().keyboard.press('Escape');
    assert.equal(await hotspot('a').getAttribute('transform'), null);
    await pointer.move(canceledOrigin.x, canceledOrigin.y);
    await pointer.up();
    assert.match(await selected.textContent(), /2 selected/);
    await clean();

    const formX = selectionFrame.locator('#x');
    await formX.press('ArrowUp');
    assert.equal(await formX.inputValue(), '1');
    await clean();
    const keyPan = await offset();
    for (const [key, axis] of [['ArrowRight', 0], ['ArrowDown', 1]]) {
      for (let step = 1; step <= delta[axis]; step += 1) {
        const expected = axis === 0 ? [a0[0] + step, a0[1]] : [a1[0], a0[1] + step];
        await viewport.press(key);
        await waitFor(`the ${key} edit ${step}`, () => at('a', expected));
        await selectionFrame.locator('#controls:not([disabled])').waitFor({ state: 'attached' });
      }
    }
    assert.deepEqual(await offset(), keyPan);
    assert.ok(await moved());
    assert.equal(await diagramImage(selectionFrame), movedPreview);
    await selectionFrame.getByRole('button', { name: 'Reset View' }).click();
    assert.equal(await zoom.textContent(), '100%');
    assert.deepEqual(await offset(), [0, 0]);
    assert.ok(await moved());
    assert.equal(dirty(), true);
    await vscode.commands.executeCommand('undo');
    await waitFor('undo of the final arrow after reset', () => at('a', [a1[0], a1[1] - 1]));
    await vscode.commands.executeCommand('redo');
    await waitFor('redo of the final arrow after reset', moved);

    await vscode.commands.executeCommand('workbench.action.files.save');
    await waitFor('the editor to become clean after save', () => !dirty());
    const savedText = await fs.readFile(selectionPath, 'utf8');
    const savedSelection = JSON.parse(savedText);
    const { stdout: sdkData } = await exec(process.env.DIAGLET_TEST_PYTHON, ['-I', '-c', `
import sys
from diaglet import dumps, loads
diagram = loads(sys.argv[1])
with diagram.transaction() as draft:
    draft.update_geometry("a", x=-4.5, y=5.75)
    draft.update_geometry("b", x=156.75, y=41.5)
print(dumps(diagram))
`, selectionText]);
    assert.deepEqual(savedSelection, JSON.parse(sdkData));
    assert.deepEqual(savedSelection.shapes.c, selectionBase.shapes.c);
    assert.deepEqual(savedSelection.connections, selectionBase.connections);

    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    await vscode.commands.executeCommand('vscode.openWith', selectionUri, 'diaglet.diagramEditor');
    const reopenedSelection = await editorFrame(browser);
    assert.notEqual(reopenedSelection, selectionFrame);
    assert.equal(await diagramImage(reopenedSelection), movedPreview);
    assert.equal(await reopenedSelection.locator('#zoom-level').textContent(), '100%');
    assert.equal(dirty(), false);
    assert.equal(await fs.readFile(selectionPath, 'utf8'), savedText);
    console.log(`Zoom 156%, pan (${panned}), CSS px/unit (${scaleX}, ${scaleY}), pointer CSS px (${screenDx}, ${screenDy})`);
    console.log(`Drag and arrows moved A (${a0}) → (${a1}), B (${b0}) → (${b1}); C (${c0}) and route data preserved`);
    console.log('Click clean, one drag Undo, Esc cancellation, view-only reset, SDK match, explicit Save and reopen passed');

  } finally {
    await browser.close();
  }
}

module.exports = { run };
