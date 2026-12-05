# Workbench starter for native Windows: sets up Claude Code, Node and the workbench with one command.
#
#   & ([scriptblock]::Create((irm https://raw.githubusercontent.com/AbdoTaha15/claude-code-workbench/main/bootstrap/bootstrap.ps1))) `
#     [-Profile <git-url[#ref]|folder|file.json>] [-NodeManager fnm|nvm] [-Yes] [-DryRun] [-Console] [-Ref <git ref>]
#
# Steps: prerequisites, Claude Code, Node through a version manager, sign-in, fetch the code, hand over to
# `workbench-profile apply`. Each step prints one `==>` line on stderr.
# Exit codes: 0 done; 1 a step failed; 2 usage error; 3 a console is needed (re-run with -Yes or in a console).
# Run as a file, the script exits with that code. Run as a script block (above), `exit` would close the window, so
# it sets $LASTEXITCODE and returns instead; from another program, add `; exit $LASTEXITCODE`.
# -DryRun changes nothing: it fetches into a temp folder (removed at the end) and shows the plan.
# Works in Windows PowerShell 5.1 and PowerShell 7. It never relies on $PSScriptRoot.
# With WB_BOOTSTRAP_KEEP_PATH=1 the session PATH is not refreshed from the registry at the start, so tests can hide
# the machine's tools.

