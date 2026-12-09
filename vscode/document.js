'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const vscode = require('vscode');
const { runCore } = require('./bridge');

function core(request) {
  const python = vscode.workspace.getConfiguration('diaglet').get('pythonPath')
    || (process.platform === 'win32' ? 'python' : 'python3');
  return runCore(python, request);
}

function localPath(uri) {
  if (uri.scheme !== 'file') {
    throw new Error('Choose a local file with Save As.');
  }
  return uri.fsPath;
}

const conflictMessage = 'The file changed on disk. Use Save As with a new filename to keep your edits, or revert the file to load the disk version.';

class DiagramDocument {
  constructor(uri, opened, backup) {
    this.uri = uri;
    this.text = backup?.text ?? opened.document;
    this.savedText = backup?.savedText ?? opened.document;
    this.revision = backup ? backup.revision : opened.revision;
    this.version = 0;
    this.historyEpoch = 0;
    this.notice = '';
    this.pending = Promise.resolve();
    this.disposables = [];
    this.changes = new vscode.EventEmitter();
    this.onChange = this.changes.event;

    if (uri.scheme === 'file') {
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(path.dirname(uri.fsPath), '*'));
      const changed = (eventUri) => {
        if (uri.toString() === eventUri.toString()) {
          this.scheduleDiskCheck();
        }
      };
      this.disposables.push(watcher, watcher.onDidChange(changed),
        watcher.onDidCreate(changed), watcher.onDidDelete(changed));
      this.scheduleDiskCheck();
    }
  }

  static async open(uri, context) {
    if (context.backupId) {
      const backupUri = vscode.Uri.parse(context.backupId);
      const raw = await vscode.workspace.fs.readFile(backupUri);
      return new DiagramDocument(uri, undefined, JSON.parse(Buffer.from(raw).toString('utf8')));
    }
    const opened = await (uri.scheme === 'untitled'
      ? core({ file: 'new' })
      : core({ file: 'open', path: localPath(uri) }));
    if (context.untitledDocumentData?.length) {
      return new DiagramDocument(uri, opened, {
        text: Buffer.from(context.untitledDocumentData).toString('utf8'),
        savedText: opened.document,
        revision: opened.revision,
      });
    }
    return new DiagramDocument(uri, opened);
  }

  enqueue(operation) {
    const result = this.pending.then(operation);
    this.pending = result.catch(() => {});
    return result;
  }

  update(text) {
    if (text !== this.text) {
      this.text = text;
      this.version++;
    }
    this.changes.fire();
  }

  replaceFromDisk(opened, notice = '') {
    this.savedText = opened.document;
    this.revision = opened.revision;
    this.notice = notice;
    this.historyEpoch++;
    this.update(opened.document);
  }

  scheduleDiskCheck() {
    if (this.disposed) {
      return;
    }
    clearTimeout(this.diskCheck);
    this.diskCheck = setTimeout(() => {
      void this.enqueue(async () => {
        if (this.disposed) {
          return;
        }
        try {
          const opened = await core({ file: 'open', path: this.uri.fsPath });
          if (this.disposed || opened.revision === this.revision) {
            return;
          }
          if (this.text === this.savedText) {
            this.replaceFromDisk(opened, 'Reloaded the changed file from disk.');
            return;
          }
          this.notice = conflictMessage;
        } catch {
          if (this.disposed) {
            return;
          }
          this.notice = 'Could not read the file from disk. Your current diagram is still open.';
        }
        this.changes.fire();
      });
    }, 100);
  }

  save(destination, saveAs, token) {
    return this.enqueue(async () => {
      if (token.isCancellationRequested) {
        throw new Error('Save cancelled.');
      }
      const filename = localPath(destination);
      if (saveAs && this.uri.scheme === 'untitled' && !filename.endsWith('.diaglet')) {
        throw new Error('Add the .diaglet extension to the filename and save again.');
      }
      const text = this.text;
      try {
        const result = await core({
          file: 'save', path: filename, document: text,
          revision: saveAs ? null : this.revision,
        });
        if (!saveAs) {
          this.revision = result.revision;
          this.savedText = text;
          this.notice = '';
          this.changes.fire();
        }
      } catch (error) {
        if (error.code === 'save_conflict') {
          this.notice = saveAs
            ? 'Save As needs a new filename. The destination already exists.'
            : conflictMessage;
          this.changes.fire();
          throw new Error(this.notice, { cause: error });
        }
        throw error;
      }
    });
  }

  revert(token) {
    return this.enqueue(async () => {
      if (token.isCancellationRequested) {
        throw new Error('Revert cancelled.');
      }
      const opened = await core({ file: 'open', path: localPath(this.uri) });
      this.replaceFromDisk(opened);
    });
  }

  backup(destination) {
    return this.enqueue(async () => {
      await fs.mkdir(path.dirname(localPath(destination)), { recursive: true });
      const content = JSON.stringify({
        text: this.text, savedText: this.savedText, revision: this.revision,
      });
      await fs.writeFile(destination.fsPath, content, { mode: 0o600 });
      return {
        id: destination.toString(),
        delete: () => { void fs.rm(destination.fsPath, { force: true }).catch(() => {}); },
      };
    });
  }

  dispose() {
    this.disposed = true;
    clearTimeout(this.diskCheck);
    this.disposables.forEach((disposable) => disposable.dispose());
    this.changes.dispose();
  }
}

module.exports = { DiagramDocument, core };
