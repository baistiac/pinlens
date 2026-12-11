import * as vscode from 'vscode';
import { GitHubClient } from '../github';
import { isActionsFilePath, parseUsesLines, RemoteUsesRef } from '../parser';
import { formatShaCodeLensTitle, inspectPinnedSha } from '../resolver';

export class PinLensCodeLensProvider implements vscode.CodeLensProvider {
  private readonly onDidChangeEmitter = new vscode.EventEmitter<void>();
  public readonly onDidChangeCodeLenses = this.onDidChangeEmitter.event;

  constructor(
    private readonly github: GitHubClient,
    private readonly onMetadataLoaded?: () => void
  ) {}

  public refresh(): void {
    this.onDidChangeEmitter.fire();
  }

  public async provideCodeLenses(
    document: vscode.TextDocument,
    token: vscode.CancellationToken
  ): Promise<vscode.CodeLens[]> {
    const config = vscode.workspace.getConfiguration('pinlens');
    if (!config.get<boolean>('enableCodeLens', true)) {
      return [];
    }

    if (!isActionsFilePath(document.uri.fsPath)) {
      return [];
    }

    const refs = parseUsesLines(document.getText());
    const remoteRefs = refs.filter((r): r is RemoteUsesRef => r.kind === 'remote');
    if (remoteRefs.length === 0) {
      return [];
    }

    const lenses: vscode.CodeLens[] = [];
    let fetchedAny = false;

    for (const ref of remoteRefs) {
      if (token.isCancellationRequested) {
        return lenses;
      }

      const range = new vscode.Range(
        ref.line,
        ref.tokenRange.startCol,
        ref.line,
        ref.tokenRange.endCol
      );

      if (ref.refKind === 'tag-or-branch') {
        lenses.push(
          new vscode.CodeLens(range, {
            title: 'PinLens: unpinned → pin to SHA',
            tooltip: `Pin ${ref.spec}@${ref.ref} to an immutable 40-character commit SHA`,
            command: 'pinlens.pinAction',
            arguments: [document.uri, ref],
          })
        );
        continue;
      }

      const hadCache = Boolean(this.github.getCachedRepoMetadata(ref.owner, ref.repo));
      const meta = await this.github.getRepoMetadata(ref.owner, ref.repo, {
        targetSha: ref.ref,
      });
      if (!hadCache && meta.status === 'ok') {
        fetchedAny = true;
      }

      if (token.isCancellationRequested) {
        return lenses;
      }

      const inspection = inspectPinnedSha(ref, meta);
      const title = formatShaCodeLensTitle(inspection);

      if (inspection.isOutdated && inspection.latestTag && inspection.latestSha) {
        const majorSuffix = inspection.isMajorUpgrade
          ? ' (major update — will prompt for confirmation)'
          : '';
        lenses.push(
          new vscode.CodeLens(range, {
            title,
            tooltip: `Click to upgrade ${ref.spec} to ${inspection.latestTag} (${inspection.latestSha.slice(0, 12)})${majorSuffix}`,
            command: 'pinlens.upgradeAction',
            arguments: [document.uri, ref],
          })
        );
      } else if (inspection.reason === 'rate-limited') {
        lenses.push(
          new vscode.CodeLens(range, {
            title,
            tooltip:
              'GitHub API rate limit reached. Click to set a GitHub token or wait for reset.',
            command: 'pinlens.setToken',
          })
        );
      } else {
        lenses.push(
          new vscode.CodeLens(range, {
            title,
            tooltip:
              inspection.tagsForSha.length > 0
                ? `${ref.spec}@${ref.ref} matches ${inspection.tagsForSha.join(', ')}`
                : `${ref.spec}@${ref.ref}`,
            command: '',
          })
        );
      }
    }

    if (fetchedAny && this.onMetadataLoaded) {
      this.onMetadataLoaded();
    }

    return lenses;
  }

  public dispose(): void {
    this.onDidChangeEmitter.dispose();
  }
}
