'use strict';

const vscode = acquireVsCodeApi();
const form = document.querySelector('#edit');
const controls = document.querySelector('#controls');
const operation = document.querySelector('#operation');
const status = document.querySelector('#status');
const notice = document.querySelector('#notice');
const preview = document.querySelector('#preview');
const input = (id) => document.getElementById(id);
const canvas = input('canvas');
const overlay = input('selection-overlay');
const shapeSelection = input('shape-selection');
const selectionStatus = input('selection-status');
const selection = new ShapeSelection();
const ids = document.querySelector('#shape-ids');
const viewport = input('viewport');
const selectionControls = input('selection-controls');
let zoom = 1;
let imageSize = null;

function updateView() {
  if (!imageSize) return;
  // 100% means the initial view: natural SVG size, fitted down if necessary.
  const fit = Math.min(1, Math.max(1, viewport.clientWidth) / imageSize.width);
  canvas.style.width = `${imageSize.width * fit * zoom}px`;
  canvas.style.height = `${imageSize.height * fit * zoom}px`;
  input('zoom-level').textContent = `${Math.round(zoom * 100)}%`;
}

function setZoom(next) {
  const bounded = Math.max(0.25, Math.min(8, next));
  if (bounded === zoom) return;
  const ratio = bounded / zoom;
  const centerX = (viewport.scrollLeft + viewport.clientWidth / 2) * ratio;
  const centerY = (viewport.scrollTop + viewport.clientHeight / 2) * ratio;
  zoom = bounded;
  updateView();
  viewport.scrollLeft = centerX - viewport.clientWidth / 2;
  viewport.scrollTop = centerY - viewport.clientHeight / 2;
}

function resetView() {
  zoom = 1;
  updateView();
  viewport.scrollTo(0, 0);
}

input('zoom-in').addEventListener('click', () => setZoom(zoom * 1.25));
input('zoom-out').addEventListener('click', () => setZoom(zoom / 1.25));
input('reset-view').addEventListener('click', resetView);
window.addEventListener('resize', updateView);
let version = null;
let editing = false;
let drag = null;
let suppressClickFor = null;
let reviewId = null;
const reviewChanges = input('review-changes');
const reviewApply = input('review-apply');
const reviewCompare = input('review-compare');
const reviewCompareGit = input('review-compare-git');
const reviewStatus = input('review-status');
const reviewFilter = input('review-filter');
const reviewVisual = input('review-visual');
const selected = () => [...reviewChanges.querySelectorAll('li:not([hidden]) input:checked')];

function showSelection() {
  const chosen = selection.ids();
  selectionStatus.textContent = chosen.length
    ? `${chosen.length} selected · focus: ${selection.focus}`
    : '0 selected';
  for (const target of overlay.querySelectorAll('[data-shape-id]')) {
    const id = target.dataset.shapeId;
    target.dataset.selected = String(selection.selected.has(id));
    target.dataset.focus = String(selection.focus === id);
    target.setAttribute('aria-pressed', String(selection.selected.has(id)));
  }
  for (const button of shapeSelection.querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(selection.selected.has(button.dataset.shapeId)));
  }
}

function showShapeTargets(shapes, viewBox) {
  const active = document.activeElement;
  const surface = overlay.contains(active) ? overlay
    : shapeSelection.contains(active) ? shapeSelection : null;
  const activeId = surface ? active.dataset.shapeId : null;
  overlay.setAttribute('viewBox', viewBox);
  overlay.setAttribute('preserveAspectRatio', 'none');
  overlay.replaceChildren();
  shapeSelection.replaceChildren();
  for (const { id, kind, geometry } of shapes) {
    const target = document.createElementNS('http://www.w3.org/2000/svg',
      kind === 'ellipse' ? 'ellipse' : 'rect');
    target.dataset.shapeId = id;
    target.setAttribute('tabindex', '0');
    target.setAttribute('role', 'button');
    target.setAttribute('aria-label', `Select shape ${id}`);
    if (kind === 'ellipse') {
      target.setAttribute('cx', geometry.x + geometry.width / 2);
      target.setAttribute('cy', geometry.y + geometry.height / 2);
      target.setAttribute('rx', geometry.width / 2);
      target.setAttribute('ry', geometry.height / 2);
    } else {
      for (const field of ['x', 'y', 'width', 'height']) {
        target.setAttribute(field, geometry[field]);
      }
    }
    overlay.append(target);
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.shapeId = id;
    button.textContent = id;
    button.setAttribute('aria-label', `Select shape ${id}`);
    shapeSelection.append(button);
  }
  showSelection();
  if (surface && !active.isConnected && document.activeElement === document.body) {
    const replacement = [...surface.querySelectorAll('[data-shape-id]')]
      .find((target) => target.dataset.shapeId === activeId);
    (replacement || canvas).focus({ preventScroll: true });
  }
}

