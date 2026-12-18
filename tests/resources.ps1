param([int]$TargetId)
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class WindowResources {
   [DllImport("user32.dll")] public static extern uint GetGuiResources(IntPtr handle, uint kind);
}
'@
$process=Get-Process -Id $TargetId
[pscustomobject]@{
    handles=$process.HandleCount
    gdi=[WindowResources]::GetGuiResources($process.Handle,0)
    user=[WindowResources]::GetGuiResources($process.Handle,1)
    workingSet=$process.WorkingSet64
} | ConvertTo-Json -Compress
