$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$root = $PSScriptRoot
$pkg = Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
$outVsix = Join-Path $root "$($pkg.name)-$($pkg.version).vsix"
if (Test-Path $outVsix) { Remove-Item $outVsix -Force }

$manifestXml = @"
<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
  <Metadata>
    <Identity Language="en-US" Id="$($pkg.name)" Version="$($pkg.version)" Publisher="$($pkg.publisher)"/>
    <DisplayName>$($pkg.displayName)</DisplayName>
    <Description xml:space="preserve">$([System.Security.SecurityElement]::Escape($pkg.description))</Description>
    <Categories>Other</Categories>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code"/>
  </Installation>
  <Dependencies/>
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true"/>
  </Assets>
</PackageManifest>
"@

$contentTypesXml = @"
<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension=".json" ContentType="application/json"/>
  <Default Extension=".js" ContentType="application/javascript"/>
  <Default Extension=".html" ContentType="text/html"/>
  <Default Extension=".md" ContentType="text/markdown"/>
  <Default Extension=".vsixmanifest" ContentType="text/xml"/>
</Types>
"@

$zip = [System.IO.Compression.ZipFile]::Open($outVsix, [System.IO.Compression.ZipArchiveMode]::Create)
try {
  function Add-StringEntry($archive, $entryName, $content) {
    $entry = $archive.CreateEntry($entryName, [System.IO.Compression.CompressionLevel]::Optimal)
    $sw = New-Object System.IO.StreamWriter($entry.Open(), (New-Object System.Text.UTF8Encoding($false)))
    $sw.Write($content)
    $sw.Close()
  }

  function Add-FileEntry($archive, $entryName, $filePath) {
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
      $archive, $filePath, $entryName, [System.IO.Compression.CompressionLevel]::Optimal
    ) | Out-Null
  }

  Add-StringEntry $zip '[Content_Types].xml' $contentTypesXml
  Add-StringEntry $zip 'extension.vsixmanifest' $manifestXml
  Add-FileEntry $zip 'extension/package.json' (Join-Path $root 'package.json')
  Add-FileEntry $zip 'extension/extension.js' (Join-Path $root 'extension.js')
  Add-FileEntry $zip 'extension/meshViewer.js' (Join-Path $root 'meshViewer.js')
  Add-FileEntry $zip 'extension/bambuMqtt.js' (Join-Path $root 'bambuMqtt.js')
  Add-FileEntry $zip 'extension/bambuCloud.js' (Join-Path $root 'bambuCloud.js')
  Add-FileEntry $zip 'extension/bambuSlicer.js' (Join-Path $root 'bambuSlicer.js')
  Add-FileEntry $zip 'extension/bambuPrint.js' (Join-Path $root 'bambuPrint.js')
  Add-FileEntry $zip 'extension/printWorkflow.js' (Join-Path $root 'printWorkflow.js')
  Add-FileEntry $zip 'extension/setupWizard.js' (Join-Path $root 'setupWizard.js')
  Add-FileEntry $zip 'extension/media/app.html' (Join-Path $root 'media\app.html')
  Add-FileEntry $zip 'extension/README.md' (Join-Path $root 'README.md')
} finally {
  $zip.Dispose()
}

Write-Output "PACKAGED: $outVsix ($((Get-Item $outVsix).Length) bytes)"
