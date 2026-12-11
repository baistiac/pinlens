import * as assert from 'assert';
import * as path from 'path';
import { findGitHubWorkspaceRoot, LocalFsAdapter, resolveLocalRef } from '../src/localRefs';

function createVirtualFs(files: string[], dirs: string[]): LocalFsAdapter {
  const fileSet = new Set(files.map((f) => path.resolve(f)));
  const dirSet = new Set(dirs.map((d) => path.resolve(d)));

  // Automatically register parent directories of all files and dirs
  for (const p of [...fileSet, ...dirSet]) {
    let cur = path.dirname(p);
    while (cur !== path.dirname(cur)) {
      dirSet.add(cur);
      cur = path.dirname(cur);
    }
    dirSet.add(cur);
  }

  return {
    exists: (p: string) => fileSet.has(path.resolve(p)) || dirSet.has(path.resolve(p)),
    isFile: (p: string) => fileSet.has(path.resolve(p)),
    isDirectory: (p: string) => dirSet.has(path.resolve(p)),
  };
}

describe('localRefs', () => {
  const repoRoot = path.resolve('/fake-workspace/my-repo');
  const workflowFile = path.join(repoRoot, '.github/workflows/ci.yml');
  const reusableFile = path.join(repoRoot, '.github/workflows/reusable.yml');
  const localActionYml = path.join(repoRoot, 'actions/setup/action.yml');
  const localActionYaml = path.join(repoRoot, '.github/actions/lint/action.yaml');

  const vfs = createVirtualFs(
    [workflowFile, reusableFile, localActionYml, localActionYaml],
    [path.join(repoRoot, '.github'), path.join(repoRoot, 'actions/empty-dir')]
  );

  it('finds workspace root containing .github from workflow or nested action files', () => {
    assert.strictEqual(findGitHubWorkspaceRoot(workflowFile, vfs), repoRoot);
    assert.strictEqual(findGitHubWorkspaceRoot(localActionYml, vfs), repoRoot);
  });

  it('resolves ./.github/workflows/reusable.yml relative to .github root (not workflow dir)', () => {
    const res = resolveLocalRef('./.github/workflows/reusable.yml', workflowFile, vfs);
    assert.strictEqual(res.exists, true);
    assert.strictEqual(res.kind, 'workflow');
    assert.strictEqual(res.workspaceRoot, repoRoot);
    assert.strictEqual(res.targetPath, reusableFile);
  });

  it('resolves local action directories with action.yml or action.yaml', () => {
    const resYml = resolveLocalRef('./actions/setup', workflowFile, vfs);
    assert.strictEqual(resYml.exists, true);
    assert.strictEqual(resYml.kind, 'action');
    assert.strictEqual(resYml.targetPath, localActionYml);

    const resYaml = resolveLocalRef('./.github/actions/lint', workflowFile, vfs);
    assert.strictEqual(resYaml.exists, true);
    assert.strictEqual(resYaml.kind, 'action');
    assert.strictEqual(resYaml.targetPath, localActionYaml);
  });

  it('reports missing local workflow and missing action.yml/action.yaml accurately', () => {
    const missingWf = resolveLocalRef('./.github/workflows/does-not-exist.yml', workflowFile, vfs);
    assert.strictEqual(missingWf.exists, false);
    assert.strictEqual(missingWf.kind, 'workflow');

    const emptyActionDir = resolveLocalRef('./actions/empty-dir', workflowFile, vfs);
    assert.strictEqual(emptyActionDir.exists, false);
    assert.strictEqual(emptyActionDir.kind, 'action');
    assert.ok(emptyActionDir.errorMessage?.includes('action.yml'));
  });

  it('rejects paths escaping the workspace root', () => {
    const escaped = resolveLocalRef('./../../outside/secret.yml', workflowFile, vfs);
    assert.strictEqual(escaped.exists, false);
    assert.ok(escaped.errorMessage?.includes('escapes'));
  });
});
