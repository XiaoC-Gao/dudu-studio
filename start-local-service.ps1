$ErrorActionPreference = 'Continue'
$root = $PSScriptRoot
$runtime = Join-Path $root '.runtime'
New-Item -ItemType Directory -Force -Path $runtime | Out-Null
$log = Join-Path $runtime 'local-server.log'
$stableNode = 'C:\Users\Administrator\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe'
$node = if (Test-Path -LiteralPath $stableNode) { $stableNode } else { (Get-Command node -ErrorAction Stop).Source }
$env:NO_OPEN = '1'
Set-Location -LiteralPath $root
while ($true) {
  try {
    $health = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:4188/api/health' -TimeoutSec 2
    if ($health.StatusCode -eq 200) { Start-Sleep -Seconds 5; continue }
  } catch {}
  $started = Get-Date
  "[$($started.ToString('s'))] starting local server" | Out-File -LiteralPath $log -Append -Encoding utf8
  & $node server.js *>> $log
  $elapsed = ((Get-Date) - $started).TotalSeconds
  "[$((Get-Date).ToString('s'))] server exited after $([Math]::Round($elapsed,1))s" | Out-File -LiteralPath $log -Append -Encoding utf8
  if ($elapsed -lt 5) { Start-Sleep -Seconds 5 } else { Start-Sleep -Seconds 2 }
}

