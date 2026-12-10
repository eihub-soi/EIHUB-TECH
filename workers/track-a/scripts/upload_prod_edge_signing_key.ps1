$ErrorActionPreference = "Stop"

$secEdge = Read-Host "Enter Vercel Production EDGE_TENANT_SIGNING_KEY" -AsSecureString
$bstrEdge = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secEdge)

try {
  $plainEdge = ([Runtime.InteropServices.Marshal]::PtrToStringAuto($bstrEdge)).Trim()
  if (-not $plainEdge) {
    throw "EDGE_TENANT_SIGNING_KEY cannot be empty."
  }

  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = "node"
  $psi.Arguments = "..\..\node_modules\wrangler\bin\wrangler.js secret put EDGE_TENANT_SIGNING_KEY --config wrangler.production.example.jsonc"
  $psi.WorkingDirectory = "D:\EI HUB TECH\workers\track-a"
  $psi.UseShellExecute = $false
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.EnvironmentVariables["CI"] = "true"
  $psi.EnvironmentVariables["WRANGLER_SEND_METRICS"] = "false"

  $proc = [System.Diagnostics.Process]::Start($psi)
  $proc.StandardInput.Write($plainEdge)
  $proc.StandardInput.Close()
  $plainEdge = $null

  $stdout = $proc.StandardOutput.ReadToEnd()
  $stderr = $proc.StandardError.ReadToEnd()
  $proc.WaitForExit()

  Write-Output "EDGE_TENANT_SIGNING_KEY EXIT_CODE=$($proc.ExitCode)"
  Write-Output $stdout
  if ($stderr) { Write-Output $stderr }
  if ($proc.ExitCode -ne 0) { exit $proc.ExitCode }

  Push-Location "D:\EI HUB TECH\workers\track-a"
  try {
    $env:CI = "true"
    $env:WRANGLER_SEND_METRICS = "false"
    node ..\..\node_modules\wrangler\bin\wrangler.js secret list --config wrangler.production.example.jsonc
  } finally {
    Pop-Location
  }
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstrEdge)
}
