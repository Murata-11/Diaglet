'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { registerValidation } = require('./validation');

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((accept, decline) => { resolve = accept; reject = decline; });
  return { promise, resolve, reject };
}

function harness(text) {
  const uri = { path: '/drawing.diaglet', toString: () => 'file:///drawing.diaglet' };
  const document = { uri, version: 1, isDirty: true, text, getText() { return this.text; } };
  const requests = [];
  const messages = [];
  const entries = new Map();
  const diagnostics = {
    set(uri, items) { entries.set(uri.toString(), items); },
    delete(uri) { entries.delete(uri.toString()); },
    dispose() {},
  };
  const listeners = {};
  let command;
  class TabInputText { constructor(uri) { this.uri = uri; } }
  const tab = { input: new TabInputText(uri) };
  const tabGroups = { all: [{ tabs: [tab] }],
    onDidChangeTabs(listener) { listeners.tabs = listener; return { dispose() {} }; } };
  const vscode = {
    TabInputText,
    Position: class { constructor(line, character) { this.line = line; this.character = character; } },
    Range: class { constructor(start, end) { this.start = start; this.end = end; } },
    Diagnostic: class {
      constructor(range, message, severity) {
        this.range = range; this.message = message; this.severity = severity;
      }
    },
    DiagnosticSeverity: { Error: 0 },
    languages: { createDiagnosticCollection: () => diagnostics },
    commands: { registerCommand(name, listener) {
      assert.equal(name, 'diaglet.validateDocument');
      command = listener;
      return { dispose() {} };
    } },
    workspace: {
      onDidChangeTextDocument(listener) { listeners.change = listener; return { dispose() {} }; },
      onDidCloseTextDocument(listener) { listeners.close = listener; return { dispose() {} }; },
    },
    window: {
      tabGroups,
      activeTextEditor: { document },
      showErrorMessage(message) { messages.push(['error', message]); },
      showInformationMessage(message) { messages.push(['info', message]); },
    },
  };
  const core = (request) => {
    const pending = deferred();
    requests.push({ request, ...pending });
    return pending.promise;
  };
  registerValidation(vscode, core);
  return { vscode, document, requests, messages, entries, command: () => command(), listeners, tab, tabGroups };
}

test('explicit validation maps Python code points to the unsaved UTF-16 document', async () => {
  const text = '{\r\n  "日本語😀": ,\r\n}';
  const testCase = harness(text);
  const request = testCase.command();
  assert.deepEqual(testCase.requests[0].request, { document: text, validate: true });
  testCase.requests[0].reject(Object.assign(new Error('Expecting value'), {
    code: 'invalid_json', path: '', line: 2, column: 11,
  }));
  await request;
  const [diagnostic] = testCase.entries.get(testCase.document.uri.toString());
  assert.deepEqual([diagnostic.range.start.line, diagnostic.range.start.character], [1, 11]);
  assert.equal(diagnostic.code, 'invalid_json');
  assert.equal(diagnostic.source, 'Diaglet');
  assert.equal(testCase.document.text, text);
  assert.equal(testCase.document.isDirty, true);

  const noPosition = testCase.command();
  testCase.requests[1].reject(Object.assign(new Error('Unknown shape'), {
    code: 'missing_reference', path: '/connections/route/source',
  }));
  await noPosition;
  assert.equal(testCase.entries.size, 0);
  assert.match(testCase.messages.at(-1)[1], /missing_reference · \/connections\/route\/source · Unknown shape/);
  assert.equal(testCase.document.text, text);

  const valid = testCase.command();
  testCase.requests[2].resolve({ valid: true });
  await valid;
  assert.equal(testCase.entries.size, 0);
  assert.deepEqual(testCase.messages.at(-1), ['info', 'Diaglet: diagram is valid.']);
});

test('editing, closing, and same-version retries discard obsolete diagnostics', async () => {
  const testCase = harness('{broken');
  const old = testCase.command();
  testCase.document.version++;
  testCase.document.text = '{new broken';
  testCase.listeners.change({ document: testCase.document });
  testCase.requests[0].reject(Object.assign(new Error('Old'), {
    code: 'invalid_json', line: 1, column: 2,
  }));
  await old;
  assert.equal(testCase.entries.size, 0);
  assert.equal(testCase.messages.length, 0);

  const first = testCase.command();
  const second = testCase.command();
  testCase.requests[2].reject(Object.assign(new Error('Current'), {
    code: 'invalid_json', path: '', line: 1, column: 5,
  }));
  await second;
  const uri = testCase.document.uri.toString();
  assert.equal(testCase.entries.get(uri)[0].range.start.character, 4);
  testCase.requests[1].reject(Object.assign(new Error('Late'), {
    code: 'invalid_json', path: '', line: 1, column: 2,
  }));
  await first;
  assert.equal(testCase.entries.get(uri)[0].range.start.character, 4);

  const closing = testCase.command();
  testCase.listeners.close(testCase.document);
  assert.equal(testCase.entries.size, 0);
  testCase.requests[3].reject(Object.assign(new Error('Closed'), {
    code: 'invalid_json', path: '', line: 1, column: 2,
  }));
  await closing;
  assert.equal(testCase.entries.size, 0);
  assert.equal(testCase.document.isDirty, true);
});

test('tab switch and partial split close retain diagnostics; final tab close invalidates pending results', async () => {
  const testCase = harness('{broken');
  const uri = testCase.document.uri.toString();
  const first = testCase.command();
  testCase.requests[0].reject(Object.assign(new Error('Broken'), {
    code: 'invalid_json', line: 1, column: 2,
  }));
  await first;
  assert.equal(testCase.entries.get(uri).length, 1);

  testCase.listeners.tabs({ closed: [] }); // Switching active tabs is not a close.
  assert.equal(testCase.entries.get(uri).length, 1);
  const split = { input: new testCase.vscode.TabInputText(testCase.document.uri) };
  testCase.tabGroups.all.push({ tabs: [split] });
  testCase.tabGroups.all[0].tabs = [];
  testCase.listeners.tabs({ closed: [testCase.tab] });
  assert.equal(testCase.entries.get(uri).length, 1);

  const pending = testCase.command();
  testCase.tabGroups.all[1].tabs = [];
  testCase.listeners.tabs({ closed: [split] }); // Model remains alive.
  assert.equal(testCase.entries.size, 0);
  const reopened = { input: new testCase.vscode.TabInputText(testCase.document.uri) };
  testCase.tabGroups.all[0].tabs = [reopened];
  const current = testCase.command();
  testCase.requests[2].reject(Object.assign(new Error('Current'), {
    code: 'invalid_json', line: 1, column: 5,
  }));
  await current;
  assert.equal(testCase.entries.get(uri)[0].range.start.character, 4);
  testCase.requests[1].reject(Object.assign(new Error('Closed tab'), {
    code: 'invalid_json', line: 1, column: 2,
  }));
  await pending;
  assert.equal(testCase.entries.get(uri)[0].range.start.character, 4);
  assert.equal(testCase.document.isDirty, true);
});
