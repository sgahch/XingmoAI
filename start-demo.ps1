param([int]$Port = 5178)

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

# Load local deployment variables so phone registration can use the configured
# SMS gateway when this demo server is started outside Docker Compose.
$envFile = Join-Path $PSScriptRoot 'infra\.env'
if (Test-Path -LiteralPath $envFile) {
  foreach ($line in Get-Content -LiteralPath $envFile) {
    $trimmed = $line.Trim()
    if (!$trimmed -or $trimmed.StartsWith('#') -or $trimmed -notmatch '^([A-Za-z_][A-Za-z0-9_]*)=(.*)$') { continue }
    $name = $Matches[1]
    $value = $Matches[2]
    if ($value.Length -ge 2 -and (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'")))) {
      $value = $value.Substring(1, $value.Length - 2)
    }
    [Environment]::SetEnvironmentVariable($name, $value, 'Process')
  }
}

python .\server\app.py --port $Port
