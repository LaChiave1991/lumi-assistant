param(
  [string]$TargetDir = $PSScriptRoot,
  [string]$HelperPath = (Join-Path $PSScriptRoot 'download.cjs'),
  [string]$InputText = '',
  [ValidateSet('audio', 'video')]
  [string]$Mode = 'audio'
)

$ErrorActionPreference = 'Stop'
$env:PYTHONUTF8 = '1'
$env:PYTHONIOENCODING = 'utf-8'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Require-Command {
  param([string]$Name)
  $command = Get-Command $Name -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($null -eq $command) { throw "Required command not found: $Name" }
  return $command.Source
}

function Get-UniquePath {
  param([string]$Path)
  if (-not (Test-Path -LiteralPath $Path)) { return $Path }
  $dir = Split-Path -Parent $Path
  $name = [System.IO.Path]::GetFileNameWithoutExtension($Path)
  $ext = [System.IO.Path]::GetExtension($Path)
  for ($i = 1; $i -lt 10000; $i += 1) {
    $candidate = Join-Path $dir ("{0}_{1}{2}" -f $name, $i, $ext)
    if (-not (Test-Path -LiteralPath $candidate)) { return $candidate }
  }
  throw "Cannot allocate a unique output path for $Path"
}

function Get-SafeTitle {
  param([string]$Title)
  $value = if ($null -eq $Title) { '' } else { [string]$Title }
  $value = $value.Trim()
  $value = $value.Trim([char[]]@(' ', [char]9, [char]0x3010, [char]0x3011, '[', ']'))
  $value = $value -replace '[\/:*?"<>|]', '_'
  $value = $value -replace '\s+', ' '
  if ($value.Length -gt 120) { $value = $value.Substring(0, 120).Trim() }
  return $value
}

function Get-PlatformName {
  param([string]$Url)
  if ($Url -match '(?i)bilibili\.com|b23\.tv') { return 'Bilibili' }
  if ($Url -match '(?i)xiaoyuzhoufm\.com') { return 'Xiaoyuzhou' }
  if ($Url -match '(?i)youtube\.com|youtu\.be') { return 'YouTube' }
  return 'Generic'
}

