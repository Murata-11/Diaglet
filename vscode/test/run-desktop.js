'use strict';

const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { runTests } = require('@vscode/test-electron');

async function debugPort() {
  const server = net.createServer();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

async function main() {
  const python = process.env.DIAGLET_TEST_PYTHON;
  if (!python || !path.isAbsolute(python)) {
    throw new Error('Set DIAGLET_TEST_PYTHON to the absolute path of Python with the SDK installed.');
  }
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'diaglet-vscode-'));
  try {
    const profile = path.join(temporary, 'profile');
    await fs.mkdir(path.join(profile, 'User'), { recursive: true });
    await fs.writeFile(path.join(profile, 'User', 'settings.json'), JSON.stringify({
      'diaglet.pythonPath': python,
      'files.autoSave': 'off',
      'files.simpleDialog.enable': true,
      'telemetry.telemetryLevel': 'off',
      'workbench.enableExperiments': false,
      'workbench.startupEditor': 'none',
      'extensions.autoCheckUpdates': false,
      'extensions.autoUpdate': false,
      'update.mode': 'none',
    }));
    const fixture = path.join(temporary, 'desktop-check.diaglet');
    await fs.writeFile(fixture, JSON.stringify({ version: 1, shapes: {}, connections: {} }));
    const port = await debugPort();
    await runTests({
      version: '1.100.3',
      vscodeExecutablePath: process.env.DIAGLET_VSCODE_EXECUTABLE || undefined,
      cachePath: path.join(temporary, 'vscode'),
      extensionDevelopmentPath: path.resolve(__dirname, '..'),
      extensionTestsPath: path.join(__dirname, process.env.DIAGLET_TEST_FILE || 'desktop.js'),
      extensionTestsEnv: {
        DIAGLET_TEST_FIXTURE: fixture,
        DIAGLET_TEST_PYTHON: python,
        DIAGLET_TEST_DEBUG_PORT: String(port),
      },
      launchArgs: [
        '--disable-extensions',
        '--disable-telemetry',
        '--disable-crash-reporter',
        `--user-data-dir=${profile}`,
        `--extensions-dir=${path.join(temporary, 'extensions')}`,
        '--remote-debugging-address=127.0.0.1',
        `--remote-debugging-port=${port}`,
      ],
    });
  } finally {
    await fs.rm(temporary, { recursive: true, force: true, maxRetries: 3 });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
