export interface LineRange {
  line: number;
  startCol: number;
  endCol: number;
}

export interface RemoteUsesRef {
  kind: 'remote';
  line: number;
  lineLength: number;
  rawValue: string;
  quote: '' | "'" | '"';
  /** Full spec before '@', e.g. 'actions/checkout' or 'org/repo/.github/workflows/ci.yml' */
  spec: string;
  owner: string;
  repo: string;
  subpath?: string;
  ref: string;
  refKind: 'sha' | 'tag-or-branch';
  isReusableWorkflow: boolean;
  /** Range of the full value token including quotes if quoted */
  tokenRange: LineRange;
  /** Range of the unquoted inner value */
  valueRange: LineRange;
  /** Range of the ref portion after '@' */
  refRange: LineRange;
  /** Trailing comment text (excluding '#'), trimmed, if present */
  trailingComment?: string;
  /** Column index of '#' if a trailing comment is present */
  commentStartCol?: number;
}

export interface LocalUsesRef {
  kind: 'local';
  line: number;
  lineLength: number;
  rawValue: string;
  quote: '' | "'" | '"';
  localPath: string;
  isWorkflowFile: boolean;
  tokenRange: LineRange;
  valueRange: LineRange;
  trailingComment?: string;
  commentStartCol?: number;
}

export type ParsedUsesRef = RemoteUsesRef | LocalUsesRef;

const FULL_SHA_REGEX = /^[0-9a-fA-F]{40}$/;
const SLUG_REGEX = /^[A-Za-z0-9._-]+$/;
const USES_LINE_REGEX = /^(\s*(?:-\s+)?)uses\s*:(.*)$/;
const BLOCK_SCALAR_HEADER_REGEX = /(?:^|:\s+|-\s+)[|>][+-]?\d*[+-]?\s*(?:#.*)?$/;

/**
 * Returns true if the given file path is a GitHub Actions workflow file
 * (`.github/workflows/*.yml|*.yaml`) or a composite/action definition
 * (`action.yml|action.yaml`).
 */
export function isActionsFilePath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/');
  if (/(?:^|\/)\.github\/workflows\/[^/]+\.ya?ml$/i.test(normalized)) {
    return true;
  }
  if (/(?:^|\/)action\.ya?ml$/i.test(normalized)) {
    return true;
  }
  return false;
}

export function isFullSha(ref: string): boolean {
  return FULL_SHA_REGEX.test(ref);
}

function getIndent(line: string): number {
  let i = 0;
  while (i < line.length && (line[i] === ' ' || line[i] === '\t')) {
    i++;
  }
  return i;
}

interface ExtractedValue {
  rawValue: string;
  quote: '' | "'" | '"';
  tokenStartCol: number;
  tokenEndCol: number;
  valueStartCol: number;
  valueEndCol: number;
  trailingComment?: string;
  commentStartCol?: number;
}

function extractYamlScalarValue(line: string, afterColonCol: number): ExtractedValue | null {
  let pos = afterColonCol;
  while (pos < line.length && (line[pos] === ' ' || line[pos] === '\t')) {
    pos++;
  }
  if (pos >= line.length || line[pos] === '#') {
    return null;
  }

  const firstChar = line[pos];
  if (firstChar === "'" || firstChar === '"') {
    const quote = firstChar;
    const tokenStartCol = pos;
    const valueStartCol = pos + 1;
    let i = pos + 1;
    let closed = false;
    while (i < line.length) {
      if (quote === "'") {
        if (line[i] === "'") {
          if (i + 1 < line.length && line[i + 1] === "'") {
            i += 2;
            continue;
          }
          closed = true;
          break;
        }
      } else {
        if (line[i] === '\\' && i + 1 < line.length) {
          i += 2;
          continue;
        }
        if (line[i] === '"') {
          closed = true;
          break;
        }
      }
      i++;
    }
    if (!closed) {
      return null;
    }
    const valueEndCol = i;
    const tokenEndCol = i + 1;
    const rawValue = line.slice(valueStartCol, valueEndCol).trim();

    // Parse optional trailing comment after closing quote
    let rest = tokenEndCol;
    while (rest < line.length && (line[rest] === ' ' || line[rest] === '\t')) {
      rest++;
    }
    let trailingComment: string | undefined;
    let commentStartCol: number | undefined;
    if (rest < line.length && line[rest] === '#') {
      commentStartCol = rest;
      trailingComment = line.slice(rest + 1).trim();
    } else if (rest < line.length) {
      // Unexpected trailing non-comment tokens
      return null;
    }

    return {
      rawValue,
      quote,
      tokenStartCol,
      tokenEndCol,
      valueStartCol,
      valueEndCol,
      trailingComment,
      commentStartCol,
    };
  }

  // Unquoted scalar: scan until whitespace + '#'
  const tokenStartCol = pos;
  let commentStartCol: number | undefined;
  for (let i = pos; i < line.length; i++) {
    if (line[i] === '#' && i > pos && (line[i - 1] === ' ' || line[i - 1] === '\t')) {
      commentStartCol = i;
      break;
    }
  }

  const rawSliceEnd = commentStartCol !== undefined ? commentStartCol : line.length;
  let tokenEndCol = rawSliceEnd;
  while (tokenEndCol > tokenStartCol && (line[tokenEndCol - 1] === ' ' || line[tokenEndCol - 1] === '\t')) {
    tokenEndCol--;
  }

  const rawValue = line.slice(tokenStartCol, tokenEndCol);
  if (!rawValue) {
    return null;
  }

  const trailingComment =
    commentStartCol !== undefined ? line.slice(commentStartCol + 1).trim() : undefined;

  return {
    rawValue,
    quote: '',
    tokenStartCol,
    tokenEndCol,
    valueStartCol: tokenStartCol,
    valueEndCol: tokenEndCol,
    trailingComment,
    commentStartCol,
  };
}

