'use strict';

const { execFile } = require('node:child_process');

function runCore(python, request) {
  return new Promise((resolve, reject) => {
    const child = execFile(python, ['-I', '-m', 'diaglet.editor'], {
      windowsHide: true,
      timeout: 15000,
      maxBuffer: 128 * 1024 * 1024,
    }, (error, stdout) => {
      if (error) {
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
    child.stdin.on('error', reject);
    child.stdin.end(JSON.stringify(request));
  });
}

module.exports = { runCore };
