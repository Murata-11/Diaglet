'use strict';

const { randomBytes } = require('node:crypto');
const vscode = require('vscode');
const { DiagramDocument, core } = require('./document');
const { Review } = require('./review');

class DiagramEditor {
  constructor(extensionUri) {
    this.extensionUri = extensionUri;
    this.edits = new vscode.EventEmitter();
    this.onDidChangeCustomDocument = this.edits.event;
  }

  dispose() {
    this.edits.dispose();
  }

  openCustomDocument(uri, context) {
    return DiagramDocument.open(uri, context);
  }

  saveCustomDocument(document, token) {
    return document.save(document.uri, false, token);
  }

  saveCustomDocumentAs(document, destination, token) {
    return document.save(destination, true, token);
  }

  revertCustomDocument(document, token) {
    return document.revert(token);
  }

  backupCustomDocument(document, context) {
    return document.backup(context.destination);
  }

  resolveCustomEditor(document, panel) {
    const webview = panel.webview;
    const media = vscode.Uri.joinPath(this.extensionUri, 'media');
    webview.options = { enableScripts: true, localResourceRoots: [media] };
    const review = new Review(document, webview);
    webview.html = this.html(webview, media);

    let disposed = false;
    let editing = false;
    let refreshing = false;
    let refreshPending = false;

    const status = (text) => {
      if (!disposed) {
        void webview.postMessage({ type: 'status', text });
      }
    };

    const refresh = async () => {
      if (disposed) {
        return;
      }
      refreshPending = true;
      if (refreshing) {
        return;
      }
      refreshing = true;
      try {
        while (refreshPending && !disposed) {
          refreshPending = false;
          const version = document.version;
          try {
            const preview = await core({ document: document.text });
            if (!disposed && version === document.version) {
              await webview.postMessage({ type: 'preview', version, ...preview });
            }
          } catch (error) {
            if (!disposed && version === document.version) {
              await webview.postMessage({ type: 'previewError', text: error.message });
            }
          }
        }
      } finally {
        refreshing = false;
      }
    };

    const messages = webview.onDidReceiveMessage(async (message) => {
      if (message.type === 'ready') {
        void webview.postMessage({ type: 'notice', text: document.notice });
        await refresh();
        return;
      }
      if (disposed || editing || !['edit', 'reviewCompare', 'reviewCompareGit', 'reviewApply', 'reviewFilter'].includes(message.type)) {
        return;
      }
      editing = true;
      try {
        if (message.type === 'reviewCompare' || message.type === 'reviewCompareGit') {
          await review.compare(message.type === 'reviewCompareGit');
          return;
        }
        await document.enqueue(async () => {
          if (message.type === 'reviewFilter') {
            await review.visual(message.id, message.filter);
            return;
          }
          if (message.type === 'edit' && message.version !== document.version) {
            status('The document changed. Review the latest preview before retrying.');
            return;
          }
          const before = document.text;
          const after = message.type === 'reviewApply'
            ? await review.apply(message.id, message.selected, message.filter)
            : (await core({ document: before, edit: message.edit })).document;
          if (message.type === 'reviewApply' && !disposed) {
            void webview.postMessage({ type: 'reviewApplied' });
          }
          if (disposed || after === before) {
            return;
          }
          const epoch = document.historyEpoch;
          const restore = (text) => document.enqueue(() => {
            if (epoch === document.historyEpoch) {
              document.update(text);
              if (document.text === document.savedText) {
                document.scheduleDiskCheck();
              }
            }
          });
          document.update(after);
          this.edits.fire({
            document,
            label: 'Edit diagram',
            undo: () => restore(before),
            redo: () => restore(after),
          });
        });
      } catch (error) {
        if (message.type === 'edit') {
          status(error.message);
        } else if (!disposed) {
          const detail = error.path ? ` (${error.path})` : '';
          void webview.postMessage({ type: 'reviewStatus', text: error.message + detail });
        }
      } finally {
        editing = false;
        if (!disposed) {
          void webview.postMessage({ type: 'editEnded' });
        }
      }
    });
    const changes = document.onChange(() => {
      void webview.postMessage({ type: 'notice', text: document.notice });
      void refresh();
    });
    panel.onDidDispose(() => {
      disposed = true;
      changes.dispose();
      messages.dispose();
    });
  }

