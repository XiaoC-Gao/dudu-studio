$ErrorActionPreference = 'Stop'
$runtime = Join-Path $PSScriptRoot '.runtime'
$stopped = @()
foreach ($name in @('server.pid', 'tunnel.pid')) {
  $file = Join-Path $runtime $name
  if (-not (Test-Path -LiteralPath $file)) { continue }
  $processId = 0
  if ([int]::TryParse((Get-Content -Raw -LiteralPath $file).Trim(), [ref]$processId)) {
    $process = Get-Process -Id $processId -ErrorAction SilentlyContinue
    if ($process -and $process.ProcessName -in @('node', 'ssh')) {
      Stop-Process -Id $processId -Force
      $stopped += "$($process.ProcessName) #$processId"
    }
  }
}
foreach ($file in @('server.pid', 'tunnel.pid', 'public-url.txt', 'public-base-url.txt', 'public-access.txt')) {
  Remove-Item -LiteralPath (Join-Path $runtime $file) -Force -ErrorAction SilentlyContinue
}
if ($stopped.Count) { Write-Host "已停止公网访问：$($stopped -join '，')" } else { Write-Host '当前没有正在运行的公网访问进程。' }
