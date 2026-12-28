param(
 [string]$OutputDirectory=(Join-Path $PSScriptRoot 'dist'),
 [string]$NodeRuntime,
 [string]$NodeLicense
)
$ErrorActionPreference='Stop'
$src=$PSScriptRoot
$go=(Get-Command go.exe -ErrorAction Stop).Source
$a=Join-Path $OutputDirectory 'RescueAgent-工作机'
$b=Join-Path $OutputDirectory 'RescueAgent-U盘端'
if(Test-Path -LiteralPath $OutputDirectory){throw 'Choose a new output directory to avoid stale files.'}
function Write-RescueTextFile([string]$from,[string]$to,[bool]$bom){
 $text=[IO.File]::ReadAllText($from) -replace '\r?\n',[Environment]::NewLine
 [IO.File]::WriteAllText($to,$text,[Text.UTF8Encoding]::new($bom))
}
Push-Location $src
try{
 $env:GOOS='windows'
 $env:GOARCH='amd64'
 $env:CGO_ENABLED='0'
 & $go mod verify
 if ($LASTEXITCODE -ne 0){throw 'Module verification failed'}
 & $go vet ./cmd/pe ./internal/link
 if ($LASTEXITCODE -ne 0){throw 'Go vet failed'}
 $root=& $go env GOROOT
 $ssh=& $go list -m -f '{{.Dir}}' golang.org/x/crypto
 if ($LASTEXITCODE -ne 0){throw 'SSH library unavailable'}
 $deps=Join-Path $OutputDirectory 'dependencies'
 [void][IO.Directory]::CreateDirectory($deps)
 foreach($name in 'package.json','package-lock.json'){Copy-Item -LiteralPath "$src\$name" -Destination "$deps\$name"}
 & npm.cmd ci --prefix $deps --omit=optional --ignore-scripts --no-audit --no-fund
 if ($LASTEXITCODE -ne 0){throw 'Node dependency installation failed'}
 [void][IO.Directory]::CreateDirectory("$a\app\node_modules")
 [void][IO.Directory]::CreateDirectory($b)
 & $go build -buildvcs=false -trimpath -ldflags '-s -w' -o "$b\RescuePE.exe" ./cmd/pe
 if ($LASTEXITCODE -ne 0){throw 'PE compilation failed'}
 foreach($name in 'link.cjs','model.cjs','work.cjs','ui.html'){
   Copy-Item -LiteralPath "$src\node\$name" -Destination "$a\app\$name"
 }
 foreach($module in 'ssh2','asn1','safer-buffer','bcrypt-pbkdf','tweetnacl'){
   $from=Join-Path $deps "node_modules\$module"
   $to=Join-Path $a "app\node_modules\$module"
   [void][IO.Directory]::CreateDirectory($to)
   foreach($item in 'package.json','LICENSE','lib','index.js','safer.js','dangerous.js','nacl.js','nacl-fast.js'){
     if(Test-Path -LiteralPath "$from\$item"){Copy-Item -LiteralPath "$from\$item" -Destination "$to\$item" -Recurse}
   }
 }
 if ($NodeRuntime){
   if((Get-AuthenticodeSignature -LiteralPath $NodeRuntime).Status -ne 'Valid'){throw 'Invalid Node.js signature'}
   if(!(Test-Path -LiteralPath $NodeLicense -PathType Leaf)){throw 'Supply the matching Node license'}
   [void][IO.Directory]::CreateDirectory("$a\runtime")
   Copy-Item -LiteralPath $NodeRuntime -Destination "$a\runtime\node.exe"
   Copy-Item -LiteralPath $NodeLicense -Destination "$a\runtime\LICENSE.txt"
 }
 Copy-Item -LiteralPath "$root\LICENSE" -Destination "$b\Go-LICENSE.txt"
 Copy-Item -LiteralPath "$ssh\LICENSE" -Destination "$b\SSH-LICENSE.txt"
 Write-RescueTextFile "$src\Start.cmd" "$a\Start.cmd" $false
 Write-RescueTextFile "$src\说明-工作机.txt" "$a\先读我.txt" $true
 Write-RescueTextFile "$src\说明-U盘端.txt" "$b\先读我.txt" $true
 Write-Output $a
 Write-Output $b
}finally{Pop-Location}