function Get-XiaoyuzhouMedia {
  param(
    [string]$Url,
    [ValidateSet('audio', 'video')]
    [string]$Mode = 'audio'
  )

  try {
    $response = Invoke-WebRequest -UseBasicParsing -Uri $Url -Headers @{
      'User-Agent' = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36'
      'Accept-Language' = 'zh-CN,zh;q=0.9,en;q=0.8'
    } -TimeoutSec 30
  } catch {
    throw "Cannot read Xiaoyuzhou page: $($_.Exception.Message)"
  }

  $html = [System.Net.WebUtility]::HtmlDecode([string]$response.Content)
  $html = $html -replace '\\u002F', '/' -replace '\\u0026', '&' -replace '\\/', '/'
  $candidates = New-Object System.Collections.Generic.List[string]
  $patterns = @(
    '(?i)(?:audioUrl|audio_url|videoUrl|video_url|mediaUrl|media_url|enclosureUrl|enclosure_url|contentUrl|content_url)\s*[:=]\s*["''](https?://[^"''\\\s]+)',
    '(?i)(?:og:audio|og:video)[^>]+content=["''](https?://[^"''\s]+)',
    '(?i)https?://[^"''<>\s]+?\.(?:m4a|mp3|mp4|m3u8)(?:\?[^"''<>\s]*)?'
  )

  foreach ($pattern in $patterns) {
    foreach ($match in [regex]::Matches($html, $pattern)) {
      $candidate = if ($match.Groups.Count -gt 1) { $match.Groups[1].Value } else { $match.Value }
      $candidate = $candidate.TrimEnd('\', '.', ',', ';', ')', ']', '}', [char]0x3002, [char]0xff0c)
      if ($candidate -and -not $candidates.Contains($candidate)) { $candidates.Add($candidate) }
    }
  }

  if ($candidates.Count -eq 0) { throw 'No downloadable media URL found on the Xiaoyuzhou page.' }

  $ordered = if ($Mode -eq 'video') {
    @($candidates | Where-Object { $_ -match '(?i)\.(?:mp4|m3u8)(?:\?|$)' }) + @($candidates | Where-Object { $_ -notmatch '(?i)\.(?:mp4|m3u8)(?:\?|$)' })
  } else {
    @($candidates | Where-Object { $_ -match '(?i)\.(?:m4a|mp3)(?:\?|$)' }) + @($candidates | Where-Object { $_ -notmatch '(?i)\.(?:m4a|mp3)(?:\?|$)' })
  }
  $mediaUrl = $ordered | Select-Object -First 1
  if (-not $mediaUrl) { throw 'Unsupported Xiaoyuzhou media URL format.' }

  $kind = if ($mediaUrl -match '(?i)\.(?:mp4|m3u8)(?:\?|$)') { 'video' } elseif ($mediaUrl -match '(?i)\.(?:m4a|mp3)(?:\?|$)') { 'audio' } else { 'unknown' }
  [pscustomobject]@{ Url = $mediaUrl; Kind = $kind }
}
function Invoke-YtDlp {
  param(
    [string]$Url,
    [string]$Template,
    [string]$Mode,
    [string]$Referer = '',
    [string]$Origin = '',
    [switch]$TryChromeCookies,
    [switch]$YouTubeMode
  )

  $common = @('--no-playlist', '--no-update', '--windows-filenames', '--newline', '--user-agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36')
  $lastProgress = 0.0
  if ($Referer) { $common += @('--referer', $Referer) }
  if ($Origin) { $common += @('--add-header', "Origin:$Origin") }
  if ($YouTubeMode) {
    $node = Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($node) { $common += @('--js-runtimes', "node:$($node.Source)") }
    $common += @('--extractor-args', 'youtube:player_client=web,android,ios')
  }
  if ($Mode -eq 'audio') { $common += @('-x', '--audio-format', 'mp3', '--audio-quality', '0') }
  else { $common += @('-f', 'bv*+ba/b', '--merge-output-format', 'mp4') }
  $common += @('-o', $Template, $Url)

  $attempts = New-Object System.Collections.Generic.List[object]
  $attempts.Add([string[]]@())
  if ($TryChromeCookies -and -not $YouTubeMode) {
    $attempts.Add([string[]]@('--cookies-from-browser', 'chrome'))
  }
  if ($YouTubeMode -and $TryChromeCookies) {
    $attempts = New-Object System.Collections.Generic.List[object]
    $attempts.Add([string[]]@('--cookies-from-browser', 'chrome'))
    $attempts.Add([string[]]@())
  }
  foreach ($extra in $attempts) {
    Write-Host "Trying yt-dlp $($extra -join ' ')..."
    $old = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & yt-dlp @extra @common 2>&1 | ForEach-Object {
      $line = [string]$_
      if ($line -match '\[download\]\s+(\d+(?:\.\d+)?)%') {
        $value = [double]$matches[1]
        if ($value -lt $lastProgress) { $value = $lastProgress }
        $lastProgress = $value
        Write-Host "DOWNLOAD_PROGRESS $([math]::Round($value, 1))%"
      }
      Write-Host $line
    }
    $code = $LASTEXITCODE
    $ErrorActionPreference = $old
    if ($code -eq 0) { return 0 }
  }
  return $code
}

if ([string]::IsNullOrWhiteSpace($InputText)) { $InputText = Read-Host 'Paste video/podcast URL or title plus URL' }
if ([string]::IsNullOrWhiteSpace($InputText)) { throw 'No input entered.' }

$match = [regex]::Match($InputText, 'https?://[^\s]+')
if (-not $match.Success) { throw 'No supported HTTP/HTTPS URL found in input.' }
$url = $match.Value.TrimEnd('.', ',', ';', ')', ']', '}', [char]0x3002, [char]0xff0c, [char]0xff1b)
$uri = $null
if (-not [System.Uri]::TryCreate($url, [System.UriKind]::Absolute, [ref]$uri) -or $uri.Scheme -notin @('http', 'https')) { throw "Invalid URL: $url" }

$ytDlp = Require-Command 'yt-dlp.exe'
$node = Require-Command 'node.exe'
$TargetDir = [System.IO.Path]::GetFullPath($TargetDir)
New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null
if (-not (Test-Path -LiteralPath $HelperPath)) { throw "Missing Bilibili helper: $HelperPath" }

