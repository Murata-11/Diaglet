'use strict';

// Ephemeral UI state. The diagram document and its undo history never store selection.
class ShapeSelection {
  constructor() {
    this.available = new Set();
    this.selected = new Set();
    this.focus = null;
  }

  setAvailable(ids) {
    this.available = new Set(ids);
    this.selected = new Set([...this.selected].filter((id) => this.available.has(id)));
    if (!this.selected.has(this.focus)) {
      this.focus = [...this.selected].at(-1) ?? null;
    }
  }

  activate(id, additive = false) {
    if (!this.available.has(id)) return false;
    if (!additive) {
      this.selected = new Set([id]);
      this.focus = id;
    } else if (this.selected.has(id)) {
      this.selected.delete(id);
      this.focus = this.selected.has(this.focus) ? this.focus : ([...this.selected].at(-1) ?? null);
    } else {
      this.selected.add(id);
      this.focus = id;
    }
    return true;
  }

  clear() {
    this.selected.clear();
    this.focus = null;
  }

  ids() {
    return [...this.selected];
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { ShapeSelection };
} else {
  globalThis.ShapeSelection = ShapeSelection;
}
