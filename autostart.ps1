# Starts the collector now and each time you sign in, with no window.
# To undo it, run this again with -Remove. Your saved data is not touched.
# The app's Settings window uses this script too.
param(
    [switch]$Remove,
    [switch]$Status,    # only say whether it is off, on here, or on in another folder
    [string]$Config,    # the settings file, if it is not in the usual place
    [string]$Name = $(if ($env:FLIGHT_MAP_TASK) { $env:FLIGHT_MAP_TASK } else { 'Flight Map Collector' })    # another name is for testing
)

$ErrorActionPreference = 'Stop'
# Errors go out as one plain line, so the app can show them.
trap { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }

$collector = "$PSScriptRoot\collector.py"
$existing = Get-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue
if ($Status) {
    if (-not $existing -or $existing.State -eq 'Disabled') { 'off' }
    elseif ("$($existing.Actions.Arguments)".IndexOf("`"$collector`"", [StringComparison]::OrdinalIgnoreCase) -ge 0) { 'here' }
    else { 'elsewhere' }
    exit
}
if ($Remove) {
    if ($existing) {
        Stop-ScheduledTask -TaskName $Name
        Unregister-ScheduledTask -TaskName $Name -Confirm:$false
        'The collector is stopped and will no longer start by itself.'
    }
    else { 'Automatic start was not set up.' }
    exit
}

if (-not $Config) {
    $Config = "$PSScriptRoot\config.json", "$env:LOCALAPPDATA\FlightMap\config.json" | Where-Object { Test-Path $_ } | Select-Object -First 1
}
if (-not $Config -or -not (Test-Path $Config)) {
    throw 'config.json was not found. Start Flight Map and save your settings, or copy config.example.json to config.json and edit it first.'
}
# The downloaded app brings its own Python.
$windowless = "$PSScriptRoot\python\pythonw.exe"
if (-not (Test-Path $windowless)) {
    $launcher = Get-Command py, python -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $launcher) { throw 'Python was not found. Install it, then try again.' }
    $python = & $launcher.Source -c 'import sys; print(sys.executable)'
    $windowless = Join-Path (Split-Path $python) 'pythonw.exe'
    if (-not (Test-Path $windowless)) { throw "pythonw.exe was not found next to $python" }
}

if ($existing) {
    Stop-ScheduledTask -TaskName $Name
    Unregister-ScheduledTask -TaskName $Name -Confirm:$false
}
$user = "$env:USERDOMAIN\$env:USERNAME"
$action = New-ScheduledTaskAction -Execute $windowless -Argument "`"$collector`" --config `"$Config`"" -WorkingDirectory $PSScriptRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew `
    -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $Name -Action $action -Trigger $trigger -Principal $principal -Settings $settings `
    -Description 'Saves flights from your ADS-B receiver to DuckDB.' | Out-Null
Start-ScheduledTask -TaskName $Name
'The collector is running, and will start each time you sign in.'
