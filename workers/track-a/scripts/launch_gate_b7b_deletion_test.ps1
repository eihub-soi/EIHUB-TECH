$ErrorActionPreference = "Stop"

$saFile = Get-ChildItem "D:\EI-HUB-SECURE\*.json" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $saFile) {
  Write-Error "No staging service-account JSON file found in D:\EI-HUB-SECURE."
  exit 1
}

$secEdge = Read-Host "Enter staging EDGE_TENANT_SIGNING_KEY" -AsSecureString
$secApi = Read-Host "Enter staging FIREBASE_API_KEY" -AsSecureString

$bstrEdge = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secEdge)
$bstrApi = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secApi)

try {
  $env:EDGE_TENANT_SIGNING_KEY = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstrEdge)
  $env:FIREBASE_API_KEY = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstrApi)
  $env:FIREBASE_SA_PATH = $saFile.FullName

  node "d:\EI HUB TECH\workers\track-a\scripts\run_gate_b7b_deletion_test.mjs"
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstrEdge)
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstrApi)
  Remove-Item Env:EDGE_TENANT_SIGNING_KEY -ErrorAction SilentlyContinue
  Remove-Item Env:FIREBASE_API_KEY -ErrorAction SilentlyContinue
  Remove-Item Env:FIREBASE_SA_PATH -ErrorAction SilentlyContinue
}
