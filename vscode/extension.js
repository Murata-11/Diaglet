'use strict';

const { randomBytes } = require('node:crypto');
const vscode = require('vscode');
const { runCore } = require('./bridge');

class DiagramEditor {
  constructor(extensionUri) {
    this.extensionUri = extensionUri;
  }

  resolveCustomTextEditor(document, panel) {
    const webview = panel.webview;
    const media = vscode.Uri.joinPath(this.extensionUri, 'media');
    webview.options = { enableScripts: true, localResourceRoots: [media] };
    webview.html = this.html(webview, media);

    let disposed = false;
    let editing = false;
    let refreshing = false;
    let refreshPending = false;

    const python = () => vscode.workspace.getConfiguration('diaglet').get('pythonPath')
      || (process.platform === 'win32' ? 'python' : 'python3');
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
            const preview = await runCore(python(), { document: document.getText() });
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
        await refresh();
        return;
      }
      if (disposed || editing || message.type !== 'edit') {
        return;
      }
      editing = true;
      try {
        if (message.version !== document.version) {
          await refresh();
          status('The document changed. Review the latest preview before retrying.');
          return;
        }
        const version = document.version;
        const result = await runCore(python(), { document: document.getText(), edit: message.edit });
        if (disposed) {
          return;
        }
        if (version !== document.version) {
          await refresh();
          status('The document changed during the edit. Review the latest preview before retrying.');
          return;
        }
        const edit = new vscode.WorkspaceEdit();
        edit.replace(document.uri, new vscode.Range(document.positionAt(0),
          document.positionAt(document.getText().length)), result.document);
        if (!await vscode.workspace.applyEdit(edit)) {
          status('VS Code could not apply the edit.');
        }
      } catch (error) {
        status(error.message);
      } finally {
        editing = false;
        if (!disposed) {
          void webview.postMessage({ type: 'editEnded' });
        }
      }
    });
    const changes = vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.document.uri.toString() === document.uri.toString() && event.contentChanges.length) {
        void refresh();
      }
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
<p id="status" role="status">Loading diagram…</p>
<img id="preview" alt="Diagram preview" hidden>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
  }
}

function activate(context) {
  const provider = new DiagramEditor(context.extensionUri);
  context.subscriptions.push(vscode.window.registerCustomEditorProvider('diaglet.diagramEditor', provider, {
    supportsMultipleEditorsPerDocument: false,
  }));
}

module.exports = { activate };
