$ErrorActionPreference = 'Stop'

function Require-Tool($Name, $Hint) {
    if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
        Write-Error "required tool '$Name' was not found on PATH. $Hint"
    }
}

function Require-AnyTool($Names, $Hint) {
    foreach ($Name in $Names) {
        if (Get-Command $Name -ErrorAction SilentlyContinue) {
            return
        }
    }
    Write-Error "required tool group was not found on PATH: $($Names -join ', '). $Hint"
}

function Add-PathDirectory($Path) {
    if ($Path -and (Test-Path $Path)) {
        $resolved = (Resolve-Path $Path).Path
        $paths = $env:PATH -split ';'
        if ($paths -notcontains $resolved) {
            $env:PATH = "$resolved;$env:PATH"
        }
    }
}

$RootDir = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$Script = Join-Path $RootDir 'build\web\build-web.sh'

Add-PathDirectory $env:VICE_WEB_POSIX_BIN
Add-PathDirectory 'C:\Program Files\Git\bin'
Add-PathDirectory 'C:\Program Files\Git\usr\bin'
Add-PathDirectory 'C:\msys64\usr\bin'

Require-Tool 'emcc' 'Install and activate the Emscripten SDK.'
Require-Tool 'emconfigure' 'Install and activate the Emscripten SDK.'
Require-Tool 'emmake' 'Install and activate the Emscripten SDK.'
Require-Tool 'node' 'Install Node.js so the deterministic runtime-data bundle can be prepared.'
Require-Tool 'sh' 'Run from an Emscripten/MSYS2/Git Bash environment that can execute autotools configure scripts.'
Require-Tool 'make' 'Install MSYS2/Git build tools and make sure their bin directory is on PATH.'
Require-AnyTool @('flex', 'lex') 'Install flex or lex and make sure it is on PATH.'
Require-AnyTool @('byacc', 'yacc', 'bison') 'Install byacc, yacc, or bison and make sure it is on PATH.'
Require-AnyTool @('xa', 'xa65') 'Install the xa assembler and make sure it is on PATH.'

& sh $Script
exit $LASTEXITCODE
