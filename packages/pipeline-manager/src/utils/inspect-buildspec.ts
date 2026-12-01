// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The runner stack's inspect build (runner-stack.json `InspectProject`): what
 * runs after CodeBuild clones a repository through a CodeConnections
 * connection, for Generate from Git. It collects EXACTLY what the pipeline
 * service's analyzer reads — the root, analyzed-directory and workflows
 * listings, the build/CI files among them ({@link REPOSITORY_BUILD_FILES}, the
 * analyzer's own list from api-core, so the two can't drift), and bytes per
 * language by file extension — bounded like a direct read (at most
 * {@link INSPECT_MAX_LISTING_ENTRIES} entries per listing, a file over
 * {@link INSPECT_MAX_READ_BYTES} skipped, the whole snapshot under
 * {@link INSPECT_MAX_REPLY_BYTES}), and writes it to the results bucket as
 * `<build uuid>.json` for the runner to read (the bucket expires it after a day).
 *
 * Symlinks are never followed and every path is resolved inside the clone, so a
 * repository can't make the build read a file outside it. Nothing is printed
 * but the counts: the snapshot is the repository owner's text.
 */

import {
  INSPECT_MAX_LISTING_ENTRIES, INSPECT_MAX_READ_BYTES, INSPECT_MAX_REPLY_BYTES,
} from '@pipeline-builder/api-core/pipeline-runners';
import { REPOSITORY_BUILD_FILES, REPOSITORY_MAX_WORKFLOWS, REPOSITORY_WORKFLOWS_DIR } from '@pipeline-builder/api-core/pipeline-source';

/** How many tracked files the language count looks at, at most. */
export const INSPECT_LANGUAGE_SCAN_FILES = 20_000;

/** File extension (or exact name) → language, as GitHub names them. */
export const INSPECT_LANGUAGES: Readonly<Record<string, string>> = {
  '.ts': 'TypeScript',
  '.tsx': 'TypeScript',
  '.mts': 'TypeScript',
  '.cts': 'TypeScript',
  '.js': 'JavaScript',
  '.jsx': 'JavaScript',
  '.mjs': 'JavaScript',
  '.cjs': 'JavaScript',
  '.py': 'Python',
  '.ipynb': 'Jupyter Notebook',
  '.go': 'Go',
  '.rs': 'Rust',
  '.java': 'Java',
  '.kt': 'Kotlin',
  '.kts': 'Kotlin',
  '.scala': 'Scala',
  '.groovy': 'Groovy',
  '.rb': 'Ruby',
  '.php': 'PHP',
  '.cs': 'C#',
  '.fs': 'F#',
  '.vb': 'Visual Basic .NET',
  '.swift': 'Swift',
  '.c': 'C',
  '.h': 'C',
  '.cpp': 'C++',
  '.cc': 'C++',
  '.hpp': 'C++',
  '.m': 'Objective-C',
  '.dart': 'Dart',
  '.ex': 'Elixir',
  '.exs': 'Elixir',
  '.erl': 'Erlang',
  '.clj': 'Clojure',
  '.hs': 'Haskell',
  '.lua': 'Lua',
  '.r': 'R',
  '.pl': 'Perl',
  '.sh': 'Shell',
  '.bash': 'Shell',
  '.ps1': 'PowerShell',
  '.tf': 'HCL',
  '.hcl': 'HCL',
  '.html': 'HTML',
  '.css': 'CSS',
  '.scss': 'SCSS',
  '.vue': 'Vue',
  '.svelte': 'Svelte',
  'Dockerfile': 'Dockerfile',
  'Makefile': 'Makefile',
};

