import * as vscode from 'vscode';
import { GitHubClient } from '../github';
import { isActionsFilePath, parseUsesLines } from '../parser';
import {
  determineLatestRelease,
  formatShaCodeLensTitle,
  inspectPinnedSha,
} from '../resolver';
import { parseSemver } from '../semver';
import { resolveLocalRef } from '../localRefs';
import { nodeFsAdapter } from '../fsAdapter';

export class PinLensHoverProvider implements vscode.HoverProvider {
  constructor(private readonly github: GitHubClient) {}

  public async provideHover(
    document: vscode.TextDocument,
    position: vscode.Position,
    token: vscode.CancellationToken
  ): Promise<vscode.Hover | null> {
    if (!isActionsFilePath(document.uri.fsPath)) {
      return null;
    }

    const refs = parseUsesLines(document.getText());
    const matched = refs.find((r) => r.line === position.line);
    if (!matched) {
      return null;
    }

    const range = new vscode.Range(
      matched.line,
      matched.tokenRange.startCol,
      matched.line,
      matched.tokenRange.endCol
    );

    if (matched.kind === 'local') {
      const wsFolder = vscode.workspace.getWorkspaceFolder(document.uri)?.uri.fsPath;
      const resolution = resolveLocalRef(
        matched.localPath,
        document.uri.fsPath,
        nodeFsAdapter,
        wsFolder
      );
      const md = new vscode.MarkdownString();
      md.appendMarkdown(`**PinLens — Local ${resolution.kind === 'workflow' ? 'Reusable Workflow' : 'Action'}**\n\n`);
      if (resolution.exists && resolution.targetPath) {
        md.appendMarkdown(`- Status: Resolved\n`);
        md.appendMarkdown(`- Target: \`${resolution.targetPath}\`\n`);
        if (resolution.workspaceRoot) {
          md.appendMarkdown(`- Root (\`.github\`): \`${resolution.workspaceRoot}\`\n`);
        }
      } else {
        md.appendMarkdown(`- Status: Not found\n`);
        if (resolution.errorMessage) {
          md.appendMarkdown(`- Details: ${resolution.errorMessage}\n`);
        }
      }
      return new vscode.Hover(md, range);
    }

    const md = new vscode.MarkdownString();
    md.isTrusted = false;

    if (matched.refKind === 'tag-or-branch') {
      md.appendMarkdown(`**PinLens — Unpinned Action Reference**\n\n`);
      md.appendMarkdown(`- Action: \`${matched.spec}\`\n`);
      md.appendMarkdown(`- Current ref: \`${matched.ref}\` *(mutable tag or branch)*\n`);
      const cached = this.github.getCachedRepoMetadata(matched.owner, matched.repo);
      if (cached && cached.status === 'ok') {
        const latest = determineLatestRelease(cached);
        if (latest) {
          md.appendMarkdown(`- Latest release: \`${latest.tagName}\`\n`);
        }
      }
      md.appendMarkdown(
        `\nUse the **Pin to SHA** CodeLens or Quick Fix to pin this action to an immutable 40-character commit SHA.`
      );
      return new vscode.Hover(md, range);
    }

    // SHA-pinned ref
    const meta = await this.github.getRepoMetadata(matched.owner, matched.repo, {
      targetSha: matched.ref,
    });
    if (token.isCancellationRequested) {
      return null;
    }

    const inspection = inspectPinnedSha(matched, meta);
    const summaryHeading = formatShaCodeLensTitle(inspection);
    md.appendMarkdown(`**${summaryHeading}**\n\n`);
    md.appendMarkdown(`- Action: \`${matched.spec}\`\n`);
    md.appendMarkdown(`- Commit SHA: \`${matched.ref}\`\n`);

    if (inspection.tagsForSha.length > 0) {
      md.appendMarkdown(
        `- Matching tag(s): ${inspection.tagsForSha.map((t) => `\`${t}\``).join(', ')}\n`
      );
    } else if (inspection.reason === 'untagged-sha') {
      md.appendMarkdown(`- Matching tag(s): *none (untagged commit)*\n`);
    }

    if (inspection.status === 'up-to-date') {
      md.appendMarkdown(
        `- Release status: **Up to date**${inspection.latestTag ? ` (\`${inspection.latestTag}\`)` : ''}\n`
      );
    } else if (inspection.status === 'outdated' && inspection.latestTag) {
      const majorSuffix = inspection.isMajorUpgrade ? ' **(major update)**' : '';
      md.appendMarkdown(
        `- Release status: **Update available** — latest: \`${inspection.latestTag}\`${majorSuffix}`
      );
      if (inspection.latestSha) {
        md.appendMarkdown(` (\`${inspection.latestSha.slice(0, 12)}\`)`);
      }
      md.appendMarkdown(`\n`);

      if (inspection.isMajorUpgrade && inspection.latestInCurrentMajor) {
        const curParsed = inspection.bestTagForSha
          ? parseSemver(inspection.bestTagForSha)
          : null;
        const majorLabel = curParsed ? `v${curParsed.major}` : 'current major';
        md.appendMarkdown(
          `- Latest in ${majorLabel}: \`${inspection.latestInCurrentMajor}\`\n`
        );
      }

      if (inspection.latestUrl) {
        md.appendMarkdown(`- Release notes: [View ${inspection.latestTag}](${inspection.latestUrl})\n`);
      }
      md.appendMarkdown(
        `\nUse the **Upgrade to latest release** Quick Fix or CodeLens to update.`
      );
    } else if (inspection.reason === 'rate-limited') {
      md.appendMarkdown(
        `- Release status: **Unknown** (GitHub API rate limit reached; set a token or enable GitHub auth for higher limits).\n`
      );
    } else if (inspection.latestTag) {
      md.appendMarkdown(`- Latest release: \`${inspection.latestTag}\`\n`);
    } else {
      md.appendMarkdown(`- Release status: **Unknown**\n`);
    }

    return new vscode.Hover(md, range);
  }
}
