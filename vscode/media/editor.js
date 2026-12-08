'use strict';

const vscode = acquireVsCodeApi();
const form = document.querySelector('#edit');
const controls = document.querySelector('#controls');
const operation = document.querySelector('#operation');
const status = document.querySelector('#status');
const notice = document.querySelector('#notice');
const preview = document.querySelector('#preview');
const ids = document.querySelector('#shape-ids');
const input = (id) => document.getElementById(id);
let version = null;
let editing = false;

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
}

operation.addEventListener('change', updateControls);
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
    preview.src = `data:image/svg+xml;base64,${data.image}`;
    preview.hidden = false;
    ids.replaceChildren(...data.shape_ids.map((id) => {
      const option = document.createElement('option');
      option.value = id;
      return option;
    }));
    status.textContent = '';
  } else if (data.type === 'previewError') {
    version = null;
    preview.hidden = true;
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
