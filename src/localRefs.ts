import * as path from 'path';

export interface LocalFsAdapter {
  exists(absPath: string): boolean;
  isFile(absPath: string): boolean;
  isDirectory(absPath: string): boolean;
}

export interface LocalRefResolution {
  exists: boolean;
  kind: 'workflow' | 'action';
  workspaceRoot: string | null;
  targetPath?: string;
  expectedPaths: string[];
  errorMessage?: string;
}

/**
 * Walks upward from `filePath` to find the nearest ancestor directory that
 * contains a `.github` directory. This is the workspace root GitHub Actions
 * uses to resolve `./...` paths in `uses:`.
 */
export function findGitHubWorkspaceRoot(
  filePath: string,
  fsAdapter: Pick<LocalFsAdapter, 'exists' | 'isDirectory'>
): string | null {
  let current = path.resolve(path.dirname(filePath));

  while (true) {
    const dotGithub = path.join(current, '.github');
    if (fsAdapter.exists(dotGithub) && fsAdapter.isDirectory(dotGithub)) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

/**
 * Resolves a local `uses:` reference (`./.github/workflows/x.yml` or `./local/action`)
 * relative to the workspace root containing the `.github` directory (NOT the
 * directory containing the workflow file).
 */
export function resolveLocalRef(
  localPath: string,
  sourceFilePath: string,
  fsAdapter: LocalFsAdapter,
  fallbackWorkspaceRoot?: string
): LocalRefResolution {
  const workspaceRoot =
    findGitHubWorkspaceRoot(sourceFilePath, fsAdapter) ??
    (fallbackWorkspaceRoot ? path.resolve(fallbackWorkspaceRoot) : null);

  const isWorkflowHint = /\.ya?ml$/i.test(localPath);
  const kind: 'workflow' | 'action' = isWorkflowHint ? 'workflow' : 'action';

  if (!workspaceRoot) {
    return {
      exists: false,
      kind,
      workspaceRoot: null,
      expectedPaths: [],
      errorMessage: `Could not locate workspace root containing .github for "${localPath}".`,
    };
  }

  // Strip leading "./" and resolve against workspace root
  const candidate = path.resolve(workspaceRoot, localPath);

  // Guard against escaping the workspace root (e.g. ./../../outside)
  const relFromRoot = path.relative(workspaceRoot, candidate);
  if (relFromRoot.startsWith('..') || path.isAbsolute(relFromRoot)) {
    return {
      exists: false,
      kind,
      workspaceRoot,
      expectedPaths: [candidate],
      errorMessage: `Local reference "${localPath}" escapes the repository root.`,
    };
  }

  // 1. Direct YAML workflow file reference (e.g. ./.github/workflows/reusable.yml)
  if (isWorkflowHint) {
    if (fsAdapter.exists(candidate) && fsAdapter.isFile(candidate)) {
      return {
        exists: true,
        kind: 'workflow',
        workspaceRoot,
        targetPath: candidate,
        expectedPaths: [candidate],
      };
    }
    return {
      exists: false,
      kind: 'workflow',
      workspaceRoot,
      expectedPaths: [candidate],
      errorMessage: `Local reusable workflow "${localPath}" not found at workspace root.`,
    };
  }

  // 2. Local action directory reference (needs action.yml or action.yaml inside dir)
  const actionYml = path.join(candidate, 'action.yml');
  const actionYaml = path.join(candidate, 'action.yaml');

  if (fsAdapter.exists(actionYml) && fsAdapter.isFile(actionYml)) {
    return {
      exists: true,
      kind: 'action',
      workspaceRoot,
      targetPath: actionYml,
      expectedPaths: [actionYml, actionYaml],
    };
  }

  if (fsAdapter.exists(actionYaml) && fsAdapter.isFile(actionYaml)) {
    return {
      exists: true,
      kind: 'action',
      workspaceRoot,
      targetPath: actionYaml,
      expectedPaths: [actionYml, actionYaml],
    };
  }

  return {
    exists: false,
    kind: 'action',
    workspaceRoot,
    expectedPaths: [actionYml, actionYaml],
    errorMessage: `Local action "${localPath}" is missing action.yml or action.yaml.`,
  };
}
