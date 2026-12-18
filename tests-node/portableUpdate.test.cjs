const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  createPortableReplacementPlan,
  isSafePortableExecutablePath,
  powershellLiteral
} = require('../electron/portableUpdate.cjs');

test('creates a PowerShell replacement plan that only touches files beside the portable executable', () => {
  const executablePath = path.win32.join('C:', 'Apps', 'Freaky IPTV-1.0.1-Portable-x64.exe');
  const downloadedPath = path.win32.join('C:', 'Apps', '.Freaky IPTV-1.0.2-Portable-x64.exe.download');
  const plan = createPortableReplacementPlan({ executablePath, downloadedPath, pid: 4242, systemRoot: 'C:\\Windows' });

  assert.equal(plan.backupPath, path.win32.join('C:', 'Apps', '.Freaky IPTV-1.0.1-Portable-x64.exe.previous'));
  assert.equal(path.win32.dirname(plan.scriptPath), path.win32.dirname(executablePath));
  assert.equal(path.win32.extname(plan.scriptPath), '.ps1');
  assert.equal(plan.command, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.deepEqual(plan.args, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', plan.scriptPath]);
  assert.match(plan.script, /\$processId = 4242\r\n/);
  assert.match(plan.script, /Get-Process -Id \$processId/);
  assert.ok(plan.script.includes(`$application = 'C:\\Apps\\Freaky IPTV-1.0.1-Portable-x64.exe'`));
  assert.ok(plan.script.includes(`$backup = 'C:\\Apps\\.Freaky IPTV-1.0.1-Portable-x64.exe.previous'`));
  // Backup, replacement, restore on failure, relaunch and self-removal.
  const order = ['[System.IO.File]::Move($application, $backup)', '[System.IO.File]::Move($update, $application)',
    '[System.IO.File]::Move($backup, $application)', 'Process]::Start($start)', '[System.IO.File]::Delete($update)',
    '[System.IO.File]::Delete($PSCommandPath)'].map(step => plan.script.indexOf(step));
  assert.ok(order.every((index, position) => index > 0 && (position === 0 || index > order[position - 1])), String(order));
});

test('quotes non-ASCII and quote characters as literal PowerShell strings', () => {
  const directory = path.win32.join('C:', 'Users', 'João Silva', "O'Brien & Co ‘50%’", 'Downloads');
  const executablePath = path.win32.join(directory, 'Freaky IPTV-1.0.1-Portable-x64.exe');
  const plan = createPortableReplacementPlan({
    executablePath, downloadedPath: path.win32.join(directory, '.next.download'), pid: 7
  });
  assert.ok(plan.script.includes(`$directory = 'C:\\Users\\João Silva\\O''Brien & Co ‘‘50%’’\\Downloads'`));
  assert.equal(powershellLiteral("a'b"), "'a''b'");
  assert.deepEqual([...plan.scriptBytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.equal(plan.scriptBytes.subarray(3).toString('utf8'), plan.script);
  assert.ok(plan.scriptBytes.includes(Buffer.from('João', 'utf8')));
});

test('refuses portable updater paths outside the executable directory and invalid characters', () => {
  const executablePath = path.win32.join('C:', 'Apps', 'Freaky IPTV-1.0.1-Portable-x64.exe');

  assert.equal(isSafePortableExecutablePath(executablePath), true);
  assert.equal(isSafePortableExecutablePath(path.win32.join('C:', 'Apps', 'Freaky-IPTV-1.0.1-Portable-x64.exe')), true);
  assert.equal(isSafePortableExecutablePath(path.win32.join('C:', 'Program Files (x86)', 'Freaky IPTV-1.0.1-Portable-x64.exe')), true);
  assert.equal(isSafePortableExecutablePath(path.win32.join('C:', 'Apps', 'Freaky%IPTV.exe')), false);
  assert.equal(isSafePortableExecutablePath(path.win32.join('C:', 'Apps', 'other.exe')), false);
  assert.equal(isSafePortableExecutablePath('\\\\server\\share\\Freaky IPTV-1.0.1-Portable-x64.exe'), false);
  assert.equal(isSafePortableExecutablePath('C:\\Apps\\a"b\\Freaky IPTV-1.0.1-Portable-x64.exe'), false);
  assert.throws(
    () => createPortableReplacementPlan({ executablePath, downloadedPath: path.win32.join('C:', 'Other', 'update.exe'), pid: 4242 }),
    /same directory/i
  );
});

// PowerShell 7 parses the same script syntax; run it when available to catch
// quoting mistakes without a Windows machine.
const pwsh = spawnSync('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], { encoding: 'utf8' });
test('parses the generated script with PowerShell', { skip: pwsh.status !== 0 && 'pwsh is not installed' }, () => {
  const directory = 'C:\\Users\\João Silva\\O\'Brien ‘50%’';
  const plan = createPortableReplacementPlan({
    executablePath: `${directory}\\Freaky IPTV-1.0.1-Portable-x64.exe`, downloadedPath: `${directory}\\.next.download`, pid: 7
  });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-portable-'));
  try {
    const file = path.join(root, 'plan.ps1');
    fs.writeFileSync(file, plan.scriptBytes);
    const result = spawnSync('pwsh', ['-NoProfile', '-Command',
      `$errors = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('${file}', [ref]$null, [ref]$errors); $errors.Count`], { encoding: 'utf8' });
    assert.equal(result.stdout.trim(), '0', result.stderr);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
