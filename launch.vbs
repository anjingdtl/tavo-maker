' Tavo Maker Launcher
' Searches for node.exe in PATH and common install locations
' Displays error messages if something goes wrong

Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

' Set working directory to this script's folder
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
WshShell.CurrentDirectory = scriptDir

' Quote character for building command strings
q = Chr(34)

' ============================================================
'  Find node.exe: check PATH first, then common locations
' ============================================================
nodeExe = ""

' 1) Try PATH (where command)
On Error Resume Next
Set exec = WshShell.Exec("where node 2>nul")
If Err.Number = 0 Then
    result = ""
    Do While Not exec.StdOut.AtEndOfStream
        line = Trim(exec.StdOut.ReadLine())
        If line <> "" And result = "" Then result = line
    Loop
    If result <> "" And fso.FileExists(result) Then nodeExe = result
End If
On Error GoTo 0

' 2) Check common install locations
If nodeExe = "" Then
    candidates = Array( _
        WshShell.ExpandEnvironmentStrings("%ProgramFiles%") & "\nodejs\node.exe", _
        WshShell.ExpandEnvironmentStrings("%ProgramFiles(x86)%") & "\nodejs\node.exe", _
        WshShell.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\Programs\nodejs\node.exe" _
    )
    For Each c In candidates
        If fso.FileExists(c) Then
            nodeExe = c
            Exit For
        End If
    Next
End If

' 3) Not found - show error
If nodeExe = "" Then
    MsgBox _
        "Cannot find node.exe." & vbCrLf & vbCrLf & _
        "Please run the installer again:" & vbCrLf & _
        "  Double-click [Install Tavo Maker.vbs]" & vbCrLf & _
        "  Then click [One-Click Install]", _
        vbCritical, "Tavo Maker"
    WScript.Quit 1
End If

' ============================================================
'  Verify dev.js exists
' ============================================================
devJs = scriptDir & "\dev.js"
If Not fso.FileExists(devJs) Then
    MsgBox _
        "Missing file: dev.js" & vbCrLf & vbCrLf & _
        "The installation may be incomplete." & vbCrLf & _
        "Please reinstall Tavo Maker.", _
        vbCritical, "Tavo Maker"
    WScript.Quit 1
End If

' ============================================================
'  Launch: "node.exe" "dev.js" (hidden console window)
'  cmd /c outer quotes get stripped, inner quotes survive
' ============================================================
WshShell.Run "cmd /c " & q & q & nodeExe & q & " " & q & devJs & q & q, 0, True