/** The collector script (python3, present on the standard CodeBuild image). */
function collector(): string {
  return `import base64, json, os, re, subprocess, sys

BUILD_FILES = ${JSON.stringify(REPOSITORY_BUILD_FILES)}
WORKFLOWS_DIR = ${JSON.stringify(REPOSITORY_WORKFLOWS_DIR)}
MAX_WORKFLOWS = ${REPOSITORY_MAX_WORKFLOWS}
MAX_ENTRIES = ${INSPECT_MAX_LISTING_ENTRIES}
MAX_FILE = ${INSPECT_MAX_READ_BYTES}
MAX_TOTAL = ${INSPECT_MAX_REPLY_BYTES}
MAX_SCAN = ${INSPECT_LANGUAGE_SCAN_FILES}
LANGUAGES = json.loads(${JSON.stringify(JSON.stringify(INSPECT_LANGUAGES))})
NAME_OK = re.compile(r'^[^\\x00-\\x1f\\x7f?#\\\\]{1,255}$')
REF_OK = re.compile(r'^[^\\s\\x00-\\x1f\\x7f?#]{1,255}$')

root = os.path.realpath(os.environ.get('CODEBUILD_SRC_DIR', '.'))
sub = os.environ.get('INSPECT_SUBDIRECTORY', '').strip('/')

def inside(rel):
    path = os.path.realpath(os.path.join(root, rel)) if rel else root
    return path if path == root or path.startswith(root + os.sep) else None

def listing(rel):
    path = inside(rel)
    if path is None or not os.path.isdir(path):
        return None
    out = []
    for name in sorted(os.listdir(path)):
        full = os.path.join(path, name)
        if name == '.git' or not NAME_OK.match(name) or os.path.islink(full):
            continue
        out.append({'name': name, 'type': 'dir' if os.path.isdir(full) else 'file'})
        if len(out) >= MAX_ENTRIES:
            break
    return out

listings = {}
for d in ([sub, ''] if sub else ['']):
    entries = listing(d)
    if entries is not None:
        listings[d] = entries
if any(e['type'] == 'dir' and e['name'] == '.github' for e in listings.get('', [])):
    workflows = listing(WORKFLOWS_DIR)
    if workflows is not None:
        listings[WORKFLOWS_DIR] = workflows

files = {}
budget = MAX_TOTAL // 2
used = 0

def add(rel):
    global used
    path = inside(rel)
    if path is None or os.path.islink(os.path.join(root, rel)) or not os.path.isfile(path):
        return
    with open(path, 'rb') as f:
        data = f.read(MAX_FILE + 1)
    if len(data) > MAX_FILE:
        return
    encoded = base64.b64encode(data).decode('ascii')
    if used + len(encoded) > budget:
        return
    files[rel] = encoded
    used += len(encoded)

def join(d, name):
    return d + '/' + name if d else name

for d in ([sub, ''] if sub else ['']):
    names = {e['name'] for e in listings.get(d, []) if e['type'] == 'file'}
    for name in BUILD_FILES:
        if name in names:
            add(join(d, name))
workflow_files = [e['name'] for e in listings.get(WORKFLOWS_DIR, []) if e['type'] == 'file' and re.search(r'\\.ya?ml$', e['name'], re.I)]
for name in workflow_files[:MAX_WORKFLOWS]:
    add(join(WORKFLOWS_DIR, name))

languages = {}
try:
    tracked = subprocess.run(['git', '-C', root, 'ls-files', '-z'], capture_output=True, check=True).stdout.split(b'\\0')
except Exception:
    tracked = []
for raw in tracked[:MAX_SCAN]:
    if not raw:
        continue
    rel = raw.decode('utf-8', 'replace')
    language = LANGUAGES.get(os.path.basename(rel)) or LANGUAGES.get(os.path.splitext(rel)[1].lower())
    full = os.path.join(root, rel)
    if not language or os.path.islink(full) or not os.path.isfile(full):
        continue
    languages[language] = languages.get(language, 0) + os.path.getsize(full)
languages = dict(sorted(languages.items(), key=lambda kv: -kv[1])[:100])

branch = os.environ.get('INSPECT_BRANCH', '')
if not branch:
    try:
        head = subprocess.run(['git', '-C', root, 'rev-parse', '--abbrev-ref', 'HEAD'], capture_output=True, check=True, text=True).stdout.strip()
        branch = '' if head == 'HEAD' else head
    except Exception:
        branch = ''
branch = branch if branch and REF_OK.match(branch) and '..' not in branch else None

snapshot = {'branch': branch, 'listings': listings, 'files': files, 'languages': languages}
text = json.dumps(snapshot, separators=(',', ':'))
while len(text.encode('utf-8')) > MAX_TOTAL and files:
    files.pop(next(reversed(files)))
    text = json.dumps(snapshot, separators=(',', ':'))
sys.stdout.write(text)
sys.stderr.write('collected %d listings, %d files, %d languages\\n' % (len(listings), len(files), len(languages)))
`;
}

/** The inspect project's buildspec: write the collector, run it, upload the snapshot. */
export function inspectBuildspec(): string {
  const script = collector().split('\n').map((line) => (line ? `        ${line}` : '')).join('\n');
  return [
    'version: 0.2',
    'env:',
    '  shell: bash',
    'phases:',
    '  build:',
    '    commands:',
    '      - |',
    "        cat > /tmp/pb-collect.py <<'PB_COLLECT'",
    script.replace(/\s+$/, ''),
    '        PB_COLLECT',
    '      - python3 /tmp/pb-collect.py > /tmp/pb-snapshot.json',
    '      - aws s3 cp /tmp/pb-snapshot.json "s3://${INSPECT_RESULTS_BUCKET}/${CODEBUILD_BUILD_ID#*:}.json" --only-show-errors',
    '',
  ].join('\n');
}

/** What the raw template's inspect project runs until setup-runner fills in {@link inspectBuildspec}. */
export const INSPECT_BUILDSPEC_PLACEHOLDER = "version: 0.2\nphases:\n  build:\n    commands:\n      - echo 'Deploy this stack with pipeline-manager infra setup-runner, which fills in the inspect buildspec.' && exit 1\n";
