import * as vscode from 'vscode';
import { isActionsFilePath, LocalUsesRef, parseUsesLines } from '../parser';
import { resolveLocalRef } from '../localRefs';
import { nodeFsAdapter } from '../fsAdapter';

export class PinLensLocalRefProvider
  implements vscode.DocumentLinkProvider, vscode.DefinitionProvider
{
  public provideDocumentLinks(document: vscode.TextDocument): vscode.DocumentLink[] {
    if (!isActionsFilePath(document.uri.fsPath)) {
      return [];
    }

    const wsFolder = vscode.workspace.getWorkspaceFolder(document.uri)?.uri.fsPath;
    const refs = parseUsesLines(document.getText()).filter(
      (r): r is LocalUsesRef => r.kind === 'local'
    );

    const links: vscode.DocumentLink[] = [];
    for (const ref of refs) {
      const resolution = resolveLocalRef(
        ref.localPath,
        document.uri.fsPath,
        nodeFsAdapter,
        wsFolder
      );
      if (resolution.exists && resolution.targetPath) {
        const range = new vscode.Range(
          ref.line,
          ref.valueRange.startCol,
          ref.line,
          ref.valueRange.endCol
        );
        const link = new vscode.DocumentLink(range, vscode.Uri.file(resolution.targetPath));
        link.tooltip = `Open ${resolution.targetPath}`;
        links.push(link);
      }
    }

    return links;
  }

  public provideDefinition(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.Location | null {
    if (!isActionsFilePath(document.uri.fsPath)) {
      return null;
    }

    const refs = parseUsesLines(document.getText()).filter(
      (r): r is LocalUsesRef => r.kind === 'local' && r.line === position.line
    );

    const matched = refs.find(
      (r) =>
        position.character >= r.tokenRange.startCol &&
        position.character <= r.tokenRange.endCol
    );
    if (!matched) {
      return null;
    }

    const wsFolder = vscode.workspace.getWorkspaceFolder(document.uri)?.uri.fsPath;
    const resolution = resolveLocalRef(
      matched.localPath,
      document.uri.fsPath,
      nodeFsAdapter,
      wsFolder
    );
    if (!resolution.exists || !resolution.targetPath) {
      return null;
    }

    return new vscode.Location(
      vscode.Uri.file(resolution.targetPath),
      new vscode.Position(0, 0)
    );
  }
}
