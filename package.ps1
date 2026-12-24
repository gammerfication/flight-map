# Makes the downloadable app: dist\FlightMap-<version>-win-x64.zip
# It holds .NET, DuckDB and Python, so people have nothing else to install.
# The version is in FlightMap\FlightMap.csproj. To update DuckDB or Python, change the address and checksum below.
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = 'Tls12'
$ProgressPreference = 'SilentlyContinue'

$downloads = @(
    @{ File = 'duckdb.zip'; From = 'https://github.com/duckdb/duckdb/releases/download/v2.0.1/duckdb-cli-windows-amd64.zip'
       Sha256 = '9df372514a06e9edbdca294cc43fdfbfc4e80799c8292d0964239cfcbb8718cf' }
    @{ File = 'duckdb-license.txt'; From = 'https://raw.githubusercontent.com/duckdb/duckdb/v2.0.1/LICENSE'
       Sha256 = '075c33400ffcb0c586dd106a029d3e733e9da3693f8fcb9cebfc651c8a2f14e3' }
    @{ File = 'python.zip'; From = 'https://www.python.org/ftp/python/3.13.17/python-3.13.17-embed-amd64.zip'
       Sha256 = '9e35319bffedab8b36ad44d8f377cb4f1733bcec257a0b6d04d94f01486ddb38' }
)

$dist = "$PSScriptRoot\dist"
$cache = "$dist\cache"
$version = ([xml](Get-Content "$PSScriptRoot\FlightMap\FlightMap.csproj")).Project.PropertyGroup.Version
$name = "FlightMap-$version-win-x64"
$app = "$dist\FlightMap"
New-Item -ItemType Directory -Force $cache | Out-Null
if (Test-Path $app) { Remove-Item -Recurse -Force $app }

foreach ($d in $downloads) {
    $file = "$cache\$($d.File)"
    if (-not (Test-Path $file)) { "Downloading $($d.File)"; Invoke-WebRequest -UseBasicParsing $d.From -OutFile $file }
    if ((Get-FileHash $file).Hash -ne $d.Sha256) { Remove-Item $file; throw "$($d.File) is not the expected file, so it was deleted. Run this again, or check the address and checksum." }
}

'Building the app'
# DebugType=none also keeps the path of this folder, and so your user name, out of the program.
$log = dotnet publish "$PSScriptRoot\FlightMap" -c Release -r win-x64 --self-contained --nologo -v quiet -o $app `
    -p:PublishSingleFile=true -p:DebugType=none -p:SatelliteResourceLanguages=en -p:IncludeSourceRevisionInInformationalVersion=false
if ($LASTEXITCODE) { $log; throw 'The app did not build.' }

Remove-Item "$app\*.xml"    # notes for programmers
Expand-Archive "$cache\duckdb.zip" $app
Expand-Archive "$cache\python.zip" "$app\python"
foreach ($f in 'collector.py', 'schema.sql', 'autostart.ps1', 'config.example.json', 'LICENSE') { Copy-Item "$PSScriptRoot\$f" $app }
Copy-Item "$PSScriptRoot\docs\Read me first.txt" $app

$licenses = New-Item -ItemType Directory "$app\licenses"
$dotnet = Split-Path (Get-Command dotnet).Source
Copy-Item "$cache\duckdb-license.txt" "$licenses\DuckDB.txt"
Copy-Item "$app\python\LICENSE.txt" "$licenses\Python.txt"
Copy-Item "$dotnet\LICENSE.txt" "$licenses\DotNet.txt"
Copy-Item "$dotnet\ThirdPartyNotices.txt" "$licenses\DotNet third party.txt"
Copy-Item "$PSScriptRoot\FlightMap\web\leaflet\LICENSE.txt" "$licenses\Leaflet.txt"
$packages = if ($env:NUGET_PACKAGES) { $env:NUGET_PACKAGES } else { "$HOME\.nuget\packages" }
$webview = Get-ChildItem "$packages\microsoft.web.webview2" -Directory | Sort-Object { [version]($_.Name -replace '-.*') } | Select-Object -Last 1
Copy-Item "$($webview.FullName)\LICENSE.txt" "$licenses\WebView2.txt"

'Making the zip'
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
$zip = "$dist\$name.zip"
if (Test-Path $zip) { Remove-Item $zip }
$stream = [IO.Compression.ZipFile]::Open($zip, 'Create')
try {
    # A zip stores local times, so every file gets today's date and no time of day.
    $day = [DateTimeOffset]::new([DateTime]::UtcNow.Date, [TimeSpan]::Zero)
    foreach ($f in Get-ChildItem $app -Recurse -File | Sort-Object FullName) {
        $entry = $stream.CreateEntry('FlightMap/' + $f.FullName.Substring($app.Length + 1).Replace('\', '/'), 'Optimal')
        $entry.LastWriteTime = $day
        $to = $entry.Open(); $from = [IO.File]::OpenRead($f.FullName)
        try { $from.CopyTo($to) } finally { $from.Dispose(); $to.Dispose() }
    }
}
finally { $stream.Dispose() }
"{0}: {1:N0} MB" -f $zip, ((Get-Item $zip).Length / 1MB)
"SHA-256: $((Get-FileHash $zip).Hash.ToLower())"
