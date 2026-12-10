$ErrorActionPreference = "Stop"

$saFile = Get-ChildItem "D:\EI-HUB-SECURE\*.json" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $saFile) {
  Write-Error "No staging service-account JSON file found in D:\EI-HUB-SECURE."
  exit 1
}

$secEdge = Read-Host "Enter staging EDGE_TENANT_SIGNING_KEY" -AsSecureString
$secApi = Read-Host "Enter staging FIREBASE_API_KEY" -AsSecureString
$secCron = Read-Host "Enter staging CRON_SECRET" -AsSecureString

$bstrEdge = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secEdge)
$bstrApi = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secApi)
$bstrCron = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secCron)

$jsonOut = $null
try {
  $env:EDGE_TENANT_SIGNING_KEY = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstrEdge)
  $env:FIREBASE_API_KEY = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstrApi)
  $env:CRON_SECRET = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstrCron)
  $env:FIREBASE_SA_PATH = $saFile.FullName

  $jsonOut = node "d:\EI HUB TECH\workers\track-a\scripts\run_gate_b7a_live_tests.mjs"
  Write-Output $jsonOut
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstrEdge)
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstrApi)
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstrCron)
  Remove-Item Env:EDGE_TENANT_SIGNING_KEY -ErrorAction SilentlyContinue
  Remove-Item Env:FIREBASE_API_KEY -ErrorAction SilentlyContinue
  Remove-Item Env:CRON_SECRET -ErrorAction SilentlyContinue
  Remove-Item Env:FIREBASE_SA_PATH -ErrorAction SilentlyContinue
}

if ($jsonOut) {
  $parsed = $jsonOut | ConvertFrom-Json
  $markersJson = $parsed.cleanupMarkers | ConvertTo-Json -Compress
  $cleanupQueries = $markersJson | node "d:\EI HUB TECH\workers\track-a\scripts\gate_b7a_cleanup.mjs" | ConvertFrom-Json
  $sql = $cleanupQueries.sql
  $verifySql = $cleanupQueries.verifySql

  Push-Location "D:\EI HUB TECH\workers\track-a"
  try {
    $env:CI = "true"
    $env:WRANGLER_SEND_METRICS = "false"
    if ($sql) {
      node ..\..\node_modules\wrangler\bin\wrangler.js d1 execute eihub-tech-staging --remote --config wrangler.staging.example.jsonc --command $sql | Out-Null
      if ($LASTEXITCODE -ne 0) { throw "D1 cleanup execution failed with exit code $LASTEXITCODE" }
    }
    Write-Output "=== D1 CLEANUP VERIFICATION ==="
    node ..\..\node_modules\wrangler\bin\wrangler.js d1 execute eihub-tech-staging --remote --config wrangler.staging.example.jsonc --json --command $verifySql
    if ($LASTEXITCODE -ne 0) { throw "D1 cleanup verification failed with exit code $LASTEXITCODE" }
  } finally {
    Pop-Location
  }
}
