# Desinstala la tarea programada BridgeAgentesWatchdog sin tocar la aduana
# (4310) ni el tunel de ngrok: solo deja de resubirla cada 2 minutos.
# Uso: powershell -NoProfile -ExecutionPolicy Bypass -File scripts\uninstall-watchdog.ps1
$ErrorActionPreference = 'SilentlyContinue'

$TaskName = 'BridgeAgentesWatchdog'
$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue

if ($task) {
  Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
}

$restante = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if (-not $restante) {
  & schtasks.exe /Delete /TN $TaskName /F *> $null
  $restante = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
}

if ($restante) {
  Write-Error "No se pudo eliminar la tarea $TaskName"
  exit 1
}

Write-Host "OK: tarea programada '$TaskName' eliminada. La aduana en 4310 sigue como estaba."
