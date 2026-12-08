'use strict';

const vscode = acquireVsCodeApi();
const form = document.querySelector('#edit');
const controls = document.querySelector('#controls');
const operation = document.querySelector('#operation');
const status = document.querySelector('#status');
const notice = document.querySelector('#notice');
const preview = document.querySelector('#preview');
const viewport = document.querySelector('#viewport');
const canvas = document.querySelector('#canvas');
let zoom = 1;
let imageSize = null;
const ids = document.querySelector('#shape-ids');
const input = (id) => document.getElementById(id);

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
viewport.addEventListener('keydown', (event) => {
  if (event.ctrlKey || event.altKey || event.metaKey ||
      event.target.closest('input, select, textarea, [contenteditable]')) return;
  if (event.key === '+' || event.key === '=') {
    setZoom(zoom * 1.25);
  } else if (event.key === '-') {
    setZoom(zoom / 1.25);
  } else if (event.key === '0') {
    resetView();
  } else if (event.key.startsWith('Arrow')) {
    const distance = 40;
    viewport.scrollBy(event.key === 'ArrowLeft' ? -distance : event.key === 'ArrowRight' ? distance : 0,
                      event.key === 'ArrowUp' ? -distance : event.key === 'ArrowDown' ? distance : 0);
  } else {
    return;
  }
  event.preventDefault();
  event.stopPropagation();
});
window.addEventListener('resize', updateView);
let version = null;
let editing = false;
let reviewId = null;
const reviewChanges = input('review-changes');
const reviewApply = input('review-apply');
const reviewCompare = input('review-compare');
const reviewCompareGit = input('review-compare-git');
const reviewStatus = input('review-status');
const reviewFilter = input('review-filter');
const reviewVisual = input('review-visual');
const selected = () => [...reviewChanges.querySelectorAll('li:not([hidden]) input:checked')];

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
    version = data.version;
    const svg = new DOMParser().parseFromString(
      new TextDecoder().decode(Uint8Array.from(atob(data.image), (byte) => byte.charCodeAt(0))),
      'image/svg+xml',
    ).documentElement;
    imageSize = { width: Number(svg.getAttribute('width')), height: Number(svg.getAttribute('height')) };
    preview.src = `data:image/svg+xml;base64,${data.image}`;
    canvas.hidden = false;
    updateView();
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
    version = null;
    canvas.hidden = true;
    status.textContent = data.text;
  } else if (data.type === 'notice') {
    notice.textContent = data.text;
    notice.hidden = !data.text;
  } else if (data.type === 'status') {
    status.textContent = data.text;
  } else if (data.type === 'editEnded') {
    editing = false;
  }
  updateControls();
});

updateControls();
vscode.postMessage({ type: 'ready' });
