'use strict';

const path = require('node:path');
const vscode = require('vscode');
const { core } = require('./document');

class Review {
  constructor(document, webview) {
    this.document = document;
    this.webview = webview;
    this.sequence = 0;
  }

  async chooseTarget(fromGit) {
    if (fromGit) {
      const revision = await vscode.window.showInputBox({
        title: 'Compare with Git Commit',
        prompt: 'Enter HEAD or a hexadecimal commit ID from this local repository',
        value: 'HEAD',
        validateInput: (value) => /^(HEAD|[0-9a-fA-F]{7,64})$/.test(value.trim())
          ? undefined : 'Use HEAD or a hexadecimal commit ID',
      });
      return revision === undefined ? undefined : { git_revision: revision.trim() };
    }
    const [target] = await vscode.window.showOpenDialog({
      canSelectMany: false,
      canSelectFolders: false,
      filters: { Diaglet: ['diaglet'] },
      openLabel: 'Compare Diagram',
    }) ?? [];
    if (!target) {
      return undefined;
    }
    if (target.scheme !== 'file') {
      throw new Error('Choose a local comparison file.');
    }
    return { target: target.fsPath };
  }

  async compare(fromGit) {
    const document = this.document;
    this.current = undefined;
    void this.webview.postMessage({ type: 'reviewResult', changes: [] });
    if (document.uri.scheme !== 'file' || document.text !== document.savedText) {
      throw new Error('Save the base diagram before comparing.');
    }
    const target = await this.chooseTarget(fromGit);
    if (!target) {
      return;
    }
    await document.enqueue(async () => {
      if (document.text !== document.savedText) {
        throw new Error('Save the base diagram before comparing.');
      }
      const request = {
        base: document.uri.fsPath,
        ...target,
        base_revision: document.revision,
      };
      const result = await core({ review: 'compare', ...request });
      const id = ++this.sequence;
      if (fromGit) {
        request.git_revision = result.git_commit;
      }
      this.current = {
        id,
        version: document.version,
        request: { ...request, target_revision: result.target_revision },
      };
      await this.webview.postMessage({
        type: 'reviewResult', id, target: fromGit ? `Git ${result.git_commit}` : path.basename(target.target),
        changes: result.changes, visual: result.visual,
      });
    });
  }

  checkedReview(id) {
    const review = this.current;
    if (!review || id !== review.id || review.version !== this.document.version
        || review.request.base_revision !== this.document.revision) {
      throw new Error('The base diagram changed. Compare the files again.');
    }
    return review;
  }

  async visual(id, filter) {
    const review = this.checkedReview(id);
    const { visual } = await core({ review: 'visual', ...review.request, filter });
    await this.webview.postMessage({ type: 'reviewVisual', id, filter, visual });
  }

  async apply(id, selected, filter) {
    const review = this.checkedReview(id);
    const result = await core({ review: 'apply', ...review.request, selected, filter });
    this.current = undefined;
    return result.document;
  }
}

module.exports = { Review };
