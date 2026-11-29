// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Guards the help corpus after the docs→help single-sourcing: every topic is
 * well-formed and renderable, ids are unique, and each GENERATED topic declares
 * the docs/*.md it came from (so the help↔docs link is explicit, not a silent
 * hand-copy). Regenerate with `npm run generate:help`.
 */
import { describe, it, expect, beforeAll } from '@jest/globals';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadHelpGroups, loadHelpTopics, type HelpTopic, type HelpTopicGroup } from '../src/lib/help';
import { HELP_TOPIC_BY_DOC } from '../src/lib/help/generated/doc-map';
import { at } from './helpers/at';

describe('help corpus', () => {
  // The corpus is a dynamic import (it is ~1 MB of generated source and must
  // not sit in the shared bundle), so every case loads it first. `loadHelpGroups`
  // memoizes, so this is one evaluation for the whole file.
  let HELP_TOPICS: HelpTopic[];
  let HELP_GROUPS: HelpTopicGroup[];
  beforeAll(async () => {
    [HELP_TOPICS, HELP_GROUPS] = await Promise.all([loadHelpTopics(), loadHelpGroups()]);
  });
  it('every topic is well-formed (id, title, icon, non-empty sections)', () => {
    for (const t of HELP_TOPICS) {
      expect(typeof t.id).toBe('string');
      expect(t.id.length).toBeGreaterThan(0);
      expect(t.title.length).toBeGreaterThan(0);
      expect(t.icon).toBeTruthy();
      expect(Array.isArray(t.sections)).toBe(true);
      expect(t.sections.length).toBeGreaterThan(0);
      // Every section has at least one content block.
      for (const s of t.sections) expect(s.blocks.length).toBeGreaterThan(0);
    }
  });

  it('topic ids are unique', () => {
    const ids = HELP_TOPICS.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('generated topics declare a docs/ source (the single source of truth)', () => {
    // The topics generated from docs carry `sourceDoc`; there must be several.
    const generated = HELP_TOPICS.filter((t) => t.sourceDoc);
    expect(generated.length).toBeGreaterThanOrEqual(10);
    for (const t of generated) expect(t.sourceDoc).toMatch(/^docs\/.+\.md$/);
  });

  it('every group topic is also in the flat list', () => {
    const flat = new Set(HELP_TOPICS.map((t) => t.id));
    for (const g of HELP_GROUPS) for (const t of g.topics) expect(flat.has(t.id)).toBe(true);
  });

  // DRIFT GUARD. A new doc under docs/ is invisible in the help center until the
  // generator's MANIFEST maps it AND `loadHelpGroups` puts it in a category — two
  // edits nothing else forces. This fails on the first of them that is missed, so
  // the answer is either "map it" or "add it to the exclusion list below, with a
  // reason". Sub-directory docs (plugins/, runbooks/) are out of scope by the
  // same decision recorded in the generator.
  const NOT_IN_HELP = new Set([
    'README.md',           // the docs index — a list of links to the topics below
    'content-index.md',    // the A–Z keyword index — likewise all links
    'testing.md',          // repo-contributor conventions (mocks, coverage ratchets)
    'permission-contract.md', // hand-maintained review artifact, paired with a test
  ]);

  it('every product doc under docs/ is a help topic (or explicitly excluded)', () => {
    const docs = readdirSync(join(__dirname, '..', '..', 'docs')).filter((f) => f.endsWith('.md'));
    const sourced = new Set(HELP_TOPICS.map((t) => t.sourceDoc?.replace(/^docs\//, '')).filter(Boolean));
    const unmapped = docs.filter((d) => !NOT_IN_HELP.has(d) && !sourced.has(d));
    expect(unmapped).toEqual([]);
  });

  /**
   * NAVIGABILITY, which the help-topic checks above do NOT cover.
   *
   * A doc can be a perfectly good help topic and still be unreachable by anyone
   * browsing the repository, and sub-directory docs (runbooks/, plugins/) are
   * outside the help corpus entirely — so for those, a link from an index IS
   * the only way in. Two were found orphaned this way:
   * `runbooks/postgres-scaling.md`, reachable only by listing the directory, and
   * `oncall-paging.md`, which had shipped the same day. A runbook nobody can
   * find is worse than a missing one, because the gap is invisible: the work
   * looks done.
   *
   * Three indexes count as an entrance — the docs hub, the A-Z keyword index,
   * and the root README — because each serves a different reader, and requiring
   * all three would make the test a style rule rather than a reachability one.
   */
  it('every doc under docs/ is linked from an index', () => {
    const root = join(__dirname, '..', '..');
    const indexes = ['docs/README.md', 'docs/content-index.md', 'README.md']
      .map((f) => readFileSync(join(root, f), 'utf8')).join('\n');
    const found: string[] = [];
    const walk = (dir: string, prefix: string) => {
      for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
        // `_layouts` / `_includes` are Jekyll plumbing, not reader-facing docs.
        if (e.isDirectory() && !e.name.startsWith('_')) walk(`${dir}/${e.name}`, `${prefix}${e.name}/`);
        else if (e.isFile() && e.name.endsWith('.md')) found.push(`${prefix}${e.name}`);
      }
    };
    walk('docs', '');
    // The indexes themselves are the entrances, not entries.
    const orphans = found
      .filter((d) => d !== 'README.md' && d !== 'content-index.md')
      // A link may be written relative to docs/ or from the repo root.
      .filter((d) => !indexes.includes(d) && !indexes.includes(`docs/${d}`))
      .sort();
    expect(orphans).toEqual([]);
  });

  /**
   * Every in-repo `#anchor` link resolves to a heading that exists.
   *
   * Nothing checked this, and the docs cross-link heavily: renaming a heading
   * silently broke every link to it, and the only way to notice was a reader
   * landing at the top of the page instead of the section. Found while renaming
   * `## Operator consoles (/grafana/, /kiali/)`, which two `content-index.md`
   * entries pointed at.
   *
   * The slug rule is GitHub's, which the Pages site uses: lower-case, strip
   * everything that is not a word character, space or hyphen, then replace EACH
   * space with a hyphen. Replacing each one — rather than collapsing runs — is
   * the whole subtlety, and getting it wrong made this test report 60 false
   * positives on its first run: `Teams: org & team hierarchy` drops the `&` and
   * leaves the spaces either side of it, so the slug is `teams-org--team-hierarchy`
   * with a DOUBLE hyphen. Where a dropped character has no space beside it the
   * run collapses naturally — `(/grafana/, /kiali/)` is `grafana-kiali`.
   */
  it('every in-repo #anchor link points at a heading that exists', () => {
    const root = join(__dirname, '..', '..');
    const docs = new Map<string, string>();
    const walk = (dir: string, prefix: string) => {
      for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
        if (e.isDirectory() && !e.name.startsWith('_')) walk(`${dir}/${e.name}`, `${prefix}${e.name}/`);
        else if (e.isFile() && e.name.endsWith('.md')) docs.set(`${prefix}${e.name}`, readFileSync(join(root, dir, e.name), 'utf8'));
      }
    };
    walk('docs', '');
    docs.set('../README.md', readFileSync(join(root, 'README.md'), 'utf8'));

    const slug = (heading: string) => heading
      .toLowerCase()
      .replace(/[^\w\s-]/g, '')
      .trim()
      .replace(/\s/g, '-');

    // Headings AND explicit HTML anchors. `aws-deployment.md` places
    // `<a id="ec2-cost"></a>` beside a table rather than making it a heading, so
    // a headings-only check reported six valid links as broken.
    const anchorsOf = (text: string) => new Set([
      ...[...text.matchAll(/^#{1,6}\s+(.+?)\s*$/gm)].map((m) => slug(at(m, 1))),
      ...[...text.matchAll(/<a\s+(?:id|name)=["']([^"']+)["']/g)].map((m) => at(m, 1).toLowerCase()),
    ]);

    const broken: string[] = [];
    for (const [file, text] of docs) {
      for (const m of text.matchAll(/\]\(([^)\s]*?)#([^)\s]+)\)/g)) {
        const target = at(m, 1, 'link target');
        const frag = at(m, 2, 'link fragment');
        // Only in-repo markdown targets: an external URL's fragment is not ours
        // to verify, and `#!`-style router links are not headings.
        if (/^https?:/.test(target) || (target !== '' && !target.endsWith('.md'))) continue;
        // Resolve relative to the LINKING file's directory, not to docs/ — a
        // link to `README.md` from `docs/plugins/language.md` means the plugin
        // catalog's own README, and resolving it at the root reported a false
        // break against the docs hub.
        const dir = file.includes('/') ? file.slice(0, file.lastIndexOf('/') + 1) : '';
        const key = target === ''
          ? file
          : (target.startsWith('docs/')
            ? target.slice('docs/'.length)
            : `${dir}${target.replace(/^\.\//, '')}`.replace(/[^/]+\/\.\.\//g, ''));
        const body = docs.get(key) ?? docs.get(`${key}`);
        if (!body) continue; // a missing FILE is a different test's business
        if (!anchorsOf(body).has(frag)) broken.push(`${file} -> ${target || file}#${frag}`);
      }
    }
    expect(broken.sort()).toEqual([]);
  });

  it('every generated topic is reachable from a category group', () => {
    const grouped = new Set(HELP_GROUPS.flatMap((g) => g.topics.map((t) => t.id)));
    const orphans = HELP_TOPICS.filter((t) => !grouped.has(t.id)).map((t) => t.id);
    expect(orphans).toEqual([]);
  });

  /**
   * FRESHNESS, as opposed to the shape checks above. Nothing re-runs
   * `generate:help` automatically, so a docs edit that skipped it shipped help
   * that disagreed with the product — the deploy topic went on telling operators
   * to use the dev password `SecurePassword123!` after the platform had started
   * refusing it as breached, because `docs/aws-deployment.md` was fixed and the
   * generated copy was not. A stale file is perfectly well-formed, so none of the
   * shape checks can see it.
   *
   * Compares the `SOURCE-SHA256` the generator stamps into each file against a
   * fresh hash of the doc it names — a string comparison, not a regeneration.
   * These live HERE rather than in a suite of their own on purpose: the frontend
   * jest run sits right at its parallel resource limit, and adding a 237th suite
   * reliably pushed unrelated render-heavy suites past their timeouts.
   */
  const GENERATED = join(__dirname, '..', 'src', 'lib', 'help', 'generated');
  const REPO = join(__dirname, '..', '..');

  /**
   * `doc-map.ts` is generated too, but it is an INDEX over the manifest rather
   * than a topic built from one doc, so it carries no per-doc stamp. It gets its
   * own drift guard below instead of a digest.
   */
  const NOT_A_TOPIC = new Set(['doc-map.ts']);
  const topicFiles = (): string[] =>
    readdirSync(GENERATED).filter((f) => f.endsWith('.ts') && !NOT_A_TOPIC.has(f));

  /** The two header lines the generator stamps: which doc, and its digest. */
  const stamped = (file: string): { doc: string; sha: string } => {
    const head = readFileSync(join(GENERATED, file), 'utf8').slice(0, 512);
    const doc = /^\/\/ GENERATED FROM (\S+) /m.exec(head)?.[1];
    const sha = /^\/\/ SOURCE-SHA256: ([0-9a-f]{64})$/m.exec(head)?.[1];
    if (!doc || !sha) throw new Error(`${file} has no generator stamp — run \`npm run generate:help\``);
    return { doc, sha };
  };

  it('every generated topic records the digest of the doc it came from', () => {
    // Guards the guard: a file written by an older generator carries no stamp
    // and would otherwise be silently exempt from the freshness check below.
    const files = topicFiles();
    expect(files.length).toBeGreaterThanOrEqual(10);
    for (const f of files) expect(() => stamped(f)).not.toThrow();
  });

  it('no generated topic is stale with respect to its source doc', () => {
    const stale = topicFiles().filter((f) => {
      const { doc, sha } = stamped(f);
      return createHash('sha256').update(readFileSync(join(REPO, doc))).digest('hex') !== sha;
    }).sort();
    expect({ stale, fix: 'npm run generate:help' }).toEqual({ stale: [], fix: 'npm run generate:help' });
  });

  /**
   * The doc -> topic index the Ask panel resolves citations through.
   *
   * A citation arrives as `{ id: 'authentication.md' }` and is looked up as
   * `docs/authentication.md`. If this index drifts from the topics — a doc
   * renamed, a topic added without regenerating — the citation silently falls
   * back to an external docs link instead of the in-app topic, which looks like
   * a styling choice rather than a bug. Both directions are checked.
   */
  it('indexes every topic that declares a source doc, and nothing else', () => {
    const fromTopics = new Map(
      HELP_TOPICS.filter((t) => t.sourceDoc).map((t) => [t.sourceDoc!, t.id]),
    );
    const fromIndex = new Map(
      Object.entries(HELP_TOPIC_BY_DOC).map(([doc, ref]) => [doc, ref.id]),
    );
    expect(Object.fromEntries(fromIndex)).toEqual(Object.fromEntries(fromTopics));
  });

  it('keys the index the way a citation is looked up', () => {
    // `docs/<source.id>`, where the agent sends the path RELATIVE TO docs/ —
    // so a sub-directory doc keys as `docs/runbooks/x.md`. The pattern allowed
    // no slash at all while runbooks were out of the corpus; now that the five
    // runbooks are topics, forbidding one would reject the very keys that make
    // an Ask citation resolve in-panel instead of linking out.
    //
    // Still strict about the shape, because the failure this guards is a key
    // that does not equal what the agent sends: a leading or doubled slash, a
    // missing `docs/` prefix, or a path deeper than the corpus walks.
    for (const key of Object.keys(HELP_TOPIC_BY_DOC)) {
      expect(key).toMatch(/^docs\/(?:[\w.-]+\/)?[\w.-]+\.md$/);
    }
  });
});
