import * as assert from 'assert';
import { isActionsFilePath, LocalUsesRef, parseUsesLines, RemoteUsesRef } from '../src/parser';

describe('parser', () => {
  describe('isActionsFilePath', () => {
    it('matches workflow yml/yaml and action.yml/yaml paths', () => {
      assert.strictEqual(isActionsFilePath('/repo/.github/workflows/ci.yml'), true);
      assert.strictEqual(isActionsFilePath('/repo/.github/workflows/release.yaml'), true);
      assert.strictEqual(isActionsFilePath('C:\\repo\\.github\\workflows\\build.yml'), true);
      assert.strictEqual(isActionsFilePath('/repo/action.yml'), true);
      assert.strictEqual(isActionsFilePath('/repo/actions/setup/action.yaml'), true);
    });

    it('rejects non-actions YAML files', () => {
      assert.strictEqual(isActionsFilePath('/repo/docker-compose.yml'), false);
      assert.strictEqual(isActionsFilePath('/repo/.github/dependabot.yml'), false);
      assert.strictEqual(isActionsFilePath('/repo/.github/workflows/nested/ci.yml'), false);
      assert.strictEqual(isActionsFilePath('/repo/my-action.yml'), false);
    });
  });

  describe('parseUsesLines', () => {
    it('parses all remote, subpath, reusable workflow, local, quoted, and commented forms', () => {
      const yaml = [
        'name: CI',
        'jobs:',
        '  call-remote:',
        '    uses: org/shared-ci/.github/workflows/lint.yml@v2',
        '  call-local:',
        '    uses: ./.github/workflows/reusable.yml',
        '  build:',
        '    steps:',
        '      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2',
        '      - name: Setup Node',
        "        uses: 'actions/setup-node@v4' # pinned soon",
        '      - uses: "github/codeql-action/init@v3"',
        '      - uses: ./actions/my-composite',
        '      - uses: docker://alpine:3.20',
        '      # - uses: actions/checkout@v3',
        '      - uses: actions/cache@${{ inputs.ref }}',
        '      - name: Script with fake uses',
        '        run: |',
        '          echo "uses: actions/fake@v1"',
        '          uses: actions/also-fake@v1',
        '      - uses: actions/upload-artifact@v4.4.0',
      ].join('\n');

      const refs = parseUsesLines(yaml);
      assert.strictEqual(refs.length, 7);

      // 0: Job-level remote reusable workflow
      const r0 = refs[0] as RemoteUsesRef;
      assert.strictEqual(r0.kind, 'remote');
      assert.strictEqual(r0.line, 3);
      assert.strictEqual(r0.owner, 'org');
      assert.strictEqual(r0.repo, 'shared-ci');
      assert.strictEqual(r0.subpath, '.github/workflows/lint.yml');
      assert.strictEqual(r0.ref, 'v2');
      assert.strictEqual(r0.refKind, 'tag-or-branch');
      assert.strictEqual(r0.isReusableWorkflow, true);

      // 1: Job-level local reusable workflow
      const r1 = refs[1] as LocalUsesRef;
      assert.strictEqual(r1.kind, 'local');
      assert.strictEqual(r1.line, 5);
      assert.strictEqual(r1.localPath, './.github/workflows/reusable.yml');
      assert.strictEqual(r1.isWorkflowFile, true);

      // 2: SHA-pinned with trailing comment
      const r2 = refs[2] as RemoteUsesRef;
      assert.strictEqual(r2.kind, 'remote');
      assert.strictEqual(r2.line, 8);
      assert.strictEqual(r2.owner, 'actions');
      assert.strictEqual(r2.repo, 'checkout');
      assert.strictEqual(r2.ref, '11bd71901bbe5b1630ceea73d27597364c9af683');
      assert.strictEqual(r2.refKind, 'sha');
      assert.strictEqual(r2.trailingComment, 'v4.2.2');
      assert.strictEqual(r2.quote, '');
      const line8 = yaml.split('\n')[8];
      assert.strictEqual(
        line8.slice(r2.refRange.startCol, r2.refRange.endCol),
        '11bd71901bbe5b1630ceea73d27597364c9af683'
      );
      assert.strictEqual(
        line8.slice(r2.tokenRange.startCol, r2.tokenRange.endCol),
        'actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683'
      );

      // 3: Single-quoted with trailing comment
      const r3 = refs[3] as RemoteUsesRef;
      assert.strictEqual(r3.kind, 'remote');
      assert.strictEqual(r3.line, 10);
      assert.strictEqual(r3.quote, "'");
      assert.strictEqual(r3.owner, 'actions');
      assert.strictEqual(r3.repo, 'setup-node');
      assert.strictEqual(r3.ref, 'v4');
      assert.strictEqual(r3.trailingComment, 'pinned soon');
      const line10 = yaml.split('\n')[10];
      assert.strictEqual(
        line10.slice(r3.tokenRange.startCol, r3.tokenRange.endCol),
        "'actions/setup-node@v4'"
      );
      assert.strictEqual(
        line10.slice(r3.valueRange.startCol, r3.valueRange.endCol),
        'actions/setup-node@v4'
      );
      assert.strictEqual(line10.slice(r3.refRange.startCol, r3.refRange.endCol), 'v4');

      // 4: Double-quoted subpath action
      const r4 = refs[4] as RemoteUsesRef;
      assert.strictEqual(r4.kind, 'remote');
      assert.strictEqual(r4.line, 11);
      assert.strictEqual(r4.quote, '"');
      assert.strictEqual(r4.owner, 'github');
      assert.strictEqual(r4.repo, 'codeql-action');
      assert.strictEqual(r4.subpath, 'init');
      assert.strictEqual(r4.ref, 'v3');
      assert.strictEqual(r4.isReusableWorkflow, false);

      // 5: Local composite action directory
      const r5 = refs[5] as LocalUsesRef;
      assert.strictEqual(r5.kind, 'local');
      assert.strictEqual(r5.line, 12);
      assert.strictEqual(r5.localPath, './actions/my-composite');
      assert.strictEqual(r5.isWorkflowFile, false);

      // 6: Entry after block scalar is still parsed properly
      const r6 = refs[6] as RemoteUsesRef;
      assert.strictEqual(r6.kind, 'remote');
      assert.strictEqual(r6.line, 20);
      assert.strictEqual(r6.owner, 'actions');
      assert.strictEqual(r6.repo, 'upload-artifact');
      assert.strictEqual(r6.ref, 'v4.4.0');
    });

    it('handles Windows CRLF line endings accurately', () => {
      const yaml = 'steps:\r\n  - uses: actions/checkout@v4 # tag\r\n';
      const refs = parseUsesLines(yaml);
      assert.strictEqual(refs.length, 1);
      const r = refs[0] as RemoteUsesRef;
      assert.strictEqual(r.line, 1);
      assert.strictEqual(r.ref, 'v4');
      assert.strictEqual(r.trailingComment, 'tag');
      assert.strictEqual(r.lineLength, '  - uses: actions/checkout@v4 # tag'.length);
    });
  });
});