function activateShape(id, event) {
  if (drag) return;
  if (selection.activate(id, event.shiftKey || event.ctrlKey || event.metaKey)) {
    showSelection();
  }
}

function canvasKeyTarget(event) {
  const target = event.target;
  return !event.defaultPrevented && !event.isComposing && event.keyCode !== 229
    && target instanceof Element
    && (target === viewport || target === canvas || overlay.contains(target))
    && !target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])');
}

function diagramPoint(event) {
  const matrix = overlay.getScreenCTM();
  return matrix && new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
}

function clearDragPreview() {
  for (const target of overlay.querySelectorAll('[data-shape-id]')) {
    target.removeAttribute('transform');
  }
  showSelection();
}

function suppressDragClick(pointerId, awaitingUp = false) {
  suppressClickFor = { pointerId, awaitingUp };
}

function cancelDrag() {
  if (!drag) return;
  const { target, pointerId, started } = drag;
  drag = null;
  if (started) suppressDragClick(pointerId, true);
  if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
  clearDragPreview();
}

overlay.addEventListener('pointerdown', (event) => {
  if (!drag) suppressClickFor = null;
  const target = event.target.closest('[data-shape-id]');
  if (!target || drag || editing || version === null || event.button !== 0 || !event.isPrimary
      || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
  const start = diagramPoint(event);
  if (!start) return;
  drag = { target, id: target.dataset.shapeId, pointerId: event.pointerId,
    clientX: event.clientX, clientY: event.clientY, start, dx: 0, dy: 0,
    started: false, version };
  target.setPointerCapture(event.pointerId);
});

function updateDragPosition(event) {
  if (!drag || event.pointerId !== drag.pointerId) return;
  if (!drag.started && Math.hypot(event.clientX - drag.clientX, event.clientY - drag.clientY) < 4) return;
  const point = diagramPoint(event);
  if (!point) return;
  if (!drag.started) {
    drag.started = true;
    if (!selection.selected.has(drag.id)) {
      selection.activate(drag.id);
      showSelection();
    }
    drag.ids = selection.ids();
  }
  drag.dx = Math.round((point.x - drag.start.x) * 1000) / 1000;
  drag.dy = Math.round((point.y - drag.start.y) * 1000) / 1000;
  for (const target of overlay.querySelectorAll('[data-shape-id]')) {
    if (drag.ids.includes(target.dataset.shapeId)) {
      target.setAttribute('transform', `translate(${drag.dx} ${drag.dy})`);
    }
  }
}

overlay.addEventListener('pointermove', updateDragPosition);

overlay.addEventListener('pointerup', (event) => {
  if (!drag || event.pointerId !== drag.pointerId) return;
  updateDragPosition(event);
  const completed = drag;
  drag = null;
  if (completed.target.hasPointerCapture(completed.pointerId)) {
    completed.target.releasePointerCapture(completed.pointerId);
  }
  if (!completed.started) return;
  suppressDragClick(completed.pointerId);
  if (editing || version !== completed.version || (!completed.dx && !completed.dy)) {
    clearDragPreview();
    return;
  }
  editing = true;
  updateControls();
  vscode.postMessage({ type: 'edit', version: completed.version,
    edit: { operation: 'move_many', ids: completed.ids, dx: completed.dx, dy: completed.dy } });
});

overlay.addEventListener('pointercancel', (event) => {
  if (drag && event.pointerId === drag.pointerId) cancelDrag();
});
overlay.addEventListener('lostpointercapture', (event) => {
  if (drag && event.pointerId === drag.pointerId) cancelDrag();
});
window.addEventListener('pointerup', (event) => {
  if (suppressClickFor?.pointerId === event.pointerId) suppressClickFor.awaitingUp = false;
}, { capture: true });

overlay.addEventListener('click', (event) => {
  const target = event.target.closest('[data-shape-id]');
  if (target) {
    if (suppressClickFor && !suppressClickFor.awaitingUp
        && (event.pointerId === suppressClickFor.pointerId
          || ((event.pointerId === undefined || event.pointerId < 0) && event.detail > 0))) {
      suppressClickFor = null;
      return;
    }
    activateShape(target.dataset.shapeId, event);
    canvas.focus({ preventScroll: true });
  }
});
overlay.addEventListener('keydown', (event) => {
  if (canvasKeyTarget(event) && (event.key === 'Enter' || event.key === ' ')) {
    const target = event.target.closest('[data-shape-id]');
    if (target) {
      event.preventDefault();
      activateShape(target.dataset.shapeId, event);
    }
  }
});
shapeSelection.addEventListener('click', (event) => {
  const target = event.target.closest('button[data-shape-id]');
  if (target) activateShape(target.dataset.shapeId, event);
});
viewport.addEventListener('keydown', (event) => {
  if (!canvasKeyTarget(event)) return;
  if (drag) {
    if (event.key === 'Escape') {
      cancelDrag();
      event.preventDefault();
      event.stopPropagation();
    }
    return;
  }
  const ids = selection.ids();
  if (event.key === 'Escape' && ids.length) {
    selection.clear();
    showSelection();
  } else if (event.altKey || event.ctrlKey || event.metaKey) {
    return;
  } else if (event.key === '+' || event.key === '=') {
    setZoom(zoom * 1.25);
  } else if (event.key === '-') {
    setZoom(zoom / 1.25);
  } else if (event.key === '0') {
    resetView();
  } else {
    const directions = {
      ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
    };
    const delta = directions[event.key];
    if (!delta) return;
    const [dx, dy] = delta;
    if (!ids.length) {
      viewport.scrollBy(dx * 40, dy * 40);
    } else if (!editing && version !== null) {
      editing = true;
      updateControls();
      vscode.postMessage({ type: 'edit', version, edit: { operation: 'move_many', ids, dx, dy } });
    }
  }
  event.preventDefault();
  event.stopPropagation();
});

function updateReviewFilter() {
  for (const item of reviewChanges.children) {
    item.hidden = reviewFilter.value !== 'all' && item.dataset.operation !== reviewFilter.value;
  }
  const visible = selected().length;
  const hidden = reviewChanges.querySelectorAll('li[hidden] input:checked').length;
  input('review-selection').textContent = hidden
    ? `${visible} visible selected. ${hidden} hidden and excluded from apply.`
    : `${visible} selected.`;
}

function showReviewVisual(visual) {
  reviewVisual.hidden = !visual;
  if (visual) {
    reviewVisual.src = `data:image/svg+xml;base64,${visual}`;
  } else {
    reviewVisual.removeAttribute('src');
  }
}

function showReviewStatus(text) {
  reviewStatus.textContent = text;
  reviewStatus.hidden = !text;
}

function showReview({ id, target, changes, visual }) {
  reviewId = id ?? null;
  input('review-results').hidden = !changes.length;
  reviewFilter.value = 'all';
  showReviewVisual(visual);
  reviewChanges.replaceChildren();
  for (const { collection, id, operation, before, after } of changes) {
    const item = document.createElement('li');
    item.dataset.operation = operation;
    const label = document.createElement('label');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.dataset.collection = collection;
    checkbox.value = id;
    label.append(checkbox, ` ${collection} / ${id} / ${operation}`);
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = 'Before and after';
    const records = document.createElement('pre');
    records.textContent = JSON.stringify({ before, after }, null, 2);
    details.append(summary, records);
    item.append(label, details);
    reviewChanges.append(item);
  }
  showReviewStatus(target ? `${target} · ${changes.length} changes` : '');
}

function updateControls() {
  const adding = operation.value === 'add';
  const deleting = operation.value === 'delete';
  input('kind-label').hidden = !adding;
  input('text-label').hidden = !adding;
  input('x-label').hidden = deleting;
  input('y-label').hidden = deleting;
  input('x').required = !deleting;
  input('y').required = !deleting;
  controls.disabled = editing || version === null;
  reviewCompare.disabled = editing || version === null;
  reviewCompareGit.disabled = reviewCompare.disabled;
  reviewFilter.disabled = editing || reviewId === null;
  updateReviewFilter();
  reviewApply.disabled = editing || reviewId === null || !selected().length;
}

operation.addEventListener('change', updateControls);
reviewChanges.addEventListener('change', updateControls);
reviewFilter.addEventListener('change', () => {
  editing = true;
  showReviewVisual();
  updateControls();
  vscode.postMessage({ type: 'reviewFilter', id: reviewId, filter: reviewFilter.value });
});
for (const [button, type] of [[reviewCompare, 'reviewCompare'], [reviewCompareGit, 'reviewCompareGit']]) {
  button.addEventListener('click', () => {
    editing = true;
    updateControls();
    vscode.postMessage({ type });
  });
}
reviewApply.addEventListener('click', () => {
  editing = true;
  updateControls();
  vscode.postMessage({
    type: 'reviewApply',
    id: reviewId,
    filter: reviewFilter.value,
    selected: selected().map((checkbox) => [checkbox.dataset.collection, checkbox.value]),
  });
});
form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (editing || version === null) {
    return;
  }
  const edit = { operation: operation.value, id: input('id').value };
  if (edit.operation !== 'delete') {
    edit.x = input('x').valueAsNumber;
    edit.y = input('y').valueAsNumber;
  }
  if (edit.operation === 'add') {
    edit.kind = input('kind').value;
    edit.label = input('label').value;
  }
  editing = true;
  updateControls();
  vscode.postMessage({ type: 'edit', version, edit });
});

