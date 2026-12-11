import * as vscode from 'vscode';
import { GitHubClient, RateLimitInfo } from './github';
import { isActionsFilePath, parseUsesLines, RemoteUsesRef } from './parser';
import {
  buildPinEdit,
  determineLatestRelease,
  inspectPinnedSha,
  isMajorUpgrade,
  pickPinTagLabel,
} from './resolver';
import { StorageCacheStore } from './storageCache';
import { PinLensCodeLensProvider } from './providers/codeLensProvider';
import { PinLensHoverProvider } from './providers/hoverProvider';
import { PinLensCodeActionProvider } from './providers/codeActionProvider';
import { PinLensLocalRefProvider } from './providers/localRefProvider';
import { LocalRefDiagnosticsManager } from './providers/diagnostics';
import { PinLensStatusBar } from './statusBar';

const SECRET_TOKEN_KEY = 'pinlens.githubToken';

const DOCUMENT_SELECTOR: vscode.DocumentSelector = [
  { language: 'yaml', scheme: 'file' },
  { language: 'github-actions-workflow', scheme: 'file' },
];

export function activate(context: vscode.ExtensionContext): void {
  const outputChannel = vscode.window.createOutputChannel('PinLens');
  const cacheStore = new StorageCacheStore(context.globalState);

  const getCacheTtlMs = (): number => {
    const minutes = vscode.workspace
      .getConfiguration('pinlens')
      .get<number>('cacheTtlMinutes', 360);
    return Math.max(5, minutes) * 60 * 1000;
  };

  const getToken = async (): Promise<string | undefined> => {
    // 1. User-configured token in SecretStorage (never logged)
    const secretToken = await context.secrets.get(SECRET_TOKEN_KEY);
    if (secretToken) {
      return secretToken;
    }

    // 2. Optional VS Code GitHub auth session (non-interactive)
    const useGitHubAuth = vscode.workspace
      .getConfiguration('pinlens')
      .get<boolean>('useGitHubAuth', false);
    if (useGitHubAuth) {
      try {
        const session = await vscode.authentication.getSession('github', [], {
          createIfNone: false,
        });
        return session?.accessToken;
      } catch {
        return undefined;
      }
    }

    return undefined;
  };

  const onRateLimit = (info: RateLimitInfo): void => {
    const resetText = info.resetEpochSeconds
      ? ` Resets at ${new Date(info.resetEpochSeconds * 1000).toLocaleTimeString()}.`
      : '';
    void vscode.window
      .showWarningMessage(
        `PinLens: GitHub API rate limit reached.${resetText} Release status will show as unknown until reset.`,
        'Set GitHub Token',
        'Enable GitHub Auth'
      )
      .then((choice) => {
        if (choice === 'Set GitHub Token') {
          void vscode.commands.executeCommand('pinlens.setToken');
        } else if (choice === 'Enable GitHub Auth') {
          void vscode.workspace
            .getConfiguration('pinlens')
            .update('useGitHubAuth', true, vscode.ConfigurationTarget.Global);
        }
      });
  };

  const github = new GitHubClient({
    cache: cacheStore,
    getCacheTtlMs,
    getToken,
    onRateLimit,
  });

  const statusBar = new PinLensStatusBar(github);
  const diagnostics = new LocalRefDiagnosticsManager();
  const codeLensProvider = new PinLensCodeLensProvider(github, () => {
    statusBar.scheduleRefresh(250);
  });
  const hoverProvider = new PinLensHoverProvider(github);
  const codeActionProvider = new PinLensCodeActionProvider(github);
  const localRefProvider = new PinLensLocalRefProvider();

  // Helper: resolve and build a pin edit for a single unpinned RemoteUsesRef
  async function computePinEdit(
    ref: RemoteUsesRef
  ): Promise<{ edit?: ReturnType<typeof buildPinEdit>; error?: string }> {
    const meta = await github.getRepoMetadata(ref.owner, ref.repo);
    if (meta.status === 'rate-limited') {
      return { error: 'GitHub API rate limit reached.' };
    }

    const resolved = await github.resolveRefToCommit(ref.owner, ref.repo, ref.ref, meta);
    if (resolved.status === 'rate-limited') {
      return { error: 'GitHub API rate limit reached.' };
    }
    if (resolved.status !== 'ok' || !resolved.commitSha) {
      return { error: `Could not resolve "${ref.spec}@${ref.ref}" to a commit SHA.` };
    }

    // Ensure annotated tags pointing at the resolved commit are also inspected
    const updatedMeta =
      meta.status === 'ok'
        ? await github.getRepoMetadata(ref.owner, ref.repo, {
            targetSha: resolved.commitSha,
          })
        : meta;

    const tagLabel = pickPinTagLabel(
      ref.ref,
      resolved.commitSha,
      updatedMeta.status === 'ok' ? updatedMeta.tags : []
    );

    return {
      edit: buildPinEdit(ref, resolved.commitSha, tagLabel),
    };
  }

  // Command: Pin single action to SHA
  const pinActionCmd = vscode.commands.registerCommand(
    'pinlens.pinAction',
    async (uri?: vscode.Uri, ref?: RemoteUsesRef) => {
      if (!uri || !ref) {
        return;
      }
      const doc = await vscode.workspace.openTextDocument(uri);
      // Re-parse line to ensure fresh line ranges
      const freshRef = parseUsesLines(doc.getText()).find(
        (r): r is RemoteUsesRef =>
          r.kind === 'remote' && r.line === ref.line && r.spec === ref.spec
      );
      if (!freshRef) {
        return;
      }

      const result = await computePinEdit(freshRef);
      if (!result.edit) {
        void vscode.window.showWarningMessage(
          `PinLens: ${result.error ?? 'Unable to pin action.'}`
        );
        return;
      }

      const wsEdit = new vscode.WorkspaceEdit();
      wsEdit.replace(
        uri,
        new vscode.Range(
          result.edit.line,
          result.edit.startCol,
          result.edit.line,
          result.edit.endCol
        ),
        result.edit.newText
      );
      await vscode.workspace.applyEdit(wsEdit);
      codeLensProvider.refresh();
      statusBar.scheduleRefresh(150);
    }
  );

  // Command: Upgrade single SHA-pinned action to latest release
  const upgradeActionCmd = vscode.commands.registerCommand(
    'pinlens.upgradeAction',
    async (uri?: vscode.Uri, ref?: RemoteUsesRef) => {
      if (!uri || !ref) {
        return;
      }
      const doc = await vscode.workspace.openTextDocument(uri);
      const freshRef = parseUsesLines(doc.getText()).find(
        (r): r is RemoteUsesRef =>
          r.kind === 'remote' && r.line === ref.line && r.spec === ref.spec
      );
      if (!freshRef) {
        return;
      }

      const meta = await github.getRepoMetadata(freshRef.owner, freshRef.repo, {
        targetSha: freshRef.ref,
      });
      if (meta.status === 'rate-limited') {
        void vscode.window.showWarningMessage(
          'PinLens: GitHub API rate limit reached; cannot upgrade right now.'
        );
        return;
      }
      if (meta.status !== 'ok') {
        void vscode.window.showWarningMessage(
          `PinLens: Could not fetch release info for ${freshRef.owner}/${freshRef.repo}.`
        );
        return;
      }

      const inspection = inspectPinnedSha(freshRef, meta);
      const latest = determineLatestRelease(meta);
      if (!latest) {
        void vscode.window.showInformationMessage(
          `PinLens: No releases or semver tags found for ${freshRef.owner}/${freshRef.repo}.`
        );
        return;
      }

      let latestSha = latest.commitSha;
      if (!latestSha) {
        const resolved = await github.resolveRefToCommit(
          freshRef.owner,
          freshRef.repo,
          latest.tagName,
          meta
        );
        latestSha = resolved.commitSha;
      }

      if (!latestSha) {
        void vscode.window.showWarningMessage(
          `PinLens: Could not resolve commit SHA for ${latest.tagName}.`
        );
        return;
      }

      if (
        !inspection.isOutdated &&
        latestSha.toLowerCase() === freshRef.ref.toLowerCase()
      ) {
        void vscode.window.showInformationMessage(
          `PinLens: ${freshRef.spec} is already up to date (${latest.tagName}).`
        );
        return;
      }

      const majorUpgrade =
        inspection.isMajorUpgrade ||
        isMajorUpgrade(inspection.bestTagForSha, latest.tagName);
      if (majorUpgrade) {
        const currentLabel = inspection.bestTagForSha ?? freshRef.ref.slice(0, 10);
        const releaseUrl =
          latest.htmlUrl ??
          `https://github.com/${freshRef.owner}/${freshRef.repo}/releases/tag/${encodeURIComponent(latest.tagName)}`;
        const choice = await vscode.window.showWarningMessage(
          `Upgrade ${freshRef.spec} from ${currentLabel} to ${latest.tagName}? (Major update)`,
          {
            modal: true,
            detail: `This crosses a major version boundary and may contain breaking changes.\nRelease notes: ${releaseUrl}`,
          },
          'Upgrade'
        );
        if (choice !== 'Upgrade') {
          return;
        }
      }

      const edit = buildPinEdit(freshRef, latestSha, latest.tagName);
      const wsEdit = new vscode.WorkspaceEdit();
      wsEdit.replace(
        uri,
        new vscode.Range(edit.line, edit.startCol, edit.line, edit.endCol),
        edit.newText
      );
      await vscode.workspace.applyEdit(wsEdit);
      codeLensProvider.refresh();
      statusBar.scheduleRefresh(150);
    }
  );

  // Command: Pin all unpinned actions in active file
  const pinAllInFileCmd = vscode.commands.registerCommand(
    'pinlens.pinAllInFile',
    async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        void vscode.window.showInformationMessage('PinLens: Open a workflow or action file first.');
        return;
      }

      const doc = editor.document;
      if (!isActionsFilePath(doc.uri.fsPath)) {
        void vscode.window.showInformationMessage(
          'PinLens: Active file is not a GitHub Actions workflow (.github/workflows/*.yml) or action.yml.'
        );
        return;
      }

      const unpinned = parseUsesLines(doc.getText()).filter(
        (r): r is RemoteUsesRef => r.kind === 'remote' && r.refKind === 'tag-or-branch'
      );

      if (unpinned.length === 0) {
        void vscode.window.showInformationMessage(
          'PinLens: All remote actions in this file are already pinned to commit SHAs.'
        );
        return;
      }

      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `PinLens: Pinning ${unpinned.length} action(s)...`,
          cancellable: true,
        },
        async (progress, cancelToken) => {
          const wsEdit = new vscode.WorkspaceEdit();
          let pinnedCount = 0;
          let failedCount = 0;

          for (let i = 0; i < unpinned.length; i++) {
            if (cancelToken.isCancellationRequested) {
              break;
            }
            const ref = unpinned[i];
            progress.report({
              increment: 100 / unpinned.length,
              message: `${ref.spec}@${ref.ref}`,
            });

            const res = await computePinEdit(ref);
            if (res.edit) {
              wsEdit.replace(
                doc.uri,
                new vscode.Range(
                  res.edit.line,
                  res.edit.startCol,
                  res.edit.line,
                  res.edit.endCol
                ),
                res.edit.newText
              );
              pinnedCount++;
            } else {
              failedCount++;
              if (github.isRateLimited()) {
                break;
              }
            }
          }

          if (pinnedCount > 0) {
            await vscode.workspace.applyEdit(wsEdit);
            codeLensProvider.refresh();
            statusBar.scheduleRefresh(150);
          }

          if (failedCount > 0) {
            void vscode.window.showWarningMessage(
              `PinLens: Pinned ${pinnedCount} action(s); ${failedCount} could not be resolved.`
            );
          } else if (pinnedCount > 0) {
            void vscode.window.showInformationMessage(
              `PinLens: Pinned ${pinnedCount} action(s) to commit SHAs.`
            );
          }
        }
      );
    }
  );

  // Command: Show Summary
  const showSummaryCmd = vscode.commands.registerCommand('pinlens.showSummary', async () => {
    await statusBar.showSummary(outputChannel);
  });

  // Command: Refresh Release Info
  const refreshCacheCmd = vscode.commands.registerCommand(
    'pinlens.refreshCache',
    async () => {
      await github.clearCache();
      github.clearRateLimitBackoff();

      const repos = await statusBar.collectPinnedRepos();
      if (repos.length > 0) {
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `PinLens: Refreshing release info for ${repos.length} repo(s)...`,
            cancellable: true,
          },
          async (progress, cancelToken) => {
            for (const { owner, repo } of repos) {
              if (cancelToken.isCancellationRequested || github.isRateLimited()) {
                break;
              }
              progress.report({
                increment: 100 / repos.length,
                message: `${owner}/${repo}`,
              });
              await github.getRepoMetadata(owner, repo, { forceRefresh: true });
            }
          }
        );
      }

      codeLensProvider.refresh();
      await statusBar.refreshNow();
    }
  );

  // Command: Set GitHub Token (stored securely in SecretStorage; never logged)
  const setTokenCmd = vscode.commands.registerCommand('pinlens.setToken', async () => {
    const token = await vscode.window.showInputBox({
      title: 'PinLens: Set GitHub Token',
      prompt:
        'Enter a GitHub personal access token for higher api.github.com rate limits. Stored securely in VS Code SecretStorage.',
      password: true,
      ignoreFocusOut: true,
      validateInput: (val) => (val.trim().length === 0 ? 'Token cannot be empty' : undefined),
    });

    if (!token) {
      return;
    }

    await context.secrets.store(SECRET_TOKEN_KEY, token.trim());
    github.clearRateLimitBackoff();
    codeLensProvider.refresh();
    void vscode.window.showInformationMessage(
      'PinLens: GitHub token saved in SecretStorage.'
    );
  });

  // Command: Clear GitHub Token
  const clearTokenCmd = vscode.commands.registerCommand('pinlens.clearToken', async () => {
    await context.secrets.delete(SECRET_TOKEN_KEY);
    void vscode.window.showInformationMessage(
      'PinLens: GitHub token cleared from SecretStorage.'
    );
  });

  // Register providers
  context.subscriptions.push(
    outputChannel,
    cacheStore,
    statusBar,
    diagnostics,
    codeLensProvider,
    vscode.languages.registerCodeLensProvider(DOCUMENT_SELECTOR, codeLensProvider),
    vscode.languages.registerHoverProvider(DOCUMENT_SELECTOR, hoverProvider),
    vscode.languages.registerCodeActionsProvider(DOCUMENT_SELECTOR, codeActionProvider, {
      providedCodeActionKinds: PinLensCodeActionProvider.providedCodeActionKinds,
    }),
    vscode.languages.registerDocumentLinkProvider(DOCUMENT_SELECTOR, localRefProvider),
    vscode.languages.registerDefinitionProvider(DOCUMENT_SELECTOR, localRefProvider),
    pinActionCmd,
    upgradeActionCmd,
    pinAllInFileCmd,
    showSummaryCmd,
    refreshCacheCmd,
    setTokenCmd,
    clearTokenCmd
  );

  // Document & workspace listeners
  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument((doc) => {
      diagnostics.updateDocument(doc);
    }),
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (isActionsFilePath(event.document.uri.fsPath)) {
        diagnostics.updateDocument(event.document);
        statusBar.scheduleRefresh(400);
      }
    }),
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (isActionsFilePath(doc.uri.fsPath)) {
        diagnostics.updateDocument(doc);
        statusBar.scheduleRefresh(200);
      }
    }),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      diagnostics.clearDocument(doc.uri);
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('pinlens')) {
        codeLensProvider.refresh();
        diagnostics.refreshOpenDocuments();
        statusBar.scheduleRefresh(200);
      }
    })
  );

  const fileWatcher = vscode.workspace.createFileSystemWatcher(
    '**/{.github/workflows/*.{yml,yaml},action.{yml,yaml}}'
  );
  context.subscriptions.push(
    fileWatcher,
    fileWatcher.onDidCreate(() => {
      diagnostics.refreshOpenDocuments();
      statusBar.scheduleRefresh(300);
    }),
    fileWatcher.onDidDelete(() => {
      diagnostics.refreshOpenDocuments();
      statusBar.scheduleRefresh(300);
    })
  );

  // Initial pass on open documents and workspace status bar
  diagnostics.refreshOpenDocuments();
  statusBar.scheduleRefresh(100);
}

export function deactivate(): void {
  // Subscriptions are disposed automatically by VS Code
}
