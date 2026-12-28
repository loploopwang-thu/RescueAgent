$ErrorActionPreference = 'Stop'
$src = $PSScriptRoot
$go = (Get-Command go.exe -ErrorAction Stop).Source
$goroot = & $go env GOROOT
$packages = Join-Path $src 'dist'
[void][IO.Directory]::CreateDirectory($packages)
Push-Location $src
try {
    $env:CGO_ENABLED = '0'
    $env:GOARCH = 'amd64'
    $env:GOOS = 'windows'
    & $go vet ./cmd/pe ./internal/link
    if ($LASTEXITCODE -ne 0) {throw 'Review Go diagnostics before continuing'}
    & $go build -trimpath -buildvcs=false -ldflags '-s -w' -o "$packages\RescuePE.exe" ./cmd/pe
    if ($LASTEXITCODE -ne 0) {throw 'PE compilation failed'}
    node test/api.cjs
    if ($LASTEXITCODE -ne 0) {throw 'API adapter tests failed'}
} finally {Pop-Location}
$a=Join-Path $packages 'RescueAgent-工作机'
$b=Join-Path $packages 'RescueAgent-U盘端'
[void][IO.Directory]::CreateDirectory("$a\app")
[void][IO.Directory]::CreateDirectory("$b\demo")
function Write-RescueTextFile([string]$fromFile,[string]$toFile,[bool]$withMark){
  $txt=[IO.File]::ReadAllText($fromFile) -replace '\r?\n',[Environment]::NewLine
  [IO.File]::WriteAllText($toFile,$txt,[Text.UTF8Encoding]::new($withMark))
}
foreach($n in @('link.cjs','model.cjs','work.cjs','ui.html')){Copy-Item -LiteralPath "$src\node\$n" -Destination "$a\app\$n" -Force}
foreach($n in @('link.cjs','demo.cjs')){Copy-Item -LiteralPath "$src\node\$n" -Destination "$b\demo\$n" -Force}
Copy-Item -LiteralPath "$packages\RescuePE.exe" -Destination "$b\RescuePE.exe" -Force
Copy-Item -LiteralPath "$goroot\LICENSE" -Destination "$b\Go-LICENSE.txt" -Force
Write-RescueTextFile "$src\Start.cmd" "$a\Start.cmd" $false
Write-RescueTextFile "$src\Demo.cmd" "$b\Demo.cmd" $false
if(Test-Path -LiteralPath "$src\说明-工作机.txt"){Write-RescueTextFile "$src\说明-工作机.txt" "$a\先读我.txt" $true}
if(Test-Path -LiteralPath "$src\说明-U盘端.txt"){Write-RescueTextFile "$src\说明-U盘端.txt" "$b\先读我.txt" $true}
Get-ChildItem $packages -Recurse -File | Select-Object Name,Length
