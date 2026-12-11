import * as assert from 'assert';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor<T>(
  predicate: () => Promise<T | undefined> | T | undefined,
  timeoutMs = 10_000,
  intervalMs = 200
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await predicate();
    if (result !== undefined) {
      return result;
    }
    await sleep(intervalMs);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition.`);
}

describe('PinLens VS Code Integration Tests', () => {
  let ciDoc: vscode.TextDocument;
  let workspaceRoot: string;

  before(async () => {
    const folders = vscode.workspace.workspaceFolders;
    assert.ok(folders && folders.length > 0, 'Fixture workspace folder must be open');
    workspaceRoot = folders[0].uri.fsPath;

    const ext = vscode.extensions.getExtension('baistiac.pinlens');
    assert.ok(ext, 'PinLens extension (baistiac.pinlens) must be loaded');
    await ext.activate();

    const ciPath = path.join(workspaceRoot, '.github', 'workflows', 'ci.yml');
    ciDoc = await vscode.workspace.openTextDocument(ciPath);
    await vscode.window.showTextDocument(ciDoc, { preview: false });
  });

  it('registers command pinlens.showSummary', async () => {
    const commands = await vscode.commands.getCommands(true);
    assert.ok(
      commands.includes('pinlens.showSummary'),
      'Expected pinlens.showSummary to be registered'
    );
  });

  it('emits exactly one PinLens diagnostic for missing.yml (and none for valid local refs)', async () => {
    const pinlensDiags = await waitFor(() => {
      const all = vscode.languages
        .getDiagnostics(ciDoc.uri)
        .filter((d) => d.source === 'PinLens');
      return all.length > 0 ? all : undefined;
    });

    assert.strictEqual(
      pinlensDiags.length,
      1,
      `Expected exactly 1 PinLens diagnostic, got ${pinlensDiags.length}: ${pinlensDiags
        .map((d) => d.message)
        .join('; ')}`
    );

    const lines = ciDoc.getText().split(/\r?\n/);
    const missingLineIdx = lines.findIndex((l) => l.includes('missing.yml'));
    assert.ok(missingLineIdx >= 0, 'Fixture should contain missing.yml line');
    assert.strictEqual(pinlensDiags[0].range.start.line, missingLineIdx);
    assert.ok(
      pinlensDiags[0].message.includes('missing.yml'),
      `Diagnostic message should mention missing.yml, got: ${pinlensDiags[0].message}`
    );
  });

  it('provides an "unpinned" CodeLens on the actions/checkout@v4 line', async () => {
    const lines = ciDoc.getText().split(/\r?\n/);
    const checkoutLineIdx = lines.findIndex((l) => l.includes('actions/checkout@v4'));
    assert.ok(checkoutLineIdx >= 0, 'Fixture should contain actions/checkout@v4 line');

    const lenses = await waitFor(async () => {
      const result = await vscode.commands.executeCommand<vscode.CodeLens[]>(
        'vscode.executeCodeLensProvider',
        ciDoc.uri
      );
      return result && result.length > 0 ? result : undefined;
    });

    const checkoutLens = lenses.find((l) => l.range.start.line === checkoutLineIdx);
    assert.ok(checkoutLens, 'Expected a CodeLens on the actions/checkout@v4 line');
    assert.ok(
      checkoutLens.command?.title.toLowerCase().includes('unpinned'),
      `Expected CodeLens title to include "unpinned", got: "${checkoutLens.command?.title}"`
    );
  });

  it('resolves definition for ./.github/workflows/reusable.yml to that file', async () => {
    const lines = ciDoc.getText().split(/\r?\n/);
    const reusableLineIdx = lines.findIndex((l) =>
      l.includes('./.github/workflows/reusable.yml')
    );
    assert.ok(reusableLineIdx >= 0, 'Fixture should contain reusable.yml line');

    const col = lines[reusableLineIdx].indexOf('./.github/workflows/reusable.yml') + 4;
    const pos = new vscode.Position(reusableLineIdx, col);

    const defs = await vscode.commands.executeCommand<
      Array<vscode.Location | vscode.LocationLink>
    >('vscode.executeDefinitionProvider', ciDoc.uri, pos);

    assert.ok(defs && defs.length > 0, 'Expected definition provider to return a target');
    const first = defs[0];
    const targetUri = 'targetUri' in first ? first.targetUri : first.uri;
    const expectedPath = path.join(workspaceRoot, '.github', 'workflows', 'reusable.yml');
    assert.strictEqual(path.resolve(targetUri.fsPath), path.resolve(expectedPath));
  });

  after(async () => {
    // Optional best-effort screenshot capture when PINLENS_CAPTURE_SCREENSHOT is set
    const captureOut = process.env.PINLENS_CAPTURE_SCREENSHOT;
    const display = process.env.DISPLAY;
    if (captureOut && display) {
      try {
        // Close secondary Chat bar and clear notifications for a clean screenshot
        await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar');
        await vscode.commands.executeCommand('notifications.clearAll');
        await vscode.window.showTextDocument(ciDoc, { preview: false });
        await sleep(1200);
        fs.mkdirSync(path.dirname(captureOut), { recursive: true });
        execFileSync(
          'ffmpeg',
          [
            '-y',
            '-loglevel',
            'error',
            '-f',
            'x11grab',
            '-video_size',
            '1280x800',
            '-i',
            display,
            '-frames:v',
            '1',
            captureOut,
          ],
          { timeout: 10_000 }
        );
      } catch (err) {
        console.warn('Screenshot capture skipped/failed:', err);
      }
    }
  });
});
