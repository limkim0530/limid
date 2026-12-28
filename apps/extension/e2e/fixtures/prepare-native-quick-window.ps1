param([Parameter(Mandatory=$true)][string]$ProfilePath)
$ErrorActionPreference = 'Stop'
$nativeWorkspace = [IO.Path]::GetFullPath((Get-Location).Path)
$nativeProfile = [IO.Path]::GetFullPath($ProfilePath)
if (-not $nativeProfile.StartsWith($nativeWorkspace + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase) -or -not $nativeProfile.Contains('native-activity')) { throw 'Profile must be this task owned workspace profile' }
# Compile once before Chrome starts; bounded Inspect calls execute this read-only program directly.
$nativeSource = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'native-quick-window-inspect.cs'))
Add-Type -TypeDefinition $nativeSource -OutputAssembly (Join-Path $nativeProfile 'native-quick-window-inspect.exe') -OutputType ConsoleApplication -ReferencedAssemblies @('System.dll', 'System.Management.dll', 'System.Web.Extensions.dll')
