import * as vscode from 'vscode';
import { GitHubClient } from '../github';
import { isActionsFilePath, parseUsesLines, RemoteUsesRef } from '../parser';
import { inspectPinnedSha } from '../resolver';

export class PinLensCodeActionProvider implements vscode.CodeActionProvider {
  public static readonly providedCodeActionKinds = [vscode.CodeActionKind.QuickFix];

  constructor(private readonly github: GitHubClient) {}

  public provideCodeActions(
    document: vscode.TextDocument,
    range: vscode.Range | vscode.Selection
  ): vscode.CodeAction[] {
    if (!isActionsFilePath(document.uri.fsPath)) {
      return [];
    }

    const refs = parseUsesLines(document.getText()).filter(
      (r): r is RemoteUsesRef =>
        r.kind === 'remote' && r.line >= range.start.line && r.line <= range.end.line
    );

    const actions: vscode.CodeAction[] = [];

    for (const ref of refs) {
      if (ref.refKind === 'tag-or-branch') {
        const pinAction = new vscode.CodeAction(
          `PinLens: Pin '${ref.spec}@${ref.ref}' to commit SHA`,
          vscode.CodeActionKind.QuickFix
        );
        pinAction.isPreferred = true;
        pinAction.command = {
          title: 'Pin to SHA',
          command: 'pinlens.pinAction',
          arguments: [document.uri, ref],
        };
        actions.push(pinAction);
      } else {
        const cached = this.github.getCachedRepoMetadata(ref.owner, ref.repo);
        if (cached) {
          const inspection = inspectPinnedSha(ref, cached);
          if (inspection.isOutdated && inspection.latestTag) {
            const majorNote = inspection.isMajorUpgrade
              ? ' (major update — check release notes)'
              : '';
            const upgradeAction = new vscode.CodeAction(
              `PinLens: Upgrade '${ref.spec}' to latest release (${inspection.latestTag})${majorNote}`,
              vscode.CodeActionKind.QuickFix
            );
            upgradeAction.isPreferred = !inspection.isMajorUpgrade;
            upgradeAction.command = {
              title: 'Upgrade to latest release',
              command: 'pinlens.upgradeAction',
              arguments: [document.uri, ref],
            };
            actions.push(upgradeAction);
          }
        } else {
          // Offer upgrade action even before cache is populated
          const upgradeAction = new vscode.CodeAction(
            `PinLens: Upgrade '${ref.spec}' to latest release`,
            vscode.CodeActionKind.QuickFix
          );
          upgradeAction.command = {
            title: 'Upgrade to latest release',
            command: 'pinlens.upgradeAction',
            arguments: [document.uri, ref],
          };
          actions.push(upgradeAction);
        }
      }
    }

    return actions;
  }
}
