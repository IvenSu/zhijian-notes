#requires -Version 7.0
param([switch]$FetchDependencies)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$source = Join-Path $root 'src'
$cache = Join-Path $root 'scripts/build-cache'
$temp = Join-Path $cache 'temp'
[void][IO.Directory]::CreateDirectory($temp)
$env:TEMP = $temp
$env:TMP = $temp
$env:PYTHONDONTWRITEBYTECODE = '1'
$options = @()
if ($FetchDependencies) { $options += '--fetch' }
& python -B (Join-Path $source 'prepare_assets.py') @options
if ($LASTEXITCODE) { throw '准备离线资源失败。' }
$inputs = Get-Content -Raw -LiteralPath (Join-Path $root 'dependencies.json') | ConvertFrom-Json
$version = [IO.Path]::GetFileNameWithoutExtension($inputs.toolchain.file)
$compiler = Join-Path $cache "$version/bin/x86_64-w64-mingw32-clang++.exe"
if (!(Test-Path -LiteralPath $compiler -PathType Leaf)) {
    $archive = Join-Path $root "scripts/dependencies/$version.zip"
    & tar.exe -xf $archive -C $cache
    if ($LASTEXITCODE) { throw '无法解包 C++ 工具链。' }
}
$toolBin = Split-Path -Parent $compiler
$native = Join-Path $cache 'native'
Push-Location -LiteralPath $native
try {
    & (Join-Path $toolBin 'x86_64-w64-mingw32-windres.exe') -c 65001 -i app.rc -o app-resource.o -O coff
    if ($LASTEXITCODE) { throw '无法编译 Windows 资源。' }
    & (Join-Path $toolBin 'x86_64-w64-mingw32-clang.exe') -O2 -DMINIZ_NO_STDIO -DMINIZ_NO_ARCHIVE_WRITING_APIS -c miniz.c -o miniz.o
    if ($LASTEXITCODE) { throw '无法编译离线资源解压模块。' }
    $files = (Get-ChildItem -LiteralPath $source -File -Filter '*.cpp').FullName
    $flags = @('-std=c++20','-O2','-DNDEBUG','-DNOMINMAX','-DUNICODE','-D_UNICODE','-D_WIN32_WINNT=0x0A00',
        '-DMINIZ_NO_STDIO','-DMINIZ_NO_ARCHIVE_WRITING_APIS','-I.','-static','-municode','-mwindows',
        '-ffunction-sections','-fdata-sections','-Wl,--gc-sections','-Wl,--nxcompat','-Wl,--dynamicbase')
    $stagedProgram = Join-Path $native 'ZhijianNotes.exe'
    & $compiler @flags @files app-resource.o miniz.o -lole32 -loleaut32 -luuid -lshlwapi -lshell32 -lurlmon -lcrypt32 -lbcrypt -ladvapi32 '-Wl,-s' -o $stagedProgram
    if ($LASTEXITCODE) { throw '知简笔记编译失败。' }
    $program = Join-Path $root '知简笔记.exe'
    [IO.File]::Move($stagedProgram, $program, $true)
    Get-Item -LiteralPath $program | Select-Object FullName, Length
} finally { Pop-Location }