param(
  [Alias('Profile')][string]$ProfileSource = '',
  [string]$NodeManager = 'fnm',
  [switch]$Yes,
  [switch]$DryRun,
  [switch]$Console,
  [string]$Ref = 'main'
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$WbRepoUrl = 'https://github.com/AbdoTaha15/claude-code-workbench.git'
$WbMinClaude = '2.1.334'
$WbUsage = 'usage: bootstrap.ps1 [-Profile <git-url[#ref]|folder|file.json>] [-NodeManager fnm|nvm] [-Yes] [-DryRun] [-Console] [-Ref <git ref>]'
# Run state. A hashtable, not $script: variables, which would land in the global scope when run as a script block.
$WB = @{ Exit = 0; Tmp = $null; Extra = @($args) }

# Functions that install things return nothing and are called as statements, so the tools' output reaches the
# console. Functions that return a value never run an installer.

function Write-Step([string]$Message) { [Console]::Error.WriteLine("==> $Message") }

function Stop-Bootstrap([string]$Message, [int]$Code = 1) {
  [Console]::Error.WriteLine("bootstrap: $Message")
  $WB.Exit = $Code
  throw 'workbench-bootstrap-stop'
}

function Get-CommandPath([string]$Name) {
  $c = Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($c) { return $c.Path }
  return $null
}

# The process value, else the user value, else the machine value (a variable set by an installer after this
# session started is only in the registry).
function Get-EnvValue([string]$Name) {
  foreach ($scope in 'Process', 'User', 'Machine') {
    $v = [Environment]::GetEnvironmentVariable($Name, $scope)
    if ($v) { return $v }
  }
  return $null
}

function Test-LiteralPath([string]$Path, [string]$Type = 'Any') {
  if (-not $Path) { return $false }
  try { return [bool](Test-Path -LiteralPath $Path -PathType $Type) } catch { return $false }
}

function Test-SamePath([string]$A, [string]$B) {
  return ($A.TrimEnd('\') -ieq $B.TrimEnd('\'))
}

# True when there is a console to ask on: an interactive session whose input is not redirected.
function Test-Console {
  try { return ([Environment]::UserInteractive -and -not [Console]::IsInputRedirected) } catch { return $false }
}

function Read-YesNo([string]$Question) {
  $ans = Read-Host "$Question [y/N]"
  return ($ans -match '^(y|yes)$')
}

# After an install: the machine and user PATH from the registry, then this session's own entries, without repeats.
function Update-SessionPath {
  $parts = @()
  foreach ($scope in 'Machine', 'User') {
    $v = [Environment]::GetEnvironmentVariable('Path', $scope)
    if ($v) { $parts += $v -split ';' }
  }
  if ($env:Path) { $parts += $env:Path -split ';' }
  $seen = @{}
  $keep = New-Object System.Collections.Generic.List[string]
  foreach ($p in $parts) {
    if (-not $p) { continue }
    $k = $p.TrimEnd('\').ToLowerInvariant()
    if (-not $seen.ContainsKey($k)) {
      $seen[$k] = $true
      $keep.Add($p)
    }
  }
  $env:Path = $keep -join ';'
}

function Install-WingetPackage([string]$Id, [string]$Name) {
  $winget = Get-CommandPath 'winget'
  if (-not $winget) {
    Stop-Bootstrap "winget is missing, so $Name cannot be installed: install App Installer from the Microsoft Store, then run this again"
  }
  $a = @('install', '--id', $Id, '-e')
  # winget asks to accept the source and package agreements on first use; -Yes means do not ask.
  if ($WB.Yes) { $a += @('--accept-source-agreements', '--accept-package-agreements') }
  & $winget @a
  if ($LASTEXITCODE -ne 0) { Stop-Bootstrap "${Name}: winget $($a -join ' ') failed (exit code $LASTEXITCODE)" }
}

# Sets $WB.GitExe; in a dry run with git missing, leaves it empty.
function Assert-Prerequisite {
  $WB.GitExe = Get-CommandPath 'git'
  if ($WB.GitExe) {
    Write-Step 'Prerequisites: git found'
    return
  }
  if ($WB.Dry) {
    if (Get-CommandPath 'winget') {
      Write-Step 'Prerequisites: git missing; would install Git for Windows with winget'
    } else {
      Write-Step 'Prerequisites: git missing; would install Git for Windows with winget, which is missing too (install App Installer from the Microsoft Store)'
    }
    return
  }
  Install-WingetPackage 'Git.Git' 'Git for Windows'
  Update-SessionPath
  $WB.GitExe = Get-CommandPath 'git'
  if (-not $WB.GitExe) { Stop-Bootstrap 'Git: installed, but git is not on PATH; open a new terminal and run this again' }
  Write-Step 'Prerequisites: installed Git for Windows'
}

function Get-ClaudeVersion([string]$Claude) {
  $ErrorActionPreference = 'Continue'
  $out = (& $Claude --version 2>$null) | Out-String
  if ($LASTEXITCODE -ne 0) { return $null }
  if ($out -match '(\d+\.\d+\.\d+)') { return $Matches[1] }
  return $null
}

# Installs Claude Code if missing, else updates it; then checks the version floor. Sets $WB.Claude, and in a dry run
# $WB.ClaudeNeed when something would be installed or updated to meet the floor.
function Initialize-Claude {
  $WB.ClaudeNeed = $null
  $WB.Claude = Get-CommandPath 'claude'
  if (-not $WB.Claude) {
    if ($WB.Dry) {
      Write-Step 'Claude Code: missing; would install Claude Code with the official installer'
      $WB.ClaudeNeed = 'install Claude Code'
      return
    }
    # A child PowerShell runs `irm https://claude.ai/install.ps1 | iex`, so an `exit` in the installer ends only it.
    $ps = (Get-Process -Id $PID).Path
    & $ps -NoProfile -Command '[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12; irm https://claude.ai/install.ps1 | iex'
    if ($LASTEXITCODE -ne 0) { Stop-Bootstrap 'Claude Code: the installer from https://claude.ai/install.ps1 failed' }
    Update-SessionPath
    $bin = Join-Path $env:USERPROFILE '.local\bin' # where the official installer puts claude
    if (-not (Get-CommandPath 'claude') -and (Test-LiteralPath (Join-Path $bin 'claude.exe') 'Leaf')) {
      $env:Path = "$bin;$env:Path"
    }
    $WB.Claude = Get-CommandPath 'claude'
    if (-not $WB.Claude) { Stop-Bootstrap 'Claude Code: installed, but claude is not on PATH; open a new terminal and run this again' }
    $did = 'installed'
  } elseif ($WB.Dry) {
    $did = 'found (dry run: not updated)'
  } else {
    & $WB.Claude update
    if ($LASTEXITCODE -eq 0) { $did = 'updated' } else { $did = 'claude update failed; kept the installed version' }
  }
  $ver = Get-ClaudeVersion $WB.Claude
  if (-not $ver) { Stop-Bootstrap 'Claude Code: could not read claude --version' }
  if ([version]$ver -lt [version]$WbMinClaude) {
    if ($WB.Dry) {
      $WB.ClaudeNeed = 'update Claude Code'
      Write-Step "Claude Code ${ver}: older than $WbMinClaude; would update Claude Code"
      return
    }
    Stop-Bootstrap "Claude Code $ver is older than $WbMinClaude, which the workbench needs; run claude update"
  }
  Write-Step "Claude Code ${ver}: $did"
}

function Get-FnmPath {
  $c = Get-CommandPath 'fnm'
  if ($c) { return $c }
  if ($env:LOCALAPPDATA) {
    # Where winget puts portable packages; the user PATH entry for it may not be in this session yet.
    $links = Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Links\fnm.exe'
    if (Test-LiteralPath $links 'Leaf') { return $links }
    $pkgs = Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Packages'
    if (Test-LiteralPath $pkgs 'Container') {
      foreach ($d in @(Get-ChildItem -LiteralPath $pkgs -Directory -Filter 'Schniz.fnm_*' -ErrorAction SilentlyContinue)) {
        $p = Join-Path $d.FullName 'fnm.exe'
        if (Test-LiteralPath $p 'Leaf') { return $p }
      }
    }
  }
  return $null
}

# nvm-windows: NVM_HOME holds nvm.exe; NVM_SYMLINK is the folder that points at the Node in use.
function Get-NvmExe {
  $h = Get-EnvValue 'NVM_HOME'
  if ($h) {
    $p = Join-Path $h 'nvm.exe'
    if (Test-LiteralPath $p 'Leaf') { return $p }
  }
  return $null
}

function Get-FnmDefaultDir {
  $dir = $env:FNM_DIR
  if (-not $dir) { $dir = Join-Path $env:APPDATA 'fnm' }
  return (Join-Path $dir 'aliases\default')
}

function Get-NodeManagerName([string]$Nm) {
  if ($Nm -eq 'nvm') { return 'nvm-windows' }
  return $Nm
}

$WbFnmLine = 'if (Get-Command fnm -ErrorAction SilentlyContinue) { fnm env --use-on-cd --shell powershell | Out-String | Invoke-Expression }'

# Reads a text file whose encoding is told by its BOM (UTF-16 or UTF-8), else taken as UTF-8.
# Returns @{ Text; Encoding }, the encoding without a BOM, for appending in kind.
function Read-TextFile([string]$Path) {
  $b = [IO.File]::ReadAllBytes($Path)
  $enc = New-Object System.Text.UTF8Encoding($false)
  $skip = 0
  if ($b.Length -ge 2 -and $b[0] -eq 0xFF -and $b[1] -eq 0xFE) {
    $enc = New-Object System.Text.UnicodeEncoding($false, $false)
    $skip = 2
  } elseif ($b.Length -ge 2 -and $b[0] -eq 0xFE -and $b[1] -eq 0xFF) {
    $enc = New-Object System.Text.UnicodeEncoding($true, $false)
    $skip = 2
  } elseif ($b.Length -ge 3 -and $b[0] -eq 0xEF -and $b[1] -eq 0xBB -and $b[2] -eq 0xBF) {
    $skip = 3
  }
  return @{ Text = $enc.GetString($b, $skip, $b.Length - $skip); Encoding = $enc }
}

# Appends fnm's line to a profile, creating it if missing. Keeps the content, encoding and line endings; starts on a
# new line only if the file doesn't end with one.
function Add-ProfileText([string]$Path) {
  [IO.Directory]::CreateDirectory((Split-Path -Parent $Path)) | Out-Null
  $enc = New-Object System.Text.UTF8Encoding($false)
  $nl = "`r`n"
  $lead = ''
  if (Test-LiteralPath $Path 'Leaf') {
    $f = Read-TextFile $Path
    $enc = $f.Encoding
    if (-not $f.Text.Contains("`r`n") -and $f.Text.Contains("`n")) { $nl = "`n" }
    if ($f.Text.Length -gt 0 -and -not $f.Text.EndsWith("`n")) { $lead = $nl }
  }
  [IO.File]::AppendAllText($Path, "$lead# fnm (added by the workbench bootstrap)$nl$WbFnmLine$nl", $enc)
}

function Test-ClientWindows {
  $k = Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -ErrorAction SilentlyContinue
  return ($k -and ($k.PSObject.Properties.Name -contains 'InstallationType') -and $k.InstallationType -eq 'Client')
}

# The execution policy a new window of the PowerShell at $Exe gets: asked of a fresh process, without this run's own
# -ExecutionPolicy, which reaches child processes through PSExecutionPolicyPreference.
function Get-NewShellExecutionPolicy([string]$Exe) {
  $saved = $env:PSExecutionPolicyPreference
  $ErrorActionPreference = 'Continue'
  $out = ''
  try {
    $env:PSExecutionPolicyPreference = $null
    $out = (& $Exe -NoProfile -NonInteractive -Command 'Get-ExecutionPolicy' 2>$null) | Out-String
  } finally {
    $env:PSExecutionPolicyPreference = $saved
  }
  if ($LASTEXITCODE -ne 0 -or -not $out.Trim()) { return 'Unknown' }
  return $out.Trim()
}

# The CurrentUserAllHosts profile folders of Windows PowerShell 5.1 and PowerShell 7, each with the program whose
# execution policy decides whether it loads. MyDocuments follows a OneDrive-redirected Documents folder.
function Get-PowerShellProfileTargets {
  $docs = [Environment]::GetFolderPath('MyDocuments')
  if (-not $docs) { return }
  @{ Dir = (Join-Path $docs 'WindowsPowerShell'); Exe = (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') }
  @{ Dir = (Join-Path $docs 'PowerShell'); Exe = (Get-CommandPath 'pwsh') }
}

# Adds fnm's documented PowerShell line to each profile.ps1, unless a profile of that PowerShell already mentions fnm,
# or its execution policy would stop the profile loading (then it prints the line to add by hand).
function Add-FnmProfileLine([object[]]$Targets) {
  foreach ($t in $Targets) {
    $file = Join-Path $t.Dir 'profile.ps1'
    $mention = $null
    foreach ($f in @($file, (Join-Path $t.Dir 'Microsoft.PowerShell_profile.ps1'))) {
      if ((Test-LiteralPath $f 'Leaf') -and ((Read-TextFile $f).Text -cmatch 'fnm')) {
        $mention = $f
        break
      }
    }
    if ($mention) {
      Write-Step "Shell setup: $mention already mentions fnm"
      continue
    }
    $policy = 'RemoteSigned' # PowerShell 7's default on Windows, when it isn't installed yet
    if ($t.Exe) { $policy = Get-NewShellExecutionPolicy $t.Exe }
    if ($policy -eq 'Restricted' -or $policy -eq 'AllSigned' -or $policy -eq 'Unknown' -or
      ($policy -eq 'Undefined' -and (Test-ClientWindows))) {
      Write-Step "Shell setup: the execution policy ($policy) stops PowerShell loading $file, so it was not changed; to use fnm there, allow scripts (Set-ExecutionPolicy -Scope CurrentUser RemoteSigned) and add this line to it: $WbFnmLine"
      continue
    }
    if ($WB.Dry) {
      Write-Step "Shell setup: would add fnm's shell line to $file"
      continue
    }
    Add-ProfileText $file
    Write-Step "Shell setup: added fnm to $file"
  }
}

# Returns fnm, nvm or none. fnm wins when both are installed; nvm-windows is left alone.
function Find-NodeManager {
  $f = Get-FnmPath
  if ($f) {
    Write-Step "Node manager: fnm ($f)"
    return 'fnm'
  }
  $n = Get-NvmExe
  if ($n) {
    Write-Step "Node manager: nvm-windows ($n)"
    return 'nvm'
  }
  Write-Step 'Node manager: none found'
  return 'none'
}

# Sets $WB.Nm to the manager in use, installing the one named by -NodeManager when none is found.
# In a dry run, leaves it 'none' when it would install one.
function Initialize-NodeManager {
  $want = $WB.WantNm
  $WB.Nm = Find-NodeManager
  if ($WB.Nm -ne 'none') { return }
  if ($WB.Dry) {
    Write-Step "Node manager: would install $(Get-NodeManagerName $want) with winget, then the Node LTS"
    if ($want -eq 'fnm') { Add-FnmProfileLine @(Get-PowerShellProfileTargets) }
    return
  }
  if ($want -eq 'fnm') {
    Install-WingetPackage 'Schniz.fnm' 'fnm'
  } else {
    Install-WingetPackage 'CoreyButler.NVMforWindows' 'nvm-windows'
    foreach ($n in 'NVM_HOME', 'NVM_SYMLINK') { Set-Item -Path "Env:$n" -Value (Get-EnvValue $n) }
  }
  Update-SessionPath
  $WB.Nm = Find-NodeManager
  if ($WB.Nm -ne $want) { Stop-Bootstrap "Node manager: $(Get-NodeManagerName $want) was installed but cannot be found" }
  Write-Step "Node manager: installed $(Get-NodeManagerName $want)"
  if ($want -eq 'fnm') { Add-FnmProfileLine @(Get-PowerShellProfileTargets) }
}

# Runs node through the manager, so it works in a fresh session where the manager's setup hasn't loaded.
function Invoke-Node([string[]]$Arguments, [switch]$Quiet) {
  if ($WB.Nm -eq 'fnm') {
    $exe = Get-FnmPath
    if (-not $exe) { Stop-Bootstrap 'Node: fnm not found' }
    $pre = @('exec', '--using=default', 'node')
  } elseif ($WB.Nm -eq 'nvm') {
    $link = Get-EnvValue 'NVM_SYMLINK'
    if (-not $link) { Stop-Bootstrap 'Node: NVM_SYMLINK is not set; reinstall nvm-windows' }
    $exe = Join-Path $link 'node.exe'
    $pre = @()
  } else {
    Stop-Bootstrap 'Node: no version manager found'
  }
  if ($Quiet) {
    $ErrorActionPreference = 'Continue'
    & $exe @pre @Arguments 2>$null
  } else {
    & $exe @pre @Arguments
  }
}

# Returns the major version of the manager's default Node, or 0 when there is none.
function Get-NodeDefaultMajor {
  if ($WB.Nm -eq 'nvm') {
    $link = Get-EnvValue 'NVM_SYMLINK'
    if (-not $link -or -not (Test-LiteralPath (Join-Path $link 'node.exe') 'Leaf')) {
      Write-Step 'Node: no default version'
      return 0
    }
  }
  $out = (Invoke-Node @('--version') -Quiet) | Out-String
  if ($LASTEXITCODE -eq 0 -and $out -match 'v(\d+)\.\d+\.\d+') {
    Write-Step "Node: default is $($Matches[0])"
    return [int]$Matches[1]
  }
  Write-Step 'Node: no default version'
  return 0
}

# Keeps a default Node of 20 or newer; otherwise installs the LTS and makes it the default (asking first unless
# -Yes). Sets $WB.NodeMajor; in a dry run, leaves it 0 when it would install.
function Initialize-Node {
  $WB.NodeMajor = 0
  $major = Get-NodeDefaultMajor
  if ($major -ge 20) {
    $WB.NodeMajor = $major
    Write-Step "Node $major ($($WB.Nm) default): kept"
    return
  }
  if ($WB.Dry) {
    Write-Step "Node: no default of 20 or newer; would install the Node LTS with $($WB.Nm)"
    return
  }
  if (-not $WB.Yes) {
    if (-not (Read-YesNo "Node 20 or newer is needed. Install the current Node LTS with $($WB.Nm) and make it the default?")) {
      Stop-Bootstrap 'Node: 20 or newer is needed and was not installed'
    }
  }
  if ($WB.Nm -eq 'fnm') {
    $exe = Get-FnmPath
    $steps = @(@('install', '--lts'), @('default', 'lts-latest'))
  } else {
    $exe = Get-NvmExe
    $steps = @(@('install', 'lts'), @('use', 'lts'))
  }
  foreach ($s in $steps) {
    & $exe @s
    if ($LASTEXITCODE -ne 0) { Stop-Bootstrap "Node: installing the LTS with $($WB.Nm) failed ($($WB.Nm) $($s -join ' '))" }
  }
  $major = Get-NodeDefaultMajor
  if ($major -lt 20) { Stop-Bootstrap 'Node: the default is still not 20 or newer after installing the LTS' }
  $WB.NodeMajor = $major
  Write-Step "Node $major ($($WB.Nm) default): installed the LTS"
}

# True when the ;-separated $PathValue has $Dir, comparing each entry with its %VARS% expanded, case-insensitively and
# ignoring a trailing \.
function Test-PathHas([string]$PathValue, [string]$Dir) {
  foreach ($p in @($PathValue -split ';')) {
    if ($p -and (Test-SamePath ([Environment]::ExpandEnvironmentVariables($p)) $Dir)) { return $true }
  }
  return $false
}

# The Path value of a registry key as stored, with %VARS% left unexpanded; '' when there is none.
function Get-RawPathValue([Microsoft.Win32.RegistryKey]$Key) {
  if (-not $Key) { return '' }
  return [string]$Key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
}

# Appends one entry to the Path value of $Key and writes it back as REG_EXPAND_SZ, so %VARS% entries keep working.
function Add-RegistryPathEntry([Microsoft.Win32.RegistryKey]$Key, [string]$Dir) {
  $raw = (Get-RawPathValue $Key).TrimEnd(';')
  if ($raw) { $new = "$raw;$Dir" } else { $new = $Dir }
  $Key.SetValue('Path', $new, [Microsoft.Win32.RegistryValueKind]::ExpandString)
}

# Tells running programs (Explorer, so new terminals) that the environment changed: setting a user variable
# through .NET broadcasts WM_SETTINGCHANGE. The throwaway variable is removed again.
function Send-EnvironmentChange {
  [Environment]::SetEnvironmentVariable('WB_BOOTSTRAP_ENV_CHANGED', '1', 'User')
  [Environment]::SetEnvironmentVariable('WB_BOOTSTRAP_ENV_CHANGED', $null, 'User')
}

# Makes `node` reachable for Claude Code however it starts: the manager's default folder goes on the user PATH
# (HKCU\Environment), appended once if neither the user nor the machine PATH has it. The machine PATH is only read.
function Add-NodeToUserPath {
  if ($WB.Nm -eq 'fnm') {
    $dir = Get-FnmDefaultDir
  } else {
    $dir = Get-EnvValue 'NVM_SYMLINK'
    if (-not $dir) { Stop-Bootstrap 'PATH: NVM_SYMLINK is not set; reinstall nvm-windows' }
  }
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')
  try { $user = Get-RawPathValue $key } finally { if ($key) { $key.Close() } }
  $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  if ((Test-PathHas $user $dir) -or (Test-PathHas $machine $dir)) {
    Write-Step "PATH: $dir is on the PATH"
    return
  }
  if ($WB.Dry) {
    Write-Step "PATH: would add $dir to the user PATH"
    return
  }
  $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
  try { Add-RegistryPathEntry $key $dir } finally { $key.Close() }
  Send-EnvironmentChange
  $env:Path = $env:Path.TrimEnd(';') + ';' + $dir
  Write-Step "PATH: added $dir to the user PATH"
}

# workbench-profile runs the manager by name (fnm install, nvm install) for the profile's Node item, and a manager
# found through the WinGet fallbacks may not be on this session's PATH yet: put its folder there before the hand-over,
# which inherits it. Only this session; the registry is not touched.
function Add-ManagerToSessionPath {
  $exe = $null
  if ($WB.Nm -eq 'fnm') { $exe = Get-FnmPath } elseif ($WB.Nm -eq 'nvm') { $exe = Get-NvmExe }
  if (-not $exe) { return }
  $dir = Split-Path -Parent $exe
  if (-not $dir -or (Test-PathHas $env:Path $dir)) { return }
  $env:Path = "$dir;$env:Path"
  Write-Step "PATH: added $dir to this session for the hand-over"
}

function Initialize-SignIn {
  if ($env:ANTHROPIC_API_KEY) {
    Write-Step 'Sign-in: ANTHROPIC_API_KEY is set; skipped'
    return
  }
  $saved = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  & $WB.Claude auth status *> $null
  $rc = $LASTEXITCODE
  $ErrorActionPreference = $saved
  if ($rc -eq 0) {
    Write-Step 'Sign-in: already signed in'
    return
  }
  if ($WB.Dry) {
    Write-Step 'Sign-in: not signed in; would run claude auth login'
    return
  }
  if (-not (Test-Console)) {
    Stop-Bootstrap 'Sign-in: needed, and there is no console; run claude auth login first, then run this again' 3
  }
  $a = @('auth', 'login')
  if ($WB.Console) { $a += '--console' }
  & $WB.Claude @a
  if ($LASTEXITCODE -ne 0) { Stop-Bootstrap 'Sign-in: claude auth login failed' }
  Write-Step 'Sign-in: signed in'
}

# Runs git with SSH disabled and only the https protocol allowed, then restores this session's variables.
function Invoke-Git([string[]]$Arguments) {
  $vars = @{ GIT_TERMINAL_PROMPT = '1'; GIT_SSH_COMMAND = 'false'; GIT_ALLOW_PROTOCOL = 'https' }
  $saved = @{}
  foreach ($k in $vars.Keys) {
    $saved[$k] = [Environment]::GetEnvironmentVariable($k, 'Process')
    [Environment]::SetEnvironmentVariable($k, $vars[$k], 'Process')
  }
  try {
    & $WB.GitExe @Arguments
  } finally {
    foreach ($k in $saved.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k], 'Process') }
  }
}

# Shallow clone, or update in place. HTTPS only; SSH can never be used.
function Update-Repo([string]$Url, [string]$Dir, [string]$GitRef = '') {
  if ($Url -cnotlike 'https://*') { Stop-Bootstrap "refusing ${Url}: only https:// git URLs are fetched, never SSH" 2 }
  if ($GitRef -like '-*') { Stop-Bootstrap "refusing ref $GitRef" 2 }
  if (Test-LiteralPath (Join-Path $Dir '.git') 'Container') {
    Invoke-Git @('-C', $Dir, 'remote', 'set-url', 'origin', $Url)
    if ($LASTEXITCODE -eq 0) {
      if ($GitRef) { $fetchRef = $GitRef } else { $fetchRef = 'HEAD' }
      Invoke-Git @('-C', $Dir, 'fetch', '--depth', '1', 'origin', $fetchRef)
    }
    if ($LASTEXITCODE -eq 0) { Invoke-Git @('-C', $Dir, 'reset', '--hard', 'FETCH_HEAD') }
  } elseif (Test-LiteralPath $Dir) {
    Stop-Bootstrap "$Dir exists and is not a git checkout; move it away, then run this again"
  } else {
    [IO.Directory]::CreateDirectory((Split-Path -Parent $Dir)) | Out-Null
    $a = @('clone', '--depth', '1')
    if ($GitRef) { $a += @('--branch', $GitRef) }
    Invoke-Git ($a + @($Url, $Dir))
  }
  $at = ''
  if ($GitRef) { $at = " ($GitRef)" }
  if ($LASTEXITCODE -ne 0) {
    Stop-Bootstrap "could not fetch $Url$at; check the network, and for a private repo sign in with Git's credential manager"
  }
  if ($GitRef) { $at = " at $GitRef" }
  Write-Step "Fetched $Url$at into $Dir"
}

# Refuses a -Profile source that isn't an https:// git URL, a folder with profile.json or a .json file (exit 2).
function Test-ProfileSource([string]$Src) {
  $refuse = "-Profile: refusing $Src; use an https:// git URL, a folder or a .json file"
  if ($Src -eq '' -or $Src -clike 'https://*') { return }
  if ($Src -like '*://*' -or $Src -like 'git@*') { Stop-Bootstrap $refuse 2 }
  if ($Src -match '^[^/\\]*@[^/\\]*:') { Stop-Bootstrap $refuse 2 }
  if (Test-LiteralPath $Src 'Container') {
    if (-not (Test-LiteralPath (Join-Path $Src 'profile.json') 'Leaf')) { Stop-Bootstrap "-Profile: $Src has no profile.json" 2 }
    return
  }
  if ((Test-LiteralPath $Src 'Leaf') -and $Src -like '*.json') { return }
  Stop-Bootstrap "-Profile: $Src is not an https:// git URL, a folder with profile.json or a .json file" 2
}

# Sets $WB.ProfilePath, fetching a git source into $Dir.
function Resolve-ProfileSource([string]$Src, [string]$Dir) {
  if ($Src -eq '') {
    $WB.ProfilePath = Join-Path $WB.Repo 'plugins\workbench\profiles\default.json'
  } elseif ($Src -clike 'https://*') {
    $i = $Src.IndexOf('#')
    $url = $Src
    if ($i -ge 0) {
      $url = $Src.Substring(0, $i)
      Update-Repo $url $Dir $Src.Substring($i + 1)
    } else {
      Update-Repo $url $Dir
    }
    $WB.ProfilePath = Join-Path $Dir 'profile.json'
    if (-not (Test-LiteralPath $WB.ProfilePath 'Leaf')) { Stop-Bootstrap "-Profile: $url has no profile.json at its root" }
  } else {
    $full = (Resolve-Path -LiteralPath $Src).ProviderPath
    if (Test-LiteralPath $full 'Container') { $full = Join-Path $full 'profile.json' }
    $WB.ProfilePath = $full
  }
  Write-Step "Profile: $($WB.ProfilePath)"
}

# Removes this run's temp folder, and nothing else.
function Remove-WbTemp {
  if ($WB.Tmp -and (Test-LiteralPath $WB.Tmp 'Container')) {
    try {
      Remove-Item -LiteralPath $WB.Tmp -Recurse -Force
    } catch {
      [Console]::Error.WriteLine("bootstrap: could not remove the temp folder $($WB.Tmp): $($_.Exception.Message)")
    }
  }
}

function Invoke-Bootstrap {
  $WB.Dry = [bool]$DryRun
  $WB.Yes = [bool]$Yes
  $WB.Console = [bool]$Console
  $WB.WantNm = $NodeManager.ToLowerInvariant()
  $WB.Ref = $Ref
  $WB.ProfileSrc = $ProfileSource

  if ($WB.Extra.Count -gt 0) { Stop-Bootstrap "unknown option $($WB.Extra[0]); $WbUsage" 2 }
  if ($WB.WantNm -ne 'fnm' -and $WB.WantNm -ne 'nvm') { Stop-Bootstrap '-NodeManager must be fnm or nvm' 2 }
  if ($WB.Ref -cnotmatch '^[A-Za-z0-9._][A-Za-z0-9._/-]*$') { Stop-Bootstrap "-Ref: $($WB.Ref) is not a git branch or tag name" 2 }
  Test-ProfileSource $WB.ProfileSrc

  if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
    Stop-Bootstrap 'unsupported system; on Linux, WSL and macOS use bootstrap.sh'
  }
  Write-Step 'System: windows'
  if (-not $WB.Dry -and -not $WB.Yes) {
    if (-not (Test-Console)) {
      Write-Step 'Console: none'
      Stop-Bootstrap 'there is no console to ask on, so nothing was changed; re-run with -Yes, or in a console' 3
    }
    Write-Step 'Console: found'
  }
  # Tools installed after this window opened are on the registry PATH, not yet in this session's.
  if ($env:WB_BOOTSTRAP_KEEP_PATH -ne '1') { Update-SessionPath }
  Assert-Prerequisite

  $missing = New-Object System.Collections.Generic.List[string]
  if (-not $WB.GitExe) { $missing.Add('install Git for Windows') }
  Initialize-Claude
  if ($WB.ClaudeNeed) { $missing.Add($WB.ClaudeNeed) }
  Initialize-NodeManager
  if ($WB.Nm -eq 'none') {
    $missing.Add("install $(Get-NodeManagerName $WB.WantNm) and the Node LTS")
  } else {
    Initialize-Node
    if ($WB.NodeMajor -lt 20) { $missing.Add('install the Node LTS') } else { Add-NodeToUserPath }
  }
  if ($WB.Claude) { Initialize-SignIn }

  # Only a dry run gets here without git: it would have been installed.
  if (-not $WB.GitExe) {
    Write-Step "Dry run: would $($missing -join ', then ') first; stopping before the fetch and the plan"
    return
  }
  if ($WB.Dry) {
    $WB.Tmp = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
    [IO.Directory]::CreateDirectory($WB.Tmp) | Out-Null
    $base = $WB.Tmp
  } else {
    $base = Join-Path $env:USERPROFILE '.claude\workbench\bootstrap'
  }
  $WB.Repo = Join-Path $base 'workbench'
  Update-Repo $WbRepoUrl $WB.Repo $WB.Ref
  Resolve-ProfileSource $WB.ProfileSrc (Join-Path $base 'profile')

  if ($missing.Count -gt 0) {
    Write-Step "Dry run: would $($missing -join ', then ') first; stopping before the plan"
    return
  }

  $a = @((Join-Path $WB.Repo 'plugins\workbench\bin\workbench-profile'), 'apply', '--profile', $WB.ProfilePath,
    '--node-manager-found', $WB.Nm, '--node-default', "$($WB.NodeMajor)")
  if ($WB.Yes) { $a += '--yes' }
  if ($WB.Dry) { $a += '--dry-run' }
  Add-ManagerToSessionPath
  Write-Step 'Handing over to workbench-profile apply'
  Invoke-Node $a
  $rc = $LASTEXITCODE
  if ($rc -ne 0) { Write-Step "workbench-profile stopped with exit code $rc" }
  $WB.Exit = $rc
}

try {
  Invoke-Bootstrap
} catch {
  if ($_.Exception.Message -ne 'workbench-bootstrap-stop') {
    [Console]::Error.WriteLine("bootstrap: $($_.Exception.Message)")
    $WB.Exit = 1
  }
} finally {
  Remove-WbTemp
}
# A file (-File, or & .\bootstrap.ps1) exits with the code; a script block must not, or the window would close.
if ($MyInvocation.MyCommand -is [System.Management.Automation.ExternalScriptInfo]) { exit $WB.Exit }
$global:LASTEXITCODE = $WB.Exit
