$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = $PSScriptRoot
$runtime = Join-Path $root '.runtime'
New-Item -ItemType Directory -Force -Path $runtime | Out-Null

$tokenPath = Join-Path $runtime 'access-token.txt'
if (Test-Path -LiteralPath $tokenPath) {
  $token = (Get-Content -Raw -LiteralPath $tokenPath).Trim()
} else {
  $bytes = New-Object byte[] 18
  [System.Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
  $token = [Convert]::ToHexString($bytes).ToLowerInvariant()
  Set-Content -LiteralPath $tokenPath -Value $token -Encoding ascii -NoNewline
}

$node = (Get-Command node -ErrorAction Stop).Source
$basePort = if ($env:DUDU_PUBLIC_PORT) { [int]$env:DUDU_PUBLIC_PORT } else { 4190 }
$port = $basePort
while ($true) {
  $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $port)
  try {
    $listener.Start()
    $listener.Stop()
    break
  } catch {
    $listener.Stop()
    $port += 1
    if ($port -gt $basePort + 20) { throw '找不到可用的公网服务端口。' }
  }
}

$serverOut = Join-Path $runtime 'server-out.log'
$serverErr = Join-Path $runtime 'server-err.log'
$tunnelOut = Join-Path $runtime 'tunnel-out.log'
$tunnelErr = Join-Path $runtime 'tunnel-err.log'
Remove-Item -LiteralPath $serverOut,$serverErr,$tunnelOut,$tunnelErr -Force -ErrorAction SilentlyContinue

$env:PORT = [string]$port
$env:DUDU_ACCESS_TOKEN = $token
$env:NO_OPEN = '1'
$server = Start-Process -FilePath $node -ArgumentList 'server.js' -WorkingDirectory $root -WindowStyle Hidden -PassThru -RedirectStandardOutput $serverOut -RedirectStandardError $serverErr
Set-Content -LiteralPath (Join-Path $runtime 'server.pid') -Value $server.Id -Encoding ascii

$pair = "dudu:$token"
$basic = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($pair))
$headers = @{ Authorization = "Basic $basic" }
$localUrl = "http://127.0.0.1:$port/"
$localReady = $false
for ($i = 0; $i -lt 30; $i += 1) {
  Start-Sleep -Milliseconds 350
  try {
    $response = Invoke-WebRequest -UseBasicParsing -Uri $localUrl -Headers $headers -TimeoutSec 3
    if ($response.StatusCode -eq 200) { $localReady = $true; break }
  } catch {}
}
if (-not $localReady) {
  if (Test-Path $serverErr) { Get-Content -LiteralPath $serverErr -ErrorAction SilentlyContinue }
  throw '公网专用服务没有启动成功。'
}

$ssh = (Get-Command ssh -ErrorAction Stop).Source
$tunnelArgs = @(
  '-o', 'StrictHostKeyChecking=no',
  '-o', 'UserKnownHostsFile=NUL',
  '-o', 'ServerAliveInterval=30',
  '-o', 'ExitOnForwardFailure=yes',
  '-R', "80:127.0.0.1:$port",
  'serveo.net'
)
$tunnel = Start-Process -FilePath $ssh -ArgumentList $tunnelArgs -WorkingDirectory $root -WindowStyle Hidden -PassThru -RedirectStandardOutput $tunnelOut -RedirectStandardError $tunnelErr
Set-Content -LiteralPath (Join-Path $runtime 'tunnel.pid') -Value $tunnel.Id -Encoding ascii

$publicUrl = ''
for ($i = 0; $i -lt 90; $i += 1) {
  Start-Sleep -Milliseconds 500
  $logs = @()
  foreach ($file in @($tunnelOut, $tunnelErr)) {
    if (Test-Path -LiteralPath $file) { $logs += Get-Content -LiteralPath $file -ErrorAction SilentlyContinue }
  }
  $text = $logs -join "`n"
  $match = [regex]::Match($text, 'https://[a-z0-9-]+\.serveousercontent\.com')
  if ($match.Success) { $publicUrl = $match.Value; break }
  if ($tunnel.HasExited) { break }
}

if (-not $publicUrl) {
  foreach ($file in @($tunnelOut, $tunnelErr)) { if (Test-Path $file) { Get-Content -LiteralPath $file -ErrorAction SilentlyContinue } }
  throw '公网隧道没有返回地址，请检查网络后重试。'
}

$directUrl = "$publicUrl/?serveo-skip-browser-warning=true"
$remoteReady = $false
for ($i = 0; $i -lt 20; $i += 1) {
  try {
    $remote = Invoke-WebRequest -UseBasicParsing -Uri $publicUrl -Headers $headers -TimeoutSec 15
    if ($remote.StatusCode -eq 200) { $remoteReady = $true; break }
  } catch {
    Start-Sleep -Milliseconds 700
  }
}

Set-Content -LiteralPath (Join-Path $runtime 'public-url.txt') -Value $directUrl -Encoding ascii -NoNewline
Set-Content -LiteralPath (Join-Path $runtime 'public-base-url.txt') -Value $publicUrl -Encoding ascii -NoNewline
Set-Content -LiteralPath (Join-Path $runtime 'public-access.txt') -Value "用户名：dudu`n密码：$token`n地址：$directUrl" -Encoding utf8
Write-Host ''
Write-Host '滴嘟创作屋公网地址：' -ForegroundColor Green
Write-Host $directUrl -ForegroundColor Cyan
Write-Host ''
Write-Host '浏览器会弹出登录框：'
Write-Host '  用户名：dudu'
Write-Host "  密码：$token"
Write-Host ''
if (-not $remoteReady) { Write-Warning '地址已生成，但首次测试还没连通，通常再等几秒即可。' }
Write-Host '注意：这个临时链接需要这台电脑保持开机，并保持脚本启动的进程运行。'
Write-Host '小说和章节保存在各自浏览器本机；换设备打开时不会自动同步原有本地数据。'




