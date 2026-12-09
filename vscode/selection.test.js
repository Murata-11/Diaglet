'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ShapeSelection } = require('./media/selection');

test('selection toggles IDs, focus, and availability without document state', () => {
  const selection = new ShapeSelection();
  selection.setAvailable(['a', 'b', 'c']);
  assert.equal(selection.activate('a'), true);
  assert.equal(selection.activate('b', true), true);
  assert.deepEqual(selection.ids(), ['a', 'b']);
  assert.equal(selection.focus, 'b');
  selection.activate('b', true);
  assert.deepEqual(selection.ids(), ['a']);
  assert.equal(selection.focus, 'a');
  selection.activate('c');
  assert.deepEqual(selection.ids(), ['c']);
  assert.equal(selection.activate('missing', true), false);
  selection.setAvailable(['a', 'b']);
  assert.deepEqual(selection.ids(), []);
  assert.equal(selection.focus, null);
  selection.activate('a');
  selection.clear();
  assert.deepEqual(selection.ids(), []);
});
