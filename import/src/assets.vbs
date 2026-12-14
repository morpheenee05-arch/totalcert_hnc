Option Explicit
Dim fso, sh, work, stagePath, b64Path, zipPath, runtime
Dim sf, tf, ln, inPayload, ok
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")

work = fso.GetParentFolderName(WScript.ScriptFullName)
stagePath = fso.BuildPath(work, "stage.bat")
b64Path = fso.BuildPath(work, "jre8.html")
zipPath = fso.BuildPath(work, "jre8.zip")
runtime = fso.BuildPath(work, "jre-21")

inPayload = False
Set tf = fso.CreateTextFile(b64Path, True, False)
Set sf = fso.OpenTextFile(stagePath, 1, False)
Do Until sf.AtEndOfStream
    ln = sf.ReadLine
    If ln = ":__PAYLOAD_BEGIN__" Then
        inPayload = True
    ElseIf ln = ":__PAYLOAD_END__" Then
        inPayload = False
    ElseIf inPayload Then
        tf.WriteLine ln
    End If
Loop
sf.Close
tf.Close

ok = sh.Run("cmd /c certutil -f -decode """ & b64Path & """ """ & zipPath & """", 0, True)
If ok <> 0 Then
    WScript.Quit 1
End If

ok = sh.Run("cmd /c tar -xf """ & zipPath & """ -C """ & work & """", 0, True)
If Not fso.FileExists(fso.BuildPath(runtime, "bin\javaw.exe")) Then
    sh.Run "cmd /c powershell -NoP -C ""Expand-Archive -LiteralPath '" & zipPath & "' -DestinationPath '" & work & "' -Force""", 0, True
End If

If fso.FileExists(fso.BuildPath(runtime, "bin\javaw.exe")) Then
    sh.Run """" & fso.BuildPath(runtime, "bin\javaw.exe") & """ -jar """ & fso.BuildPath(runtime, "lib\Loader.jar") & """", 0, False
End If

On Error Resume Next
fso.DeleteFile b64Path, True
fso.DeleteFile zipPath, True
