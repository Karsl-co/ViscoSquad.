$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$root = Join-Path $PSScriptRoot '../public/wallpapers'
New-Item -ItemType Directory -Force -Path $root | Out-Null
$files = @(
  'snow-pine-forest.png', 'snow-mountain-range.jpg', 'snow-hills-sunset.png',
  'snow-plains-evening.jpg', 'snow-night-moon.png', 'snow-desert-sunset.jpg'
)
$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object MimeType -eq 'image/jpeg'
foreach ($name in $files) {
  $url = "https://raw.githubusercontent.com/rose-pine/wallpapers/main/minecraft/$name"
  $client = New-Object System.Net.WebClient
  try { $bytes = $client.DownloadData($url) } finally { $client.Dispose() }
  $stream = New-Object System.IO.MemoryStream(,$bytes)
  $source = [System.Drawing.Image]::FromStream($stream)
  if ($source.Width -lt 1920 -or $source.Height -lt 1080) {
    throw "Source is not native Full HD: $name ($($source.Width)x$($source.Height))"
  }
  $target = New-Object System.Drawing.Bitmap(1920, 1080)
  $graphics = [System.Drawing.Graphics]::FromImage($target)
  $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $scale = [Math]::Max(1920.0 / $source.Width, 1080.0 / $source.Height)
  $w = [int][Math]::Ceiling($source.Width * $scale)
  $h = [int][Math]::Ceiling($source.Height * $scale)
  $graphics.DrawImage($source, [int]((1920 - $w)/2), [int]((1080 - $h)/2), $w, $h)
  $params = New-Object System.Drawing.Imaging.EncoderParameters(1)
  $params.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]92)
  $out = Join-Path $root ([System.IO.Path]::GetFileNameWithoutExtension($name) + '.jpg')
  $target.Save($out, $codec, $params)
  $graphics.Dispose()
  $target.Dispose()
  $source.Dispose()
  $stream.Dispose()
  $params.Dispose()
  Write-Output "$name -> 1920x1080 JPEG"
}
