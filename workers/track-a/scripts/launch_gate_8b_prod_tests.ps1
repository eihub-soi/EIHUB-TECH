$ErrorActionPreference = "Stop"

$envMap = @{}
foreach ($line in Get-Content "D:\EI HUB TECH\.env") {
  $t = $line.Trim()
  if (-not $t -or $t.StartsWith("#") -or -not $t.Contains("=")) { continue }
  $idx = $t.IndexOf("=")
  $envMap[$t.Substring(0, $idx).Trim()] = $t.Substring($idx + 1).Trim().Trim('"').Trim("'")
}
if ($envMap["ENVIRONMENT"] -ne "production" -or [string]::IsNullOrWhiteSpace($envMap["CRON_SECRET"])) {
  Write-Error "Production CRON_SECRET not found in D:\EI HUB TECH\.env"
  exit 1
}

$secEdge = Read-Host "Enter Vercel Production EDGE_TENANT_SIGNING_KEY" -AsSecureString
$bstrEdge = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secEdge)

try {
  $env:EDGE_TENANT_SIGNING_KEY = ([Runtime.InteropServices.Marshal]::PtrToStringAuto($bstrEdge)).Trim()
  $env:CRON_SECRET = $envMap["CRON_SECRET"]
  $envMap = $null

  node "d:\EI HUB TECH\workers\track-a\scripts\run_gate_8b_prod_tests.mjs"
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstrEdge)
  Remove-Item Env:EDGE_TENANT_SIGNING_KEY -ErrorAction SilentlyContinue
  Remove-Item Env:CRON_SECRET -ErrorAction SilentlyContinue
}
