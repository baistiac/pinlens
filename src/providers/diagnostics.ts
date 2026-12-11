import * as vscode from 'vscode';
import { isActionsFilePath, LocalUsesRef, parseUsesLines } from '../parser';
import { resolveLocalRef } from '../localRefs';
import { nodeFsAdapter } from '../fsAdapter';

export class LocalRefDiagnosticsManager implements vscode.Disposable {
  private readonly collection: vscode.DiagnosticCollection;

  constructor() {
    this.collection = vscode.languages.createDiagnosticCollection('pinlens');
  }

  public updateDocument(document: vscode.TextDocument): void {
    const config = vscode.workspace.getConfiguration('pinlens');
    if (!config.get<boolean>('enableLocalRefDiagnostics', true)) {
      this.collection.delete(document.uri);
      return;
    }

    if (!isActionsFilePath(document.uri.fsPath)) {
      this.collection.delete(document.uri);
      return;
    }

    const wsFolder = vscode.workspace.getWorkspaceFolder(document.uri)?.uri.fsPath;
    const localRefs = parseUsesLines(document.getText()).filter(
      (r): r is LocalUsesRef => r.kind === 'local'
    );

    const diagnostics: vscode.Diagnostic[] = [];
    for (const ref of localRefs) {
      const resolution = resolveLocalRef(
        ref.localPath,
        document.uri.fsPath,
        nodeFsAdapter,
        wsFolder
      );
      // Emit a diagnostic ONLY if the target truly does not exist
      if (!resolution.exists) {
        const range = new vscode.Range(
          ref.line,
          ref.valueRange.startCol,
          ref.line,
          ref.valueRange.endCol
        );
        const message =
          resolution.errorMessage ?? `Local reference "${ref.localPath}" not found.`;
        const diag = new vscode.Diagnostic(
          range,
          message,
          vscode.DiagnosticSeverity.Warning
        );
        diag.source = 'PinLens';
        diag.code = 'missing-local-ref';
        diagnostics.push(diag);
      }
    }

    this.collection.set(document.uri, diagnostics);
  }

  public clearDocument(uri: vscode.Uri): void {
    this.collection.delete(uri);
  }

  public refreshOpenDocuments(): void {
    for (const doc of vscode.workspace.textDocuments) {
      this.updateDocument(doc);
    }
  }

  public dispose(): void {
    this.collection.dispose();
  }
}
