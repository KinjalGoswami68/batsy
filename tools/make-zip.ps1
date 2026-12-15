# Builds dist/batsy-<version>.zip with only the files the extension needs.
# Tests, fixtures, tools and notes stay out of the zip.
# Run from the project folder:  powershell -ExecutionPolicy Bypass -File tools/make-zip.ps1

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem

$root = Split-Path -Parent $PSScriptRoot
$manifest = Get-Content (Join-Path $root 'manifest.json') -Raw | ConvertFrom-Json
$version = $manifest.version

# Everything Chrome loads, plus the documents a user should get.
$include = @(
  'manifest.json', 'config.js', 'background.js', 'issue.js', 'pr.js', 'content.js',
  'lib', 'ui', 'icons', 'README.md', 'PRIVACY.md', 'LICENSE'
)

$dist = Join-Path $root 'dist'
New-Item -ItemType Directory -Force $dist | Out-Null
$zipPath = Join-Path $dist "batsy-$version.zip"
if (Test-Path $zipPath) { Remove-Item $zipPath -Force }

# Write entries ourselves: Windows PowerShell's Compress-Archive stores paths
# with backslashes, which other systems (and the Chrome Web Store) misread.
$zip = [System.IO.Compression.ZipFile]::Open($zipPath, 'Create')
try {
  foreach ($item in $include) {
    $full = Join-Path $root $item
    $files = if (Test-Path $full -PathType Container) { Get-ChildItem $full -Recurse -File } else { Get-Item $full }
    foreach ($file in $files) {
      $name = $file.FullName.Substring($root.Length + 1).Replace('\', '/')
      [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $file.FullName, $name) | Out-Null
    }
  }
} finally {
  $zip.Dispose()
}
Write-Output "Built $zipPath"
