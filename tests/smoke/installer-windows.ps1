# Run in a Windows test profile with no Bashboard installation or running app.
# Supply two trusted, local NSIS installers. Never pass --delete-app-data.
param(
    [Parameter(Mandatory)][string]$Previous,
    [Parameter(Mandatory)][string]$Current
)
$ErrorActionPreference = 'Stop'
$previousFile = Get-Item -LiteralPath $Previous
$currentFile = Get-Item -LiteralPath $Current
foreach ($file in @($previousFile, $currentFile)) {
    if ($file.VersionInfo.ProductName -ne 'Bashboard' -or
        $file.Name -ne "Bashboard Setup $($file.VersionInfo.ProductVersion).exe") {
        throw 'Expected a Bashboard release installer'
    }
}
if ([version]$previousFile.VersionInfo.ProductVersion -ge [version]$currentFile.VersionInfo.ProductVersion) {
    throw 'Expected a newer release'
}

# Default electron-builder UUID for io.bashboard.app.
$key = '1e6fe3fa-5915-56e5-a018-59af186c14ae'
$registration = "HKCU:\Software\$key"
$uninstallKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$key"
$links = @(
    (Join-Path ([Environment]::GetFolderPath('Programs')) 'Bashboard.lnk'),
    (Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'Bashboard.lnk')
)
foreach ($path in ($links + @($registration, $uninstallKey, "HKLM:\Software\$key",
    "HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$key",
    "$env:LOCALAPPDATA\Programs\bashboard-next"))) {
    if (Test-Path -LiteralPath $path) { throw "Existing Bashboard installation or shortcut at $path" }
}
if (Get-Process -Name 'Bashboard' -ErrorAction SilentlyContinue) { throw 'Bashboard is running' }

$root = Join-Path ([IO.Path]::GetTempPath()) ('bashboard-install-' + [guid]::NewGuid().ToString('N'))
$install = Join-Path $root 'Bashboard'
$agent = Join-Path $install 'resources\agent.cjs'
$uninstaller = Join-Path $install 'Uninstall Bashboard.exe'
$library = Join-Path $root 'library'
New-Item -ItemType Directory -Path $library -Force | Out-Null
function Wait-BashboardInstaller([string]$Executable, [string[]]$Arguments) {
    $proc = Start-Process -FilePath $Executable -ArgumentList $Arguments -PassThru -WindowStyle Hidden
    if (-not $proc.WaitForExit(180000)) { throw "Installer timed out. Inspect $root" }
    if ($proc.ExitCode -ne 0) { throw "Installer exited with $($proc.ExitCode)" }
}
function Test-BashboardInstallPath {
    $location = (Get-ItemProperty -LiteralPath $registration -ErrorAction SilentlyContinue).InstallLocation
    return ($location -eq $install -and (Test-Path -LiteralPath $uninstaller -PathType Leaf) -and
        (Resolve-Path -LiteralPath $install).Path -eq $install -and
        -not ((Get-Item -LiteralPath $install).Attributes -band [IO.FileAttributes]::ReparsePoint))
}
function Install-BashboardFixture($Setup, [string]$Mode) {
    if (Get-Process -Name 'Bashboard' -ErrorAction SilentlyContinue) { throw 'Bashboard is running' }
    Wait-BashboardInstaller $Setup.FullName @('/S', '/currentuser', '/noDesktopShortcut', "/D=$install")
    if (-not (Test-BashboardInstallPath)) { throw "Unexpected installation path. Inspect $root" }
    $version = $Setup.VersionInfo.ProductVersion
    $binary = Get-Item -LiteralPath (Join-Path $install 'Bashboard.exe')
    # Electron also writes the trailing Windows revision component (x.y.z.0).
    if ($binary.VersionInfo.ProductVersion -notin @($version, "$version.0") -or
        $binary.VersionInfo.FileVersion -ne $version -or
        (Get-ItemProperty -LiteralPath $uninstallKey).DisplayVersion -ne $version) { throw 'Unexpected installed version' }
    if ($Mode -eq 'verify' -and (node $agent --version) -ne $version) { throw 'Wrong Agent version' }
    node --experimental-strip-types tests/smoke/package-state.ts $Mode $agent $library
    if ($LASTEXITCODE) { throw "Agent $version failed" }
    Write-Output "Installed $version at $install"
}

try {
    Install-BashboardFixture $previousFile 'seed'
    Install-BashboardFixture $currentFile 'verify'
    $before = Get-FileHash -LiteralPath @("$library\fixture.json", "$library\fixture.json.sqlite")
} finally {
    # Never invoke an uninstaller outside the uniquely allocated fixture.
    if (Test-BashboardInstallPath) {
        if (Get-Process -Name 'Bashboard' -ErrorAction SilentlyContinue) { throw "An instance opened. Inspect $root" }
        Wait-BashboardInstaller $uninstaller @('/S', '/currentuser', "_?=$install")
        for ($i=0; $i -lt 100 -and (Test-Path -LiteralPath $registration); $i++) {
            Start-Sleep -Milliseconds 100
        }
    }
}
foreach ($path in ($links + @($registration, $uninstallKey, $agent, "$install\Bashboard.exe"))) {
    if (Test-Path -LiteralPath $path) { throw "Uninstall left $path" }
}
foreach ($hash in $before) {
    if ((Get-FileHash -LiteralPath $hash.Path).Hash -ne $hash.Hash) { throw 'Library changed on uninstall' }
}
if ((Resolve-Path -LiteralPath $root).Path -eq $root -and
    (Split-Path -Parent $root) -eq [IO.Path]::GetTempPath().TrimEnd('\') -and
    (Split-Path -Leaf $root) -match '^bashboard-install-[a-f0-9]{32}$' -and
    -not ((Get-Item -LiteralPath $root).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    Remove-Item -LiteralPath $root -Recurse -Force
}
Write-Output 'NSIS install, upgrade, uninstall and library preservation OK'
