# Generates Neemo's icon set and NSIS installer artwork from the husky logo (neemo.png).
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools\generate-installer-assets.ps1
#
# Outputs
#   neemo.ico (+ copies in public\ and src\renderer\assets\)  multi-size app / installer icon
#   public\neemo.png, src\renderer\assets\neemo.png    copies of the source (favicon, in-app logo)
#   build\installerSidebar.bmp    164x314  welcome + finish pages
#   build\uninstallerSidebar.bmp  164x314  uninstaller welcome + finish pages
#   build\installerHeader.bmp     150x57   header image on the inner pages
#   build\preview\*.png           previews of the above

param(
  [string]$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$source = Join-Path $Root 'neemo.png'
$buildDir = Join-Path $Root 'build'
$previewDir = Join-Path $buildDir 'preview'
$fontsDir = Join-Path $Root 'src\renderer\assets\fonts'
New-Item -ItemType Directory -Force -Path $buildDir, $previewDir | Out-Null

$logo = [System.Drawing.Bitmap]::FromFile($source)

# Brand palette (matches src\renderer\styles\tokens.css)
function Rgb([int]$r, [int]$g, [int]$b, [int]$a = 255) { [System.Drawing.Color]::FromArgb($a, $r, $g, $b) }
$cBgTop = Rgb 24 25 34
$cBgBottom = Rgb 11 12 16
$cAccent = Rgb 124 127 255
$cText = Rgb 236 236 240
$cMuted = Rgb 169 173 184
$cSubtle = Rgb 118 123 135
$cInk = Rgb 22 24 29

# Fonts: bundled Google Sans Flex (falls back to Segoe UI)
$fonts = New-Object System.Drawing.Text.PrivateFontCollection
foreach ($f in 'GoogleSansFlex-Regular.ttf', 'GoogleSansFlex-Medium.ttf', 'GoogleSansFlex-Bold.ttf') {
  $p = Join-Path $fontsDir $f
  if (Test-Path $p) { $fonts.AddFontFile($p) }
}
$family = if ($fonts.Families.Length -gt 0) { $fonts.Families[0] } else { New-Object System.Drawing.FontFamily 'Segoe UI' }
function New-Font([float]$px, [System.Drawing.FontStyle]$style = [System.Drawing.FontStyle]::Regular) {
  New-Object System.Drawing.Font($family, $px, $style, [System.Drawing.GraphicsUnit]::Pixel)
}

function New-Canvas([int]$w, [int]$h) {
  $bmp = New-Object System.Drawing.Bitmap($w, $h, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
  $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
  return @($bmp, $g)
}

function New-RoundRect([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $r * 2
  $path.AddArc($x, $y, $d, $d, 180, 90)
  $path.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $path.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $path.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  return $path
}

function Draw-CenteredText($g, [string]$text, $font, $color, [float]$cx, [float]$y) {
  $size = $g.MeasureString($text, $font, 1000, [System.Drawing.StringFormat]::GenericTypographic)
  $brush = New-Object System.Drawing.SolidBrush($color)
  $g.DrawString($text, $font, $brush, [float]($cx - $size.Width / 2), $y, [System.Drawing.StringFormat]::GenericTypographic)
  $brush.Dispose()
}

function Save-Bmp24($bmp, [string]$path) {
  # NSIS wants a plain 24-bit bitmap without alpha.
  $flat = New-Object System.Drawing.Bitmap($bmp.Width, $bmp.Height, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $fg = [System.Drawing.Graphics]::FromImage($flat)
  $fg.DrawImage($bmp, 0, 0, $bmp.Width, $bmp.Height)
  $fg.Dispose()
  $flat.Save($path, [System.Drawing.Imaging.ImageFormat]::Bmp)
  $flat.Dispose()
}

# ---------------------------------------------------------------- sidebar

function New-Sidebar([string]$tagline1, [string]$tagline2, [string[]]$points, [string]$outName) {
  $w = 164; $h = 314
  $canvas = New-Canvas $w $h
  $bmp = $canvas[0]; $g = $canvas[1]

  # Deep graphite gradient
  $bg = New-Object System.Drawing.Drawing2D.LinearGradientBrush((New-Object System.Drawing.Point 0, 0), (New-Object System.Drawing.Point 0, $h), $cBgTop, $cBgBottom)
  $g.FillRectangle($bg, 0, 0, $w, $h)
  $bg.Dispose()

  # Soft indigo glow behind the mascot
  $glowPath = New-Object System.Drawing.Drawing2D.GraphicsPath
  $glowPath.AddEllipse(-70, -60, 304, 270)
  $glow = New-Object System.Drawing.Drawing2D.PathGradientBrush($glowPath)
  $glow.CenterColor = (Rgb 124 127 255 96)
  $glow.SurroundColors = @((Rgb 124 127 255 0))
  $glow.CenterPoint = New-Object System.Drawing.PointF(82, 80)
  # Ease the falloff so the glow has no visible edge.
  $blend = New-Object System.Drawing.Drawing2D.Blend(4)
  $blend.Positions = [float[]]@(0, 0.35, 0.7, 1)
  $blend.Factors = [float[]]@(0, 0.12, 0.5, 1)
  $glow.Blend = $blend
  $g.FillPath($glow, $glowPath)
  $glow.Dispose(); $glowPath.Dispose()

  # Faint rings for depth
  foreach ($ring in @(@(118, 18), @(150, 11), @(184, 6))) {
    $pen = New-Object System.Drawing.Pen((Rgb 255 255 255 $ring[1]), 1)
    $d = $ring[0]
    $g.DrawEllipse($pen, [float](82 - $d / 2), [float](80 - $d / 2), $d, $d)
    $pen.Dispose()
  }

  # App tile with shadow
  $tile = 92; $tx = (164 - $tile) / 2; $ty = 34
  for ($i = 8; $i -ge 1; $i--) {
    $sp = New-RoundRect ($tx - $i) ($ty - $i + 6) ($tile + 2 * $i) ($tile + 2 * $i) (24 + $i)
    $sb = New-Object System.Drawing.SolidBrush((Rgb 0 0 0 ([int](10 - $i))))
    $g.FillPath($sb, $sp)
    $sb.Dispose(); $sp.Dispose()
  }
  $tilePath = New-RoundRect $tx $ty $tile $tile 24
  $tileBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush((New-Object System.Drawing.Point 0, $ty), (New-Object System.Drawing.Point 0, ($ty + $tile)), (Rgb 255 255 255), (Rgb 236 238 244))
  $g.FillPath($tileBrush, $tilePath)
  $tileBrush.Dispose()
  $edge = New-Object System.Drawing.Pen((Rgb 255 255 255 160), 1)
  $g.DrawPath($edge, $tilePath)
  $edge.Dispose(); $tilePath.Dispose()
  $inset = 9
  $g.DrawImage($logo, [float]($tx + $inset), [float]($ty + $inset), [float]($tile - 2 * $inset), [float]($tile - 2 * $inset))

  # Wordmark + tagline
  $fBrand = New-Font 25 ([System.Drawing.FontStyle]::Bold)
  $fTag = New-Font 11
  $fPoint = New-Font 10.5
  Draw-CenteredText $g 'Neemo' $fBrand $cText 82 140
  Draw-CenteredText $g $tagline1 $fTag $cMuted 82 175
  Draw-CenteredText $g $tagline2 $fTag $cMuted 82 190

  # Accent divider
  $div = New-Object System.Drawing.Drawing2D.LinearGradientBrush((New-Object System.Drawing.Point 66, 0), (New-Object System.Drawing.Point 98, 0), (Rgb 124 127 255 0), $cAccent)
  $div.SetBlendTriangularShape(0.5)
  $g.FillRectangle($div, 62, 217, 40, 2)
  $div.Dispose()

  # Feature points
  $y = 234
  $dot = New-Object System.Drawing.SolidBrush($cAccent)
  $pointBrush = New-Object System.Drawing.SolidBrush((Rgb 201 204 212))
  foreach ($pt in $points) {
    $g.FillEllipse($dot, 22, ($y + 4), 5, 5)
    $g.DrawString($pt, $fPoint, $pointBrush, 33, $y, [System.Drawing.StringFormat]::GenericTypographic)
    $y += 19
  }
  $dot.Dispose(); $pointBrush.Dispose()
  $fBrand.Dispose(); $fTag.Dispose(); $fPoint.Dispose()
  $g.Dispose()

  Save-Bmp24 $bmp (Join-Path $buildDir $outName)
  $bmp.Save((Join-Path $previewDir ([IO.Path]::ChangeExtension($outName, '.png'))), [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
}

New-Sidebar 'Run, inspect and share' 'every dev server.' @('One-click start', 'Exact network capture', 'DevTools built in', 'Share on LAN or a link') 'installerSidebar.bmp'
New-Sidebar 'Thanks for building' 'with Neemo.' @('Your projects stay put', 'Settings are kept', 'Reinstall any time') 'uninstallerSidebar.bmp'

# ----------------------------------------------------------------- header

$canvas = New-Canvas 150 57
$hb = $canvas[0]; $hg = $canvas[1]
$hg.Clear((Rgb 255 255 255))
$icon = 40
$ix = 150 - 12 - $icon
$hg.DrawImage($logo, [float]$ix, [float]((57 - $icon) / 2), [float]$icon, [float]$icon)
$fHead = New-Font 15 ([System.Drawing.FontStyle]::Bold)
$size = $hg.MeasureString('Neemo', $fHead, 1000, [System.Drawing.StringFormat]::GenericTypographic)
$inkBrush = New-Object System.Drawing.SolidBrush($cInk)
$hg.DrawString('Neemo', $fHead, $inkBrush, [float]($ix - 8 - $size.Width), [float]((57 - $size.Height) / 2), [System.Drawing.StringFormat]::GenericTypographic)
$inkBrush.Dispose(); $fHead.Dispose(); $hg.Dispose()
Save-Bmp24 $hb (Join-Path $buildDir 'installerHeader.bmp')
$hb.Save((Join-Path $previewDir 'installerHeader.png'), [System.Drawing.Imaging.ImageFormat]::Png)
$hb.Dispose()

# ------------------------------------------------------------------- icon

function Get-PngBytes([int]$s) {
  $canvas = New-Canvas $s $s
  $b = $canvas[0]; $ig = $canvas[1]
  $ig.Clear([System.Drawing.Color]::Transparent)
  # A hair of padding keeps the outline off the edge at small sizes.
  $pad = if ($s -le 24) { 0 } else { [Math]::Round($s * 0.02) }
  $ig.DrawImage($logo, [float]$pad, [float]$pad, [float]($s - 2 * $pad), [float]($s - 2 * $pad))
  $ig.Dispose()
  $ms = New-Object System.IO.MemoryStream
  $b.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $b.Dispose()
  return , $ms.ToArray()
}

$sizes = @(256, 128, 96, 64, 48, 40, 32, 24, 20, 16)
$images = @()
foreach ($s in $sizes) { $images += , (Get-PngBytes $s) }

$out = New-Object System.IO.MemoryStream
$bw = New-Object System.IO.BinaryWriter($out)
$bw.Write([UInt16]0); $bw.Write([UInt16]1); $bw.Write([UInt16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $s = $sizes[$i]; $data = $images[$i]
  $dim = if ($s -ge 256) { 0 } else { $s }
  $bw.Write([byte]$dim); $bw.Write([byte]$dim); $bw.Write([byte]0); $bw.Write([byte]0)
  $bw.Write([UInt16]1); $bw.Write([UInt16]32)
  $bw.Write([UInt32]$data.Length); $bw.Write([UInt32]$offset)
  $offset += $data.Length
}
foreach ($data in $images) { $bw.Write($data) }
$bw.Flush()
$icoBytes = $out.ToArray()
$bw.Dispose()

foreach ($target in @('neemo.ico', 'public\neemo.ico', 'src\renderer\assets\neemo.ico')) {
  [System.IO.File]::WriteAllBytes((Join-Path $Root $target), $icoBytes)
}
# The favicon (public\) and the in-app logo (src\renderer\assets\) use the PNG itself.
foreach ($target in @('public\neemo.png', 'src\renderer\assets\neemo.png')) {
  Copy-Item -LiteralPath $source -Destination (Join-Path $Root $target) -Force
}
[System.IO.File]::WriteAllBytes((Join-Path $previewDir 'icon-256.png'), $images[0])

$logo.Dispose()
Write-Output "Wrote neemo.ico ($($sizes.Count) sizes, $($icoBytes.Length) bytes) and installer artwork in $buildDir"
