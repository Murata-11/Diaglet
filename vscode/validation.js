'use strict';

function parserPosition(text, line, column, vscode) {
  if (!Number.isInteger(line) || !Number.isInteger(column) || line < 1 || column < 1) return null;
  const lines = text.split('\n');
  if (line > lines.length) return null;
  const prefix = Array.from(lines[line - 1]).slice(0, column - 1);
  if (prefix.length !== column - 1) return null;
  // Python counts Unicode code points; VS Code Position counts UTF-16 code units.
  return new vscode.Position(line - 1, prefix.join('').length);
}

function registerValidation(vscode, core) {
  const diagnostics = vscode.languages.createDiagnosticCollection('diaglet');
  const states = new Map();
  const key = (document) => document.uri.toString();
  const active = (document, state, ticket, version) =>
    states.get(key(document)) === state && state.ticket === ticket && document.version === version;
  const change = vscode.workspace.onDidChangeTextDocument(({ document }) => {
    const state = states.get(key(document));
    if (state?.document === document) {
      state.ticket++;
      diagnostics.delete(document.uri);
    }
  });
  const close = vscode.workspace.onDidCloseTextDocument((document) => {
    const state = states.get(key(document));
    if (state?.document === document) {
      states.delete(key(document));
      diagnostics.delete(document.uri);
    }
  });
  const tabs = vscode.window.tabGroups.onDidChangeTabs(({ closed }) => {
    for (const tab of closed) {
      if (!(tab.input instanceof vscode.TabInputText)) continue;
      const uri = tab.input.uri;
      const uriKey = uri.toString();
      const stillOpen = vscode.window.tabGroups.all.some((group) => group.tabs.some((other) =>
        other.input instanceof vscode.TabInputText && other.input.uri.toString() === uriKey));
      if (!stillOpen) {
        states.delete(uriKey);
        diagnostics.delete(uri);
      }
    }
  });
  const command = vscode.commands.registerCommand('diaglet.validateDocument', async () => {
    const document = vscode.window.activeTextEditor?.document;
    if (!document?.uri.path.toLowerCase().endsWith('.diaglet')) {
      void vscode.window.showInformationMessage('Open a .diaglet file in the text editor to validate it.');
      return;
    }
    const uriKey = key(document);
    let state = states.get(uriKey);
    if (!state || state.document !== document) {
      state = { document, ticket: 0 };
      states.set(uriKey, state);
    }
    const ticket = ++state.ticket;
    const version = document.version;
    const text = document.getText();
    diagnostics.delete(document.uri);
    try {
      await core({ document: text, validate: true });
      if (active(document, state, ticket, version)) {
        void vscode.window.showInformationMessage('Diaglet: diagram is valid.');
      }
    } catch (error) {
      if (!active(document, state, ticket, version)) return;
      const message = [error.code, error.path, error.message].filter(Boolean).join(' · ');
      const position = parserPosition(text, error.line, error.column, vscode);
      if (!position) {
        void vscode.window.showErrorMessage(`Diaglet: ${message}`);
        return;
      }
      const diagnostic = new vscode.Diagnostic(
        new vscode.Range(position, position), message, vscode.DiagnosticSeverity.Error);
      diagnostic.code = error.code;
      diagnostic.source = 'Diaglet';
      diagnostics.set(document.uri, [diagnostic]);
    }
  });
  return [diagnostics, change, close, tabs, command];
}

module.exports = { parserPosition, registerValidation };
