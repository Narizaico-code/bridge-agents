Option Explicit
' Lanza start-hidden.ps1 sin abrir ninguna consola (subsistema GUI de wscript).
Dim fso, baseDir, psScript, command
Set fso = CreateObject("Scripting.FileSystemObject")
baseDir = fso.GetParentFolderName(WScript.ScriptFullName)
psScript = fso.BuildPath(baseDir, "start-hidden.ps1")
If Not fso.FileExists(psScript) Then WScript.Quit 1
command = "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & psScript & """"
CreateObject("WScript.Shell").Run command, 0, False