  html(webview, media) {
    const nonce = randomBytes(18).toString('base64');
    const script = webview.asWebviewUri(vscode.Uri.joinPath(media, 'editor.js'));
    const selectionScript = webview.asWebviewUri(vscode.Uri.joinPath(media, 'selection.js'));
    const stylesheet = webview.asWebviewUri(vscode.Uri.joinPath(media, 'editor.css'));
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; img-src data:; script-src 'nonce-${nonce}'">
<link rel="stylesheet" href="${stylesheet}">
</head>
<body>
<form id="edit">
  <fieldset id="controls" disabled>
    <label>Operation
      <select id="operation">
        <option value="add">Add</option>
        <option value="move">Move</option>
        <option value="delete">Delete</option>
      </select>
    </label>
    <label>Shape ID <input id="id" list="shape-ids" required maxlength="128"></label>
    <datalist id="shape-ids"></datalist>
    <label id="x-label">X <input id="x" type="number" step="any" value="0"></label>
    <label id="y-label">Y <input id="y" type="number" step="any" value="0"></label>
    <label id="kind-label">Shape
      <select id="kind"><option value="rectangle">Rectangle</option><option value="ellipse">Ellipse</option></select>
    </label>
    <label id="text-label">Label <input id="label"></label>
    <button type="submit">Apply</button>
  </fieldset>
</form>
<p id="notice" role="status" hidden></p>
<p id="status" role="status">Loading diagram…</p>
<section aria-label="Diagram review">
  <button id="review-compare" type="button">Compare Saved Diagram…</button>
  <button id="review-compare-git" type="button">Compare with Git Commit…</button>
  <p id="review-status" role="status" hidden></p>
  <div id="review-results" hidden>
    <label for="review-filter">Change type</label>
    <select id="review-filter">
      <option value="all">All changes</option>
      <option value="add">Added</option>
      <option value="remove">Removed</option>
      <option value="modify">Modified</option>
    </select>
    <p id="review-selection" role="status"></p>
    <figure>
      <figcaption>Visual diff · before and after</figcaption>
      <img id="review-visual" alt="Before and after with changes highlighted" hidden>
    </figure>
    <ul id="review-changes"></ul>
    <button id="review-apply" type="button" disabled>Apply Visible Selection to Preview</button>
  </div>
</section>
<div class="view-controls" role="group" aria-label="Diagram view">
  <button id="zoom-out" type="button" aria-label="Zoom out">−</button>
  <span id="zoom-level" role="status" aria-live="polite">100%</span>
  <button id="zoom-in" type="button" aria-label="Zoom in">+</button>
  <button id="reset-view" type="button">Reset View</button>
</div>
<div id="viewport" tabindex="0" aria-label="Diagram view. Arrow keys move selected shapes or pan when none are selected. Plus and minus zoom. Zero resets view.">
  <div id="canvas" tabindex="-1" hidden>
    <img id="preview" alt="Diagram preview" draggable="false">
    <svg id="selection-overlay" aria-label="Shape selection"></svg>
  </div>
</div>
<section id="selection-controls" aria-label="Diagram selection" hidden>
  <p id="selection-status" role="status">0 selected</p>
  <div id="shape-selection" aria-label="Shapes"></div>
  <p>Click a shape; Shift/Ctrl/Cmd-click adds or removes it. Arrow keys move the selection by one diagram unit. Esc clears selection.</p>
</section>
<script nonce="${nonce}" src="${selectionScript}"></script>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
  }
}

function activate(context) {
  const provider = new DiagramEditor(context.extensionUri);
  context.subscriptions.push(provider, vscode.window.registerCustomEditorProvider('diaglet.diagramEditor', provider, {
    supportsMultipleEditorsPerDocument: false,
  }));
}

module.exports = { activate };
