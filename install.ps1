# Installs or updates Nothing X on Windows.
#
#   irm https://raw.githubusercontent.com/yashraut362/nothing-x-mac/main/install.ps1 | iex
#
# With an option (-Check: only look for an update, -Uninstall: remove the app):
#   & ([scriptblock]::Create((irm https://raw.githubusercontent.com/yashraut362/nothing-x-mac/main/install.ps1))) -Check
param([switch]$Check, [switch]$Uninstall)

# A child scope, so running this through iex leaves the user's session alone.
& {
  param([bool]$Check, [bool]$Uninstall)
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue' # the progress bar slows downloads a lot
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $name = 'Nothing X Windows'
  $release = 'https://github.com/yashraut362/nothing-x-mac/releases/latest/download'
  if ($env:NOTHINGX_RELEASE) { $release = $env:NOTHINGX_RELEASE }

  function Get-Installed {
    Get-ItemProperty "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$name" -ErrorAction SilentlyContinue
  }
  function Stop-App {
    Get-Process -Name $name -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  }

  $installed = Get-Installed

  if ($Uninstall) {
    if (-not $installed) { Write-Host "$name isn't installed."; return }
    Stop-App
    Start-Process -FilePath $installed.UninstallString.Trim('"') -ArgumentList '/S' -Wait
    # The uninstaller carries on from a temporary copy after it returns.
    for ($i = 0; $i -lt 60 -and (Get-Installed); $i++) { Start-Sleep -Milliseconds 500 }
    if (Get-Installed) { throw "$name could not be removed. Try Settings > Apps." }
    Write-Host "Removed $name."
    return
  }

  $work = Join-Path ([IO.Path]::GetTempPath()) ("nothing-x-" + [guid]::NewGuid())
  New-Item -ItemType Directory -Path $work | Out-Null
  try {
    # The checksum list also names the latest version.
    $sums = Join-Path $work 'sums.txt'
    try { Invoke-WebRequest "$release/SHA256SUMS.txt" -OutFile $sums -UseBasicParsing }
    catch { throw 'Could not reach the download page. Check your connection and try again.' }
    $found = Get-Content $sums | Select-String '^([0-9a-f]{64})  (Nothing-X-Windows-(\d+\.\d+\.\d+)-x64-setup\.exe)$' | Select-Object -First 1
    if (-not $found) { throw 'The latest release has no Windows download yet.' }
    $sum = $found.Matches[0].Groups[1].Value
    $file = $found.Matches[0].Groups[2].Value
    $latest = $found.Matches[0].Groups[3].Value

    if ($installed -and [version]$latest -le [version]$installed.DisplayVersion) {
      Write-Host "$name $($installed.DisplayVersion) is up to date."
      return
    }
    if ($Check) {
      if ($installed) { Write-Host "Update available: $($installed.DisplayVersion) -> $latest" }
      else { Write-Host "Not installed. Latest version: $latest" }
      return
    }

    Write-Host "Downloading $name $latest..."
    $setup = Join-Path $work $file
    try { Invoke-WebRequest "$release/$file" -OutFile $setup -UseBasicParsing }
    catch { throw 'The download failed. Try again.' }
    if ((Get-FileHash $setup -Algorithm SHA256).Hash -ne $sum) {
      throw 'The download is damaged (checksum mismatch). Nothing was changed.'
    }

    Stop-App
    $run = Start-Process -FilePath $setup -ArgumentList '/S' -Wait -PassThru
    $now = Get-Installed
    if ($run.ExitCode -ne 0 -or -not $now -or $now.DisplayVersion -ne $latest) {
      throw "The installer did not finish (exit code $($run.ExitCode))."
    }
    if (-not $env:NOTHINGX_NO_OPEN) {
      Start-Process (Join-Path $now.InstallLocation.Trim('"') "$name.exe")
    }
    if ($installed) { Write-Host "Updated $name from $($installed.DisplayVersion) to $latest." }
    else { Write-Host "Installed $name $latest." }
    Write-Host 'Look for its icon in the system tray, by the clock.'
  }
  finally { Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue }
} $Check.IsPresent $Uninstall.IsPresent
