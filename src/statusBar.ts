import * as fs from 'fs';
import * as vscode from 'vscode';
import { GitHubClient } from './github';
import { isActionsFilePath, parseUsesLines, RemoteUsesRef } from './parser';
import { inspectPinnedSha } from './resolver';
import { resolveLocalRef } from './localRefs';
import { nodeFsAdapter } from './fsAdapter';

const CALMCI_URL = 'https://baistiac.github.io/calmci-site/';

export interface WorkspaceFinding {
  kind: 'unpinned' | 'outdated' | 'missing-local';
  uri: vscode.Uri;
  relativePath: string;
  line: number; // 0-based
  spec: string;
  detail: string;
}

interface SummaryQuickPickItem extends vscode.QuickPickItem {
  finding?: WorkspaceFinding;
  action?: 'refresh' | 'calmci';
}

export class PinLensStatusBar implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem;
  private findings: WorkspaceFinding[] = [];
  private scanTimer: NodeJS.Timeout | undefined;

  constructor(private readonly github: GitHubClient) {
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
    this.item.command = 'pinlens.showSummary';
  }

  public scheduleRefresh(delayMs = 300): void {
    if (this.scanTimer) {
      clearTimeout(this.scanTimer);
    }
    this.scanTimer = setTimeout(() => {
      this.scanTimer = undefined;
      void this.refreshNow();
    }, delayMs);
  }

  public async findActionFiles(): Promise<vscode.Uri[]> {
    const [workflows, actions] = await Promise.all([
      vscode.workspace.findFiles(
        '**/.github/workflows/*.{yml,yaml}',
        '{**/node_modules/**,**/.git/**,**/dist/**,**/out/**}'
      ),
      vscode.workspace.findFiles(
        '**/action.{yml,yaml}',
        '{**/node_modules/**,**/.git/**,**/dist/**,**/out/**}'
      ),
    ]);

    const unique = new Map<string, vscode.Uri>();
    for (const uri of [...workflows, ...actions]) {
      if (isActionsFilePath(uri.fsPath)) {
        unique.set(uri.toString(), uri);
      }
    }
    return [...unique.values()];
  }

  private async readFileText(uri: vscode.Uri): Promise<string | null> {
    const openDoc = vscode.workspace.textDocuments.find(
      (d) => d.uri.toString() === uri.toString()
    );
    if (openDoc) {
      return openDoc.getText();
    }
    try {
      return await fs.promises.readFile(uri.fsPath, 'utf8');
    } catch {
      return null;
    }
  }

  /**
   * Scans workspace workflow/action files using ONLY cached GitHub lookups
   * for outdated counts to avoid API storms.
   */
  public async refreshNow(): Promise<WorkspaceFinding[]> {
    const files = await this.findActionFiles();
    if (files.length === 0) {
      this.findings = [];
      this.item.hide();
      return [];
    }

    const findings: WorkspaceFinding[] = [];
    const checkLocal = vscode.workspace
      .getConfiguration('pinlens')
      .get<boolean>('enableLocalRefDiagnostics', true);

    for (const uri of files) {
      const text = await this.readFileText(uri);
      if (text === null) {
        continue;
      }

      const relPath = vscode.workspace.asRelativePath(uri, false);
      const wsFolder = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
      const parsed = parseUsesLines(text);

      for (const ref of parsed) {
        if (ref.kind === 'remote') {
          if (ref.refKind === 'tag-or-branch') {
            findings.push({
              kind: 'unpinned',
              uri,
              relativePath: relPath,
              line: ref.line,
              spec: `${ref.spec}@${ref.ref}`,
              detail: 'Unpinned mutable tag or branch',
            });
          } else {
            // Only consult already-cached lookups here
            const cached = this.github.getCachedRepoMetadata(ref.owner, ref.repo);
            if (cached && cached.status === 'ok') {
              const inspection = inspectPinnedSha(ref, cached);
              if (inspection.isOutdated && inspection.latestTag) {
                const currentLabel = inspection.bestTagForSha ?? ref.ref.slice(0, 10);
                findings.push({
                  kind: 'outdated',
                  uri,
                  relativePath: relPath,
                  line: ref.line,
                  spec: ref.spec,
                  detail: `Outdated (${currentLabel} → latest ${inspection.latestTag})`,
                });
              }
            }
          }
        } else if (checkLocal) {
          const res = resolveLocalRef(ref.localPath, uri.fsPath, nodeFsAdapter, wsFolder);
          if (!res.exists) {
            findings.push({
              kind: 'missing-local',
              uri,
              relativePath: relPath,
              line: ref.line,
              spec: ref.localPath,
              detail: res.errorMessage ?? 'Local target not found',
            });
          }
        }
      }
    }

    this.findings = findings;
    const unpinnedCount = findings.filter((f) => f.kind === 'unpinned').length;
    const outdatedCount = findings.filter((f) => f.kind === 'outdated').length;

    this.item.text = `$(pin) PinLens: ${unpinnedCount} unpinned · ${outdatedCount} outdated`;
    this.item.tooltip =
      `PinLens workspace summary (${files.length} file${files.length === 1 ? '' : 's'})\n` +
      `• ${unpinnedCount} unpinned action(s)\n` +
      `• ${outdatedCount} outdated pinned action(s) (from cached lookups)\n` +
      `Click to view summary or refresh release info.`;
    this.item.show();

    return findings;
  }

  /**
   * Collects all unique (owner, repo) pairs referenced by SHA-pinned actions in the workspace.
   */
  public async collectPinnedRepos(): Promise<Array<{ owner: string; repo: string }>> {
    const files = await this.findActionFiles();
    const seen = new Map<string, { owner: string; repo: string }>();

    for (const uri of files) {
      const text = await this.readFileText(uri);
      if (!text) {
        continue;
      }
      const refs = parseUsesLines(text).filter(
        (r): r is RemoteUsesRef => r.kind === 'remote' && r.refKind === 'sha'
      );
      for (const r of refs) {
        const key = `${r.owner.toLowerCase()}/${r.repo.toLowerCase()}`;
        if (!seen.has(key)) {
          seen.set(key, { owner: r.owner, repo: r.repo });
        }
      }
    }

    return [...seen.values()];
  }

  public async showSummary(outputChannel?: vscode.OutputChannel): Promise<void> {
    const findings = await this.refreshNow();

    if (outputChannel) {
      outputChannel.clear();
      outputChannel.appendLine('PinLens Workspace Summary');
      outputChannel.appendLine('=========================');
      if (findings.length === 0) {
        outputChannel.appendLine('No unpinned actions, cached outdated pins, or missing local refs found.');
      } else {
        for (const f of findings) {
          outputChannel.appendLine(
            `[${f.kind}] ${f.relativePath}:${f.line + 1} — ${f.spec} (${f.detail})`
          );
        }
      }
    }

    const items: SummaryQuickPickItem[] = [];

    if (findings.length === 0) {
      items.push({
        label: '$(check) All scanned actions look good',
        description: 'No unpinned actions or cached outdated pins found',
      });
    } else {
      for (const f of findings) {
        const icon =
          f.kind === 'unpinned'
            ? '$(warning)'
            : f.kind === 'outdated'
            ? '$(arrow-up)'
            : '$(error)';
        items.push({
          label: `${icon} ${f.relativePath}:${f.line + 1}`,
          description: f.spec,
          detail: f.detail,
          finding: f,
        });
      }
    }

    items.push({
      label: '',
      kind: vscode.QuickPickItemKind.Separator,
    });

    items.push({
      label: '$(refresh) Refresh release info from GitHub',
      description: 'Check latest releases for all SHA-pinned actions in workspace',
      action: 'refresh',
    });

    items.push({
      label: '$(link-external) Learn about reusable workflow templates (CalmCI)',
      description: CALMCI_URL,
      action: 'calmci',
    });

    const picked = await vscode.window.showQuickPick(items, {
      title: 'PinLens: Workspace Findings',
      placeHolder: 'Select a finding to jump to it, or refresh release info',
      matchOnDescription: true,
      matchOnDetail: true,
    });

    if (!picked) {
      return;
    }

    if (picked.finding) {
      const doc = await vscode.workspace.openTextDocument(picked.finding.uri);
      const editor = await vscode.window.showTextDocument(doc);
      const pos = new vscode.Position(picked.finding.line, 0);
      editor.selection = new vscode.Selection(pos, pos);
      editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
      return;
    }

    if (picked.action === 'refresh') {
      await vscode.commands.executeCommand('pinlens.refreshCache');
      return;
    }

    if (picked.action === 'calmci') {
      await vscode.env.openExternal(vscode.Uri.parse(CALMCI_URL));
    }
  }

  public dispose(): void {
    if (this.scanTimer) {
      clearTimeout(this.scanTimer);
    }
    this.item.dispose();
  }
}
