param(
  [ValidateRange(0.01, 0.15)] [double]$PaddingRatio = 0.05,
  [ValidateRange(1, 254)] [byte]$AlphaThreshold = 16,
  [ValidateSet(1, 2, 4)] [int]$SampleStep = 2
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

function New-TightNodeAsset {
  param([string]$InputPath, [string]$OutputPath)
  $bitmap = [System.Drawing.Bitmap]::new($InputPath)
  try {
    $left = $bitmap.Width; $top = $bitmap.Height; $right = -1; $bottom = -1
    for ($y = 0; $y -lt $bitmap.Height; $y += $SampleStep) {
      for ($x = 0; $x -lt $bitmap.Width; $x += $SampleStep) {
        if ($bitmap.GetPixel($x, $y).A -le $AlphaThreshold) { continue }
        if ($x -lt $left) { $left = $x }; if ($x -gt $right) { $right = $x }
        if ($y -lt $top) { $top = $y }; if ($y -gt $bottom) { $bottom = $y }
      }
    }
    if ($right -lt 0) { throw "The source image has no visible pixels: $InputPath" }

    $padding = [Math]::Ceiling([Math]::Max($right - $left + 1, $bottom - $top + 1) * $PaddingRatio)
    $crop = [System.Drawing.Rectangle]::FromLTRB([Math]::Max(0, $left - $padding), [Math]::Max(0, $top - $padding), [Math]::Min($bitmap.Width, $right + $padding + 1), [Math]::Min($bitmap.Height, $bottom + $padding + 1))
    [System.IO.Directory]::CreateDirectory((Split-Path -Parent $OutputPath)) | Out-Null
    $tight = $bitmap.Clone($crop, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    try { $tight.Save($OutputPath, [System.Drawing.Imaging.ImageFormat]::Png) } finally { $tight.Dispose() }
    return [ordered]@{ sourceWidth = $bitmap.Width; sourceHeight = $bitmap.Height; cropLeft = $crop.Left; cropTop = $crop.Top; cropWidth = $crop.Width; cropHeight = $crop.Height }
  } finally { $bitmap.Dispose() }
}

$webRoot = Split-Path -Parent $PSScriptRoot
$sourceRoot = Join-Path $webRoot 'assets/source-themes'
$outputRoot = Join-Path $webRoot 'public/assets/nodes'
$manifest = @()
Get-ChildItem $sourceRoot -Recurse -Filter '*.png' | ForEach-Object {
  $relativePath = $_.FullName.Substring($sourceRoot.Length + 1)
  $result = New-TightNodeAsset -InputPath $_.FullName -OutputPath (Join-Path $outputRoot $relativePath)
  $manifest += [ordered]@{ source = ('assets/source-themes/' + ($relativePath -replace '\\', '/')); output = ('/assets/nodes/' + ($relativePath -replace '\\', '/')) } + $result
}
$manifest | ConvertTo-Json -Depth 3 | Set-Content -Encoding utf8 (Join-Path $outputRoot 'manifest.json')
Write-Output "Generated $($manifest.Count) tight node assets in $outputRoot"
