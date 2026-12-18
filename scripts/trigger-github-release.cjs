// Triggers the Release workflow for main. Pass --allow-replace to replace the
// assets of an existing release for the current version.
const { spawnSync } = require('node:child_process');

const allowReplace = process.argv.slice(2).includes('--allow-replace');
const branch = spawnSync('git', ['branch', '--show-current'], { encoding: 'utf8' });
if (branch.status !== 0 || !branch.stdout.trim()) throw new Error('Could not determine the current Git branch.');
if (branch.stdout.trim() !== 'main') throw new Error('Releases are built from main. Switch to main and push it first.');
const status = spawnSync('git', ['status', '--porcelain'], { encoding: 'utf8' });
if (status.status !== 0) throw new Error('Could not inspect the Git worktree.');
if (status.stdout.trim()) throw new Error('Commit or stash local changes before triggering a release.');
const local = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' });
const remote = spawnSync('git', ['ls-remote', 'origin', 'refs/heads/main'], { encoding: 'utf8' });
if (local.status !== 0 || remote.status !== 0 || !remote.stdout.startsWith(local.stdout.trim())) {
  throw new Error('Local main differs from origin/main. Push or pull before triggering a release.');
}

const auth = spawnSync('gh', ['auth', 'status'], { encoding: 'utf8', stdio: 'inherit' });
if (auth.status !== 0) throw new Error('Authenticate the GitHub CLI with `gh auth login` before running release:all.');

const trigger = spawnSync('gh', ['workflow', 'run', 'release.yml', '--ref', 'main', '-f', `allow_replace=${allowReplace}`], { encoding: 'utf8', stdio: 'inherit' });
if (trigger.status !== 0) process.exit(trigger.status || 1);
console.log('Release workflow triggered. Follow it with: gh run list --workflow release.yml --limit 1');
