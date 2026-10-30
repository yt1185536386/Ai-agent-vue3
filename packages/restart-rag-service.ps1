$root = 'D:\selfFile\python\vue3\v3agent\packages'

function Read-EnvFile($path) {
    $vars = @{}
    Get-Content $path -Encoding UTF8 | ForEach-Object {
        if ($_ -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$') {
            $vars[$Matches[1]] = $Matches[2].Trim()
        }
    }
    return $vars
}

$nestEnv = Read-EnvFile (Join-Path $root 'NestJS\.env')
$aiEnv = Read-EnvFile (Join-Path $root 'ai-service\.env')
$jwtSecret = $nestEnv['JWT_SECRET']
$serviceKey = $nestEnv['NESTJS_SERVICE_KEY']

$mvn = 'D:\maven\apache-maven-3.9.16\bin\mvn.cmd'
$rag = Join-Path $root 'rag-service'
# 渠道 key 走环境变量注入:-D 大写下划线系统属性对 ${MODEL_CHANNEL_KEY:} 占位符解析不可靠,
# 实测 -DMODEL_CHANNEL_KEY=bailian 未生效(ModelResolver 回退硬编码),env 变量则稳定命中
$env:MODEL_CHANNEL_KEY = 'bailian'
$out = Join-Path $rag 'dev-out.log'
$err = Join-Path $rag 'dev-err.log'
Start-Process -FilePath $mvn -WorkingDirectory $rag -WindowStyle Hidden `
    -RedirectStandardOutput $out -RedirectStandardError $err `
    -ArgumentList @(
        '-Dmaven.repo.local=D:\maven\repository',
        'spring-boot:run',
        '-Dspring-boot.run.profiles=pgvector',
        "-Dspring-boot.run.jvmArguments=-DGATEWAY_SERVICE_KEY=$serviceKey -DJWT_SECRET=$jwtSecret -DMODEL_CHANNEL_KEY=bailian -DRAG_SERVICE_KEY=$($aiEnv['RAG_SERVICE_KEY']) -DVECTOR_DIMENSION=1024 -DVECTOR_MODE=pgvector -DDB_HOST=localhost -DDB_PORT=5433 -DDB_DATABASE=rag_db -DDB_USERNAME=rag -DDB_PASSWORD=rag"
    )
Write-Host 'rag-service restarted, waiting for port 26016...'
$sw = [System.Diagnostics.Stopwatch]::StartNew()
while ($sw.Elapsed.TotalSeconds -lt 240) {
    if (Get-NetTCPConnection -LocalPort 26016 -State Listen -ErrorAction SilentlyContinue) { Write-Host '26016 LISTENING'; exit 0 }
    Start-Sleep -Seconds 3
}
Write-Warning '26016 not ready in 240s'
exit 1
