# Registra la tarea programada BridgeAgentesWatchdog para el usuario actual,
# SIN privilegios de administrador. Cada 2 minutos ejecuta start-hidden.ps1 a
# traves de wscript.exe (subsistema GUI), que es idempotente: si la aduana
# (4310) ya responde no hace nada y nunca abre una consola.
# Uso: powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-watchdog.ps1
$ErrorActionPreference = 'Stop'

$TaskName = 'BridgeAgentesWatchdog'
$root = Split-Path -Parent $PSScriptRoot
$target = Join-Path $PSScriptRoot 'start-hidden.ps1'
$wrapper = Join-Path $PSScriptRoot 'watchdog-hidden.vbs'

if (-not (Test-Path -LiteralPath $target)) {
  throw "No existe el script a programar: $target"
}
if (-not (Test-Path -LiteralPath $wrapper)) {
  throw "No existe el lanzador sin consola: $wrapper"
}

$taskArgs = "//B //Nologo `"$wrapper`""
$registered = $false

try {
  $action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument $taskArgs -WorkingDirectory $root
  # -Once + repetición de 2 minutos: equivale a /SC MINUTE /MO 2 de schtasks,
  # pero permite ajustar batería, que schtasks no expone.
  $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) `
    -RepetitionInterval (New-TimeSpan -Minutes 2) -RepetitionDuration (New-TimeSpan -Days 3650)
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger `
    -Settings $settings -RunLevel Limited -Force `
    -Description 'Resubida automatica de la Aduana bridge-agentes (puerto 4310) cada 2 minutos' | Out-Null
  $registered = $true
} catch {
  Write-Warning "Register-ScheduledTask fallo: $($_.Exception.Message). Se intenta con schtasks.exe."
}

if (-not $registered) {
  # Respaldo sin admin: schtasks crea la tarea repetitiva en el perfil actual.
  $tr = "wscript.exe $taskArgs"
  & schtasks.exe /Create /TN $TaskName /TR $tr /SC MINUTE /MO 2 /F | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "schtasks devolvio codigo $LASTEXITCODE al crear $TaskName" }
}

$info = & schtasks.exe /Query /TN $TaskName /FO LIST
if ($LASTEXITCODE -ne 0) { throw "La tarea $TaskName no quedo registrada" }

$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
Write-Host "OK: tarea programada '$TaskName' registrada para $env:USERNAME."
Write-Host "Ejecuta: wscript.exe $taskArgs"
if ($task) { Write-Host "Estado: $($task.State)" }
$info | Write-Host
