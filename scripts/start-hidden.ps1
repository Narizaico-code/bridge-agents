# Levanta la Aduana OCULTA solo si el puerto 4310 está libre.
# Instalación como tarea cada 2 minutos: scripts\install-watchdog.ps1
# stdout -> data\server.log (se rota a data\server.log.1 si pasa de 2 MB)
# stderr -> data\server.err.log (los crashes nunca se pierden)
# El túnel de ngrok es opt-in (BRIDGE_ENABLE_NGROK=true + BRIDGE_ACCESS_TOKEN).
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'

$root = Split-Path -Parent $PSScriptRoot
$port = 4310
$dataDir = Join-Path $root 'data'
$logPath = Join-Path $dataDir 'server.log'
$errPath = Join-Path $dataDir 'server.err.log'
$backupPath = Join-Path $dataDir 'server.log.1'
$ngrokLogPath = Join-Path $dataDir 'ngrok.log'
$maxBytes = 2MB

function Test-AduanaPort {
  param([int]$Port)
  $client = New-Object System.Net.Sockets.TcpClient
  try {
    return $client.ConnectAsync('127.0.0.1', $Port).Wait(500)
  } catch {
    return $false
  } finally {
    $client.Close()
  }
}

function Write-LogLine {
  param([string]$Motivo)
  $iso = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
  Add-Content -LiteralPath $logPath -Value "[$iso] $Motivo" -Encoding UTF8
}

function Write-StartupLine {
  param([string]$Motivo)
  $linea = "arranque aduana puerto $port"
  if ($Motivo) { $linea = "$linea ($Motivo)" }
  Write-LogLine $linea
}

# Lee una clave de .env (KEY=valor, comillas opcionales) y, si no está ahí,
# del entorno del proceso. Devuelve $null si no está definida en ninguno.
function Get-EnvValue {
  param([string]$Key)
  $envPath = Join-Path $root '.env'
  if (Test-Path -LiteralPath $envPath) {
    $pattern = "^\s*" + [regex]::Escape($Key) + "\s*=\s*(.*)$"
    $line = Get-Content -LiteralPath $envPath -ErrorAction SilentlyContinue |
      Where-Object { $_ -match $pattern } |
      Select-Object -Last 1
    if ($line) {
      $value = ([regex]::Match($line, $pattern)).Groups[1].Value.Trim()
      if ($value -match '^"(.*)"$') { return $Matches[1] }
      if ($value -match "^'(.*)'$") { return $Matches[1] }
      return ($value -split '\s+#', 2)[0].Trim()
    }
  }
  $fromProcess = [Environment]::GetEnvironmentVariable($Key)
  if ($null -ne $fromProcess) { return $fromProcess.Trim() }
  return $null
}