/**
 * Parses all actionable `uses:` references in a GitHub Actions YAML document.
 * Ignores `docker://` images, commented-out lines, YAML block scalars (e.g. `run: |`),
 * and dynamic `${{ ... }}` expressions.
 */
export function parseUsesLines(content: string): ParsedUsesRef[] {
  const lines = content.split(/\r?\n/);
  const results: ParsedUsesRef[] = [];

  let inBlockScalar = false;
  let blockScalarBaseIndent = -1;

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    const trimmed = line.trim();

    if (inBlockScalar) {
      if (trimmed.length === 0) {
        continue;
      }
      const indent = getIndent(line);
      if (indent > blockScalarBaseIndent) {
        continue;
      }
      inBlockScalar = false;
      blockScalarBaseIndent = -1;
    }

    if (trimmed.length === 0 || trimmed.startsWith('#')) {
      continue;
    }

    // Detect entry into a YAML block scalar (e.g. `run: |`)
    if (BLOCK_SCALAR_HEADER_REGEX.test(line)) {
      inBlockScalar = true;
      blockScalarBaseIndent = getIndent(line);
      continue;
    }

    const match = USES_LINE_REGEX.exec(line);
    if (!match) {
      continue;
    }

    const colonIdx = line.indexOf(':', match[1].length);
    if (colonIdx === -1) {
      continue;
    }

    const extracted = extractYamlScalarValue(line, colonIdx + 1);
    if (!extracted || !extracted.rawValue) {
      continue;
    }

    const { rawValue, quote, tokenStartCol, tokenEndCol, valueStartCol, valueEndCol, trailingComment, commentStartCol } =
      extracted;

    // Ignore docker:// references and dynamic expressions
    if (/^docker:\/\//i.test(rawValue)) {
      continue;
    }
    if (rawValue.includes('${{')) {
      continue;
    }

    const tokenRange: LineRange = { line: lineIdx, startCol: tokenStartCol, endCol: tokenEndCol };
    const valueRange: LineRange = { line: lineIdx, startCol: valueStartCol, endCol: valueEndCol };

    // Local reference: `./...`
    if (rawValue.startsWith('./') || rawValue === '.') {
      const isWorkflowFile = /\.ya?ml$/i.test(rawValue);
      results.push({
        kind: 'local',
        line: lineIdx,
        lineLength: line.length,
        rawValue,
        quote,
        localPath: rawValue,
        isWorkflowFile,
        tokenRange,
        valueRange,
        trailingComment,
        commentStartCol,
      });
      continue;
    }

    // Remote reference: `owner/repo[@ref]` or `owner/repo/sub/path@ref`
    const atIndex = rawValue.lastIndexOf('@');
    if (atIndex <= 0 || atIndex === rawValue.length - 1) {
      continue;
    }

    const spec = rawValue.slice(0, atIndex);
    const ref = rawValue.slice(atIndex + 1);
    if (!ref || /\s/.test(spec) || /\s/.test(ref)) {
      continue;
    }

    const segments = spec.split('/');
    if (segments.length < 2) {
      continue;
    }

    const [owner, repo, ...rest] = segments;
    if (!owner || !repo || !SLUG_REGEX.test(owner) || !SLUG_REGEX.test(repo)) {
      continue;
    }

    const subpath = rest.length > 0 ? rest.join('/') : undefined;
    const isReusableWorkflow = Boolean(
      subpath && /^\.github\/workflows\/[^/]+\.ya?ml$/i.test(subpath)
    );

    const refStartCol = valueStartCol + atIndex + 1;
    const refEndCol = valueStartCol + rawValue.length;

    results.push({
      kind: 'remote',
      line: lineIdx,
      lineLength: line.length,
      rawValue,
      quote,
      spec,
      owner,
      repo,
      subpath,
      ref,
      refKind: isFullSha(ref) ? 'sha' : 'tag-or-branch',
      isReusableWorkflow,
      tokenRange,
      valueRange,
      refRange: { line: lineIdx, startCol: refStartCol, endCol: refEndCol },
      trailingComment,
      commentStartCol,
    });
  }

  return results;
}