window.addEventListener('message', ({ data }) => {
  if (data.type === 'preview') {
    // A save can refresh the unchanged document while its pointer gesture is active.
    if (drag && data.version === version) return;
    cancelDrag();
    version = data.version;
    const svg = new DOMParser().parseFromString(
      new TextDecoder().decode(Uint8Array.from(atob(data.image), (byte) => byte.charCodeAt(0))),
      'image/svg+xml',
    ).documentElement;
    imageSize = { width: Number(svg.getAttribute('width')), height: Number(svg.getAttribute('height')) };
    preview.src = `data:image/svg+xml;base64,${data.image}`;
    canvas.hidden = false;
    updateView();
    selectionControls.hidden = false;
    selection.setAvailable(data.shape_ids);
    showShapeTargets(data.shape_geometry, data.view_box);
    ids.replaceChildren(...data.shape_ids.map((id) => {
      const option = document.createElement('option');
      option.value = id;
      return option;
    }));
    status.textContent = '';
  } else if (data.type === 'reviewResult') {
    showReview(data);
  } else if (data.type === 'reviewVisual') {
    if (data.id === reviewId && data.filter === reviewFilter.value) {
      showReviewVisual(data.visual);
    }
  } else if (data.type === 'reviewStatus') {
    showReviewStatus(data.text);
  } else if (data.type === 'reviewApplied') {
    showReview({ changes: [] });
    showReviewStatus('Selected changes applied to the preview. Save to write the file.');
  } else if (data.type === 'previewError') {
    cancelDrag();
    version = null;
    canvas.hidden = true;
    selectionControls.hidden = true;
    selection.setAvailable([]);
    status.textContent = data.text;
  } else if (data.type === 'notice') {
    notice.textContent = data.text;
    notice.hidden = !data.text;
  } else if (data.type === 'status') {
    status.textContent = data.text;
  } else if (data.type === 'editEnded') {
    editing = false;
    clearDragPreview();
  }
  updateControls();
});

updateControls();
vscode.postMessage({ type: 'ready' });
