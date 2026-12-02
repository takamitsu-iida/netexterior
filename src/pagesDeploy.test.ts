import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'netexterior-pages-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'source');
  const pages = join(root, 'pages worktree');
  const remote = join(root, 'remote.git');
  const bin = join(root, 'bin');
  mkdirSync(source);
  mkdirSync(bin);
  const env = {
    ...process.env,
    PATH: `${bin}:${dirname(process.execPath)}:${process.env.PATH}`,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Pages test',
    GIT_AUTHOR_EMAIL: 'pages@example.test',
    GIT_COMMITTER_NAME: 'Pages test',
    GIT_COMMITTER_EMAIL: 'pages@example.test',
  };
  function git(cwd: string, ...args: string[]) {
    const result = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  git(source, 'init');
  git(source, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  git(source, 'commit', '--allow-empty', '-m', 'Initial source');
  git(source, 'init', '--bare', remote);
  git(source, 'remote', 'add', 'origin', remote);
  git(source, 'worktree', 'add', '--detach', pages);
  git(pages, 'checkout', '--orphan', 'gh-pages');
  writeFileSync(join(pages, 'old.js'), 'obsolete asset');
  git(pages, 'add', '.');
  git(pages, 'commit', '-m', 'Initial pages');
  git(pages, 'push', 'origin', 'gh-pages');
  copyFileSync(new URL('../Makefile', import.meta.url), join(source, 'Makefile'));
  writeFileSync(join(bin, 'npm'), `#!/bin/sh
set -eu
test "$1 $2" = "run build:pages"
if test -f build-fails; then echo "Build failed" >&2; exit 1; fi
mkdir -p dist-pages/ports dist-pages/assets
printf 'rack page' > dist-pages/index.html
printf 'ports page' > dist-pages/ports/index.html
printf 'new asset' > dist-pages/assets/new.js
if ! test -f incomplete-build; then touch dist-pages/.nojekyll; fi
`, { mode: 0o755 });
  function make(...args: string[]) {
    return spawnSync('make', [...args, `PAGES_WORKTREE=${pages}`], { cwd: source, env, encoding: 'utf8' });
  }
  return { source, pages, remote, git, make };
}

test('make shows help; deploy prepares locally and only push publishes the build', (t) => {
  const f = fixture(t);
  const before = f.git(f.pages, 'rev-parse', 'HEAD');
  const help = f.make();
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /make deploy.*no push/);
  assert.match(help.stdout, /make push.*no build/);
  assert.equal(f.git(f.pages, 'rev-parse', 'HEAD'), before);
  assert.equal(f.git(f.remote, 'rev-parse', 'gh-pages'), before);
  assert.equal(existsSync(join(f.source, 'dist-pages')), false);
  const dryRun = f.make('-n', 'deploy');
  assert.equal(dryRun.status, 0, dryRun.stderr);
  assert.equal(f.git(f.pages, 'rev-parse', 'HEAD'), before);
  assert.equal(existsSync(join(f.source, 'dist-pages')), false);

  const deploy = f.make('deploy');
  assert.equal(deploy.status, 0, deploy.stderr);
  assert.equal(f.git(f.pages, 'ls-files'), '.nojekyll\nassets/new.js\nindex.html\nports/index.html');
  assert.equal(existsSync(join(f.pages, 'old.js')), false);
  assert.equal(readFileSync(join(f.pages, 'ports/index.html'), 'utf8'), 'ports page');
  assert.equal(f.git(f.pages, 'status', '--porcelain'), '');
  const prepared = f.git(f.pages, 'rev-parse', 'HEAD');
  assert.notEqual(prepared, before);
  assert.equal(f.git(f.remote, 'rev-parse', 'gh-pages'), before);
  assert.equal(f.git(f.source, 'symbolic-ref', '--short', 'HEAD'), 'main');

  const unchanged = f.make('deploy');
  assert.equal(unchanged.status, 0, unchanged.stderr);
  assert.match(unchanged.stdout, /No build changes/);
  assert.equal(f.git(f.pages, 'rev-parse', 'HEAD'), prepared);
  assert.equal(f.git(f.remote, 'rev-parse', 'gh-pages'), before);

  writeFileSync(join(f.source, 'build-fails'), '');
  const push = f.make('push');
  assert.equal(push.status, 0, push.stderr);
  assert.equal(f.git(f.pages, 'rev-parse', 'HEAD'), prepared);
  assert.equal(f.git(f.remote, 'rev-parse', 'gh-pages'), prepared);
});

test('deploy and push refuse dirty, untracked, ignored, or wrong-branch publishing worktrees', (t) => {
  const f = fixture(t);
  const before = f.git(f.pages, 'rev-parse', 'HEAD');
  for (const file of ['old.js', 'untracked.txt', 'ignored.txt']) {
    f.git(f.pages, 'config', 'core.excludesFile', join(f.source, 'test-ignore'));
    writeFileSync(join(f.source, 'test-ignore'), 'ignored.txt\n');
    writeFileSync(join(f.pages, file), 'keep my changes');
    for (const command of ['deploy', 'push']) {
      const result = f.make(command);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /local files or changes/);
    }
    assert.equal(readFileSync(join(f.pages, file), 'utf8'), 'keep my changes');
    assert.equal(existsSync(join(f.source, 'dist-pages')), false);
    if (file === 'old.js') writeFileSync(join(f.pages, file), 'obsolete asset');
    else rmSync(join(f.pages, file));
  }
  f.git(f.pages, 'checkout', '-b', 'not-pages');
  for (const command of ['deploy', 'push']) {
    const wrongBranch = f.make(command);
    assert.notEqual(wrongBranch.status, 0);
    assert.match(wrongBranch.stderr, /gh-pages worktree/);
  }
  assert.equal(f.git(f.pages, 'rev-parse', 'HEAD'), before);
});

test('build failure preserves pages and push can be retried without rebuilding or committing', (t) => {
  const f = fixture(t);
  const before = f.git(f.pages, 'rev-parse', 'HEAD');
  for (const marker of ['build-fails', 'incomplete-build']) {
    writeFileSync(join(f.source, marker), '');
    const result = f.make('deploy');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, marker === 'build-fails' ? /Build failed/ : /incomplete build/);
    assert.equal(f.git(f.pages, 'rev-parse', 'HEAD'), before);
    assert.equal(f.git(f.pages, 'status', '--porcelain'), '');
    rmSync(join(f.source, marker));
  }
  f.git(f.source, 'remote', 'set-url', '--push', 'origin', join(f.source, 'missing-remote'));
  const deploy = f.make('deploy');
  assert.equal(deploy.status, 0, deploy.stderr);
  writeFileSync(join(f.source, 'build-fails'), '');
  const failedPush = f.make('push');
  assert.notEqual(failedPush.status, 0);
  const pending = f.git(f.pages, 'rev-parse', 'HEAD');
  assert.notEqual(pending, before);
  assert.equal(f.git(f.remote, 'rev-parse', 'gh-pages'), before);
  f.git(f.source, 'remote', 'set-url', '--push', 'origin', f.remote);
  const retry = f.make('push');
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(f.git(f.pages, 'rev-parse', 'HEAD'), pending);
  assert.equal(f.git(f.remote, 'rev-parse', 'gh-pages'), pending);
});
