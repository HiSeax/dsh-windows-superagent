Option Explicit
' Hidden launcher for session-log-autotruncate.mjs (no console window).
' Usage: wscript.exe //B //Nologo session-log-autotruncate-hidden.vbs ["<done-flag-file>"]
' Runs the Node maintenance script with a hidden window (style 0), waits for it,
' and writes "exit=<code>" to the done-flag file so the watchdog can log completion.
Dim shell, fso, scriptDir, scriptPath, nodeExe, cmd, rc, donePath, f
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
scriptPath = fso.BuildPath(scriptDir, "session-log-autotruncate.mjs")
nodeExe = "C:\Users\xiao\AppData\Local\Microsoft\WinGet\Packages\OpenJS.NodeJS.LTS_Microsoft.Winget.Source_8wekyb3d8bbwe\node-v24.16.0-win-x64\node.exe"
If Not fso.FileExists(nodeExe) Then nodeExe = "node.exe"
cmd = """" & nodeExe & """ """ & scriptPath & """ --scheduled"
rc = shell.Run(cmd, 0, True)
If WScript.Arguments.Count > 0 Then
  donePath = WScript.Arguments(0)
  If donePath <> "" Then
    Set f = fso.CreateTextFile(donePath, True)
    f.WriteLine "exit=" & rc
    f.Close
  End If
End If
WScript.Quit rc
