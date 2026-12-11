import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runTests } from '@vscode/test-electron';

async function main(): Promise<void> {
  const extensionDevelopmentPath = path.resolve(__dirname, '..');
  const extensionTestsPath = path.resolve(__dirname, 'suite', 'index.js');
  const fixtureWorkspace = path.resolve(
    extensionDevelopmentPath,
    'test',
    'integration-fixture'
  );
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pinlens-vscode-data-'));

  try {
    await runTests({
      extensionDevelopmentPath,
      extensionTestsPath,
      launchArgs: [
        fixtureWorkspace,
        `--user-data-dir=${userDataDir}`,
        '--disable-extensions',
        '--disable-gpu',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--disable-workspace-trust',
      ],
    });
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('Integration test failed:', err);
  process.exit(1);
});