$platform = Get-PlatformName $url
$title = Get-SafeTitle $InputText.Substring(0, $match.Index)
$bvidMatch = [regex]::Match($url, 'BV[A-Za-z0-9]+')
$episodeMatch = [regex]::Match($url, '/episode/([A-Za-z0-9]+)')
$youtubeMatch = [regex]::Match($url, '(?:v=|youtu\.be/|shorts/)([A-Za-z0-9_-]{6,})')
$baseName = if ($title) { $title } elseif ($bvidMatch.Success) { $bvidMatch.Value } elseif ($episodeMatch.Success) { $episodeMatch.Groups[1].Value } elseif ($youtubeMatch.Success) { $youtubeMatch.Groups[1].Value } else { '%(title).120B' }
$outputExt = if ($Mode -eq 'video') { '.mp4' } else { '.mp3' }
$template = if ($baseName -match '%\(title\)') { Join-Path $TargetDir ($baseName + '.%(ext)s') } else { [System.IO.Path]::ChangeExtension((Get-UniquePath (Join-Path $TargetDir ($baseName + $outputExt))), '%(ext)s') }

Write-Host "URL: $url"
Write-Host "Platform: $platform"
Write-Host "Output: $template"

$referer = switch ($platform) { 'Bilibili' { 'https://www.bilibili.com/' } 'YouTube' { 'https://www.youtube.com/' } 'Xiaoyuzhou' { 'https://www.xiaoyuzhoufm.com/' } default { '' } }
$origin = switch ($platform) { 'Bilibili' { 'https://www.bilibili.com' } 'Xiaoyuzhou' { 'https://www.xiaoyuzhoufm.com' } default { '' } }
if ($platform -ne 'Xiaoyuzhou') {
  $code = Invoke-YtDlp -Url $url -Template $template -Mode $Mode -Referer $referer -Origin $origin -TryChromeCookies -YouTubeMode:($platform -eq 'YouTube')
  if ($code -eq 0) { exit 0 }
}

if ($platform -eq 'Xiaoyuzhou') {
  Write-Host 'Resolving the Xiaoyuzhou page media URL directly...'
  $media = Get-XiaoyuzhouMedia -Url $url -Mode $Mode
  if ($Mode -eq 'video' -and $media.Kind -eq 'audio') {
    throw 'This Xiaoyuzhou episode provides audio only. Select Audio MP3.'
  }
  Write-Host "Resolved media: $($media.Url)"
  $code = Invoke-YtDlp -Url $media.Url -Template $template -Mode $Mode -Referer $referer -Origin $origin
  if ($code -eq 0) { exit 0 }
  throw "Xiaoyuzhou media download failed; yt-dlp exit code: $code"
}

if ($platform -ne 'Bilibili') { exit $code }
Write-Host 'yt-dlp failed. Falling back to the local Bilibili API helper...'
$tmp = Join-Path $TargetDir ('bili_tmp_' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
try {
  $helperArgs = @($HelperPath, $url, $tmp)
  if ($Mode -eq 'audio') { $helperArgs += '--audio-only' }
  & $node @helperArgs
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  $audio = Get-ChildItem -LiteralPath $tmp -Filter '*_audio.mp4' -File | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ($null -eq $audio) { throw 'Fallback audio file was not found.' }
  $fallbackName = if ($baseName -match '%\(title\)') { $bvidMatch.Value } else { $baseName }
  if (-not $fallbackName) { $fallbackName = 'bilibili_download' }
  $fallbackPath = Get-UniquePath (Join-Path $TargetDir ($fallbackName + $outputExt))
  if ($Mode -eq 'audio') {
    $ffmpeg = Require-Command 'ffmpeg.exe'
    & $ffmpeg -y -i $audio.FullName -vn -acodec libmp3lame -q:a 0 $fallbackPath
    if ($LASTEXITCODE -ne 0) { throw "ffmpeg failed with exit code $LASTEXITCODE" }
  } else {
    $video = Get-ChildItem -LiteralPath $tmp -Filter '*_video.mp4' -File | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($null -eq $video) { throw 'Fallback video file was not found.' }
    Move-Item -LiteralPath $video.FullName -Destination $fallbackPath -Force
  }
} finally {
  Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
exit 0