# ngrok.exe no siempre está en el PATH que heredan wscript y Task Scheduler:
# se busca en PATH y en las rutas típicas de WinGet, scoop y Chocolatey.
function Get-NgrokExe {
  $cmd = Get-Command ngrok -ErrorAction SilentlyContinue
  if ($cmd -and $cmd.Source) { return $cmd.Source }
  $candidatos = @(
    (Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Links\ngrok.exe'),
    (Join-Path $env:LOCALAPPDATA 'ngrok\ngrok.exe'),
    (Join-Path $env:USERPROFILE 'scoop\shims\ngrok.exe'),
    'C:\ProgramData\chocolatey\bin\ngrok.exe',
    (Join-Path $env:ProgramFiles 'ngrok\ngrok.exe')
  )
  foreach ($c in $candidatos) {
    if ($c -and (Test-Path -LiteralPath $c)) { return $c }
  }
  $winget = Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Packages'
  if (Test-Path -LiteralPath $winget) {
    $pkg = Get-ChildItem -LiteralPath $winget -Directory -Filter 'Ngrok.Ngrok_*' -ErrorAction SilentlyContinue |
      Select-Object -First 1
    if ($pkg) {
      $hit = Get-ChildItem -LiteralPath $pkg.FullName -Filter 'ngrok.exe' -Recurse -Depth 2 -File -ErrorAction SilentlyContinue |
        Select-Object -First 1
      if ($hit) { return $hit.FullName }
    }
  }
  return $null
}

# Solo cuentan los túneles cuyo backend apunta al puerto de la aduana:
# un ngrok vivo con otro destino no sirve para el acceso desde el móvil.
function Get-AduanaTunnels {
  try {
    $t = Invoke-RestMethod 'http://127.0.0.1:4040/api/tunnels' -TimeoutSec 2
  } catch {
    return @()
  }
  return @($t.tunnels | Where-Object { $_.config.addr -match ":$port$" })
}

# Un ngrok vivo sin túnel hacia 4310 está colgado (API 4040 sin responder) y
# solo sirve para que el watchdog acumule zombis cada 2 minutos.
function Stop-StaleNgrok {
  $procs = @(Get-Process ngrok -ErrorAction SilentlyContinue)
  if ($procs.Count -eq 0) { return }
  $procs | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 1000
  Write-LogLine "ngrok sin tunel ${port}: $($procs.Count) proceso(s) colgado(s) terminado(s)"
}

# Idempotente: con un túnel sano hacia 4310 no toca ngrok. Si no hay, lanza
# ngrok.exe con ruta absoluta y espera a que la API confirme el túnel.
function Ensure-Ngrok {
  # @() evita que PowerShell desenrolle el array de un solo túnel: sin él,
  # .Count no existe en PS 5.1 y el script lanzaba un ngrok duplicado.
  $ngrokUp = (@(Get-AduanaTunnels).Count -gt 0)
  if (-not $ngrokUp) {
    # Doble comprobación: la API de ngrok a veces tarda en atender.
    Start-Sleep -Milliseconds 700
    $ngrokUp = (@(Get-AduanaTunnels).Count -gt 0)
  }
  if (-not $ngrokUp) {
    Stop-StaleNgrok
    $exe = Get-NgrokExe
    if (-not $exe) {
      Write-LogLine "ngrok no encontrado (PATH ni rutas tipicas); tunel $port sin levantar"
      return $false
    }
    Start-Process -FilePath $exe -ArgumentList "http $port --log `"$ngrokLogPath`"" -WindowStyle Hidden | Out-Null
    for ($i = 0; $i -lt 20; $i++) {
      Start-Sleep -Milliseconds 500
      if (@(Get-AduanaTunnels).Count -gt 0) { $ngrokUp = $true; break }
    }
    if (-not $ngrokUp) {
      Write-LogLine "ngrok no levanto el tunel $port en 10 s; revisar data\ngrok.log"
    }
  }
  return $ngrokUp
}

if (-not (Test-Path -LiteralPath $dataDir)) {
  New-Item -ItemType Directory -Path $dataDir -Force | Out-Null
}

# Idempotente: si el puerto ya responde no se toca node.
if (-not (Test-AduanaPort $port)) {
  $nodeExe = (Get-Command node -ErrorAction SilentlyContinue).Source
  if (-not $nodeExe) {
    Write-StartupLine 'node no encontrado en PATH'
    exit 1
  }

  # Rotación + línea de arranque: scripts\rotate-log.mjs es la fuente única de la
  # lógica, para que test/p3-10.test.js la pruebe de verdad. Si node falla, aquí
  # queda un respaldo nativo en PowerShell.
  $preparado = $false
  & $nodeExe (Join-Path $PSScriptRoot 'rotate-log.mjs') $root $port *> $null
  $preparado = ($LASTEXITCODE -eq 0)
  if (-not $preparado) {
    $tamano = (Get-Item -LiteralPath $logPath -ErrorAction SilentlyContinue).Length
    if ($tamano -and $tamano -gt $maxBytes) {
      Move-Item -LiteralPath $logPath -Destination $backupPath -Force
    }
    Write-StartupLine 'respaldo PowerShell'
  }

  # La redirección se hace en un .cmd porque la nativa de Start-Process
  # trunca el archivo en cada arranque y aquí necesitamos acumular historial.
  $launcher = Join-Path ([System.IO.Path]::GetTempPath()) 'bridge-agentes-launch.cmd'
  $contenido = @"
@echo off
cd /d "$root"
"$nodeExe" index.js 1>>"$logPath" 2>>"$errPath"
"@
  Set-Content -LiteralPath $launcher -Value $contenido -Encoding ASCII
  Start-Process -FilePath 'cmd.exe' -ArgumentList @('/c', "`"$launcher`"") -WorkingDirectory $root -WindowStyle Hidden | Out-Null

  $arrancado = $false
  for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Milliseconds 250
    if (Test-AduanaPort $port) { $arrancado = $true; break }
  }
  if (-not $arrancado) {
    Write-StartupLine 'no respondió en 5 s, revisar data\server.err.log'
    exit 1
  }
}

# Aquí estaba el bug del arranque tras encender la PC: antes había un
# `exit 0` en cuanto 4310 respondía, así que ngrok nunca se levantaba si el
# servidor ya estaba arriba. El túnel es opt-in y nunca se levanta sin token.
$accessToken = Get-EnvValue 'BRIDGE_ACCESS_TOKEN'
if ($null -eq $accessToken) { $accessToken = '' }
$ngrokFlag = Get-EnvValue 'BRIDGE_ENABLE_NGROK'
$wantsNgrok = $false
if ($null -ne $ngrokFlag) {
  $wantsNgrok = @('true', '1', 'yes', 'on') -contains $ngrokFlag.Trim().ToLower()
} else {
  # Compatibilidad: si BRIDGE_ENABLE_NGROK no está definida, solo se activa
  # cuando BRIDGE_ACCESS_TOKEN está definido y no vacío.
  $wantsNgrok = -not [string]::IsNullOrWhiteSpace($accessToken)
}
if ([string]::IsNullOrWhiteSpace($accessToken)) {
  Write-LogLine 'ngrok omitido: BRIDGE_ACCESS_TOKEN vacio (define token y BRIDGE_ENABLE_NGROK=true)'
} elseif ($wantsNgrok) {
  Ensure-Ngrok | Out-Null
} elseif ($null -ne $ngrokFlag) {
  Write-LogLine 'ngrok omitido: BRIDGE_ENABLE_NGROK=false'
}
exit 0
