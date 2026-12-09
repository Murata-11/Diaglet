'use strict';

const { execFile } = require('node:child_process');

const sdkLauncher = `
import runpy
import sys
from importlib.machinery import PathFinder
from importlib.util import find_spec

sdk = find_spec("diaglet")
paths = sdk.submodule_search_locations if sdk else None
if paths is None or PathFinder.find_spec("diaglet.editor", paths) is None:
    sys.stderr.write("diaglet-editor-missing")
    sys.exit(78)
runpy.run_module("diaglet.editor", run_name="__main__", alter_sys=True)
`;

function runCore(python, request) {
  return new Promise((resolve, reject) => {
    const child = execFile(python, ['-I', '-c', sdkLauncher], {
      windowsHide: true,
      timeout: 15000,
      maxBuffer: 128 * 1024 * 1024,
    }, (error, stdout, stderr) => {
      if (error) {
        if (error.code === 78 && stderr === 'diaglet-editor-missing') {
          reject(new Error('The selected Python cannot run the Diaglet SDK. '
            + 'Set Diaglet: Python Path to a Python with the SDK, or use the selected Python '
            + 'to run `python -m pip install --no-index <local-wheel.whl>` with an approved local wheel. '
            + 'The public distribution source is not yet decided. Reopen the diagram. '
            + 'If the setting has not taken effect, save open edits and run Developer: Reload Window.'));
          return;
        }
        reject(new Error(error.code === 'ENOENT'
          ? 'Python was not found. Set Diaglet: Python Path.'
          : 'The Diaglet SDK call failed. Check the configured Python and its Diaglet installation.'));
        return;
      }
      try {
        const response = JSON.parse(stdout);
        if (response.error) {
          reject(Object.assign(new Error(response.error.message), response.error));
          return;
        }
        resolve(response);
      } catch {
        reject(new Error('The Diaglet SDK returned an invalid response.'));
      }
    });
    // An early Python exit can close stdin before execFile reports the specific failure.
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(request));
  });
}

module.exports = { runCore };
