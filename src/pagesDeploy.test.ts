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
  const nodeBin = join(root, 'node-bin');
  const nvm = join(root, 'nvm directory');
  mkdirSync(source);
  mkdirSync(nodeBin);
  mkdirSync(nvm);
  const env = {
    ...process.env,
    PATH: `${dirname(process.execPath)}:${process.env.PATH}`,
    NVM_DIR: nvm,
    TEST_NODE_BIN: nodeBin,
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
  writeFileSync(join(source, '.nvmrc'), '22\n');
  writeFileSync(join(nvm, 'nvm.sh'), `nvm() {
  test "$#" -eq 1 && test "$1" = use || return 1
  if test -f nvm-fails; then echo "nvm use failed" >&2; return 1; fi
  export NVM_SELECTED="$(cat .nvmrc)"
  export PATH="$TEST_NODE_BIN:$PATH"
}
`);
  writeFileSync(join(nodeBin, 'npm'), `#!/bin/sh
set -eu
test "\${NVM_SELECTED-}" = "$(cat .nvmrc)"
if test "$1 $2" = "run preview:pages"; then echo "Preview uses Node $NVM_SELECTED"; exit 0; fi
case "$1 $2" in
  "run build") output=dist ;;
  "run build:pages") output=dist-pages ;;
  *) echo "Unexpected npm command: $*" >&2; exit 1 ;;
esac
if test -f build-fails || test -f "$output-fails"; then echo "Build failed: $output" >&2; exit 1; fi
mkdir -p "$output/ports" "$output/assets"
printf '%s rack page' "$output" > "$output/index.html"
printf '%s ports page' "$output" > "$output/ports/index.html"
printf 'new asset' > "$output/assets/new.js"
if ! test -f incomplete-build; then touch "$output/.nojekyll"; fi
`, { mode: 0o755 });
  function make(...args: string[]) {
    return spawnSync('make', [...args, `PAGES_WORKTREE=${pages}`], { cwd: source, env, encoding: 'utf8' });
  }
  return { source, pages, remote, nvm, git, make };
}

test('Node targets activate .nvmrc and stop on missing or failing nvm', (t) => {
  const f = fixture(t);
  const before = f.git(f.pages, 'rev-parse', 'HEAD');
  const build = f.make('build-pages');
  assert.equal(build.status, 0, build.stderr);
  assert.equal(readFileSync(join(f.source, 'dist-pages/index.html'), 'utf8'), 'dist-pages rack page');
  assert.equal(existsSync(join(f.source, 'dist')), false);
  const preview = f.make('preview-pages');
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /Preview uses Node 22/);

  writeFileSync(join(f.source, 'nvm-fails'), '');
  for (const command of ['build-pages', 'preview-pages', 'deploy']) {
    const result = f.make(command);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /nvm use failed/);
  }
  assert.equal(f.git(f.pages, 'rev-parse', 'HEAD'), before);
  rmSync(join(f.nvm, 'nvm.sh'));
  const missing = f.make('build-pages');
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /nvm not found/);
  assert.equal(f.make().status, 0);
  assert.equal(f.make('check-pages').status, 0);
  assert.equal(f.make('push').status, 0);
});

test('deploy builds local and Pages outputs, and only push publishes the Pages build', (t) => {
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
  assert.equal(existsSync(join(f.source, 'dist')), false);
  assert.equal(existsSync(join(f.source, 'dist-pages')), false);

  const deploy = f.make('deploy');
  assert.equal(deploy.status, 0, deploy.stderr);
  assert.equal(readFileSync(join(f.source, 'dist/index.html'), 'utf8'), 'dist rack page');
  assert.equal(readFileSync(join(f.source, 'dist/ports/index.html'), 'utf8'), 'dist ports page');
  assert.equal(readFileSync(join(f.source, 'dist-pages/index.html'), 'utf8'), 'dist-pages rack page');
  assert.equal(readFileSync(join(f.source, 'dist-pages/ports/index.html'), 'utf8'), 'dist-pages ports page');
  assert.equal(f.git(f.pages, 'ls-files'), '.nojekyll\nassets/new.js\nindex.html\nports/index.html');
  assert.equal(existsSync(join(f.pages, 'old.js')), false);
  assert.equal(readFileSync(join(f.pages, 'ports/index.html'), 'utf8'), 'dist-pages ports page');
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

test('either build failure preserves pages and push can be retried without rebuilding', (t) => {
  const f = fixture(t);
  const before = f.git(f.pages, 'rev-parse', 'HEAD');
  for (const marker of ['build-fails', 'dist-pages-fails', 'incomplete-build']) {
    writeFileSync(join(f.source, marker), '');
    const result = f.make('deploy');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, marker === 'incomplete-build' ? /incomplete build/ : /Build failed/);
    assert.equal(existsSync(join(f.source, 'dist/index.html')), marker !== 'build-fails');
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
