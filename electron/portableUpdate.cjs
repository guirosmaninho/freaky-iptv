const path = require('node:path');
const windowsPath = path.win32;

// Control characters and Windows wildcard/reserved characters never occur in
// a valid absolute file path. Spaces, accents, '&' or '%' are fine: the
// replacement script passes every path as a literal PowerShell string.
const UNSAFE_PATH_CHARACTERS = /[\u0000-\u001f"*?<>|]/;
const PORTABLE_EXECUTABLE_PATTERN = /^Freaky[ .-]IPTV-\d+\.\d+\.\d+-Portable-x64\.exe$/i;
const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);

function isSafeAbsoluteWindowsPath(filePath) {
  return typeof filePath === 'string' &&
    filePath.length <= 32_000 &&
    /^[A-Za-z]:\\/.test(filePath) &&
    !UNSAFE_PATH_CHARACTERS.test(filePath.slice(2));
}

function isSafePortableExecutablePath(filePath) {
  return isSafeAbsoluteWindowsPath(filePath) &&
    windowsPath.extname(filePath).toLowerCase() === '.exe' &&
    PORTABLE_EXECUTABLE_PATTERN.test(windowsPath.basename(filePath));
}

function assertSafePath(filePath, label, extension) {
  if (!isSafeAbsoluteWindowsPath(filePath)) {
    throw new TypeError(`${label} must be a safe absolute path.`);
  }
  if (extension && windowsPath.extname(filePath).toLowerCase() !== extension) {
    throw new TypeError(`${label} must use the ${extension} extension.`);
  }
  return windowsPath.resolve(filePath);
}

/** PowerShell treats the typographic single quotes as quote characters too. */
function powershellLiteral(value) {
  return `'${String(value).replace(/['\u2018\u2019\u201a\u201b]/g, quote => quote + quote)}'`;
}

function createPortableReplacementPlan({ executablePath, downloadedPath, pid, systemRoot = 'C:\\Windows' }) {
  const applicationPath = assertSafePath(executablePath, 'Portable executable', '.exe');
  const updatePath = assertSafePath(downloadedPath, 'Downloaded update');
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new TypeError('Process id must be a positive integer.');
  if (windowsPath.dirname(applicationPath) !== windowsPath.dirname(updatePath)) {
    throw new RangeError('Portable update files must be in the same directory.');
  }
  const windowsRoot = isSafeAbsoluteWindowsPath(systemRoot) ? systemRoot : 'C:\\Windows';

  const directory = windowsPath.dirname(applicationPath);
  const backupPath = windowsPath.join(directory, `.${windowsPath.basename(applicationPath)}.previous`);
  const scriptPath = windowsPath.join(directory, `.${windowsPath.basename(applicationPath)}.update-${pid}.ps1`);
  // .NET file APIs take literal paths: no wildcard or provider expansion.
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `$processId = ${pid}`,
    `$application = ${powershellLiteral(applicationPath)}`,
    `$update = ${powershellLiteral(updatePath)}`,
    `$backup = ${powershellLiteral(backupPath)}`,
    `$directory = ${powershellLiteral(directory)}`,
    '$deadline = (Get-Date).AddMinutes(2)',
    'while ((Get-Process -Id $processId -ErrorAction SilentlyContinue) -and ((Get-Date) -lt $deadline)) {',
    '  Start-Sleep -Milliseconds 500',
    '}',
    'try {',
    '  if ([System.IO.File]::Exists($backup)) { [System.IO.File]::Delete($backup) }',
    '  [System.IO.File]::Move($application, $backup)',
    '  try {',
    '    [System.IO.File]::Move($update, $application)',
    '  } catch {',
    '    [System.IO.File]::Move($backup, $application)',
    '    throw',
    '  }',
    '  $start = New-Object System.Diagnostics.ProcessStartInfo',
    '  $start.FileName = $application',
    '  $start.WorkingDirectory = $directory',
    '  $start.UseShellExecute = $false',
    '  [void][System.Diagnostics.Process]::Start($start)',
    '} catch {',
    '  try { [System.IO.File]::Delete($update) } catch { }',
    '  exit 1',
    '} finally {',
    '  try { [System.IO.File]::Delete($PSCommandPath) } catch { }',
    '}',
    'exit 0',
    ''
  ].join('\r\n');

  return {
    applicationPath,
    backupPath,
    scriptPath,
    script,
    // UTF-8 with a byte order mark: Windows PowerShell 5.1 otherwise reads
    // the script in the ANSI code page and corrupts non-ASCII paths.
    scriptBytes: Buffer.concat([UTF8_BOM, Buffer.from(script, 'utf8')]),
    command: windowsPath.join(windowsRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath]
  };
}

module.exports = {
  createPortableReplacementPlan,
  isSafePortableExecutablePath,
  powershellLiteral
};
