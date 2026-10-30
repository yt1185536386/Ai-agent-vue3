# 启动 v3agent 全部常驻服务（分离进程，避免 Bash 后台任务被每 turn 杀掉）
# ========== 0. 提权守卫（启停 redis / MySQL 服务需要管理员） ==========
$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$isAdmin = (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
    Write-Host '需要管理员权限，正在重新以管理员身份启动本脚本...'
    Start-Process powershell -Verb RunAs -ArgumentList '-ExecutionPolicy','Bypass','-File',$PSCommandPath
    exit
}

$root = 'D:\selfFile\python\vue3\v3agent\packages'

# ========== 1. 启动基础设施服务（redis / MySQL，手动启动模式） ==========
# 两个服务均已设为 Manual（个人笔记本不开机自启，省资源），由本脚本按需拉起。
$infraServices = @('redis', 'MySQLEric')
foreach ($svcName in $infraServices) {
    $svc = Get-Service -Name $svcName -ErrorAction SilentlyContinue
    if ($null -eq $svc) { Write-Warning "服务 $svcName 不存在，跳过"; continue }
    if ($svc.Status -eq 'Running') {
        Write-Host "服务 $svcName 已在运行"
    } else {
        Write-Host "启动服务 $svcName ..."
        Start-Service -Name $svcName
    }
}
# 等端口就绪：redis 6379 / MySQL 3306
foreach ($port in @(6379, 3306)) {
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $ok = $false
    while ($sw.Elapsed.TotalSeconds -lt 30) {
        if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) { $ok = $true; break }
        Start-Sleep -Milliseconds 500
    }
    if ($ok) { Write-Host "基础设施端口 $port 已就绪" }
    else { Write-Warning "端口 $port 未在 30 秒内就绪（对应服务可能启动失败，请检查 Windows 服务管理器）" }
}

# ========== 1b. 启动 rag-postgres(Postgres+pgvector :5433:rag_db/ai_checkpoints/ai_rag) ==========
# 向量类内容统一存 PG:rag-service 向量库 + ai-service checkpoints + ai-service 内置 RAG chunks
$docker = Get-Command docker -ErrorAction SilentlyContinue
if ($docker) {
    Write-Host '启动 rag-postgres 容器(5433)...'
    & docker compose -f (Join-Path $root 'rag-service\docker-compose.yml') up -d
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $pgOk = $false
    while ($sw.Elapsed.TotalSeconds -lt 60) {
        if (Get-NetTCPConnection -LocalPort 5433 -State Listen -ErrorAction SilentlyContinue) { $pgOk = $true; break }
        Start-Sleep -Milliseconds 500
    }
    if ($pgOk) { Write-Host 'rag-postgres (5433) 已就绪' }
    else { Write-Warning 'rag-postgres 端口 5433 未就绪(检查 Docker Desktop 是否在运行 / docker compose 日志)' }
} else {
    Write-Warning '未检测到 docker,跳过 rag-postgres;ai-service checkpoints/RAG 与 rag-service 向量检索将不可用'
}

# ========== 2. 清理残留进程（治本：防止 watch 僵尸进程抢端口） ==========
# 历史教训：只杀监听端口的子进程会让 nest --watch / uvicorn --reload 的
# 父进程存活并自动重拉实例，新旧互抢导致 EADDRINUSE 死循环。
$ports = @(26010, 26011, 26012, 26013, 26015, 26016)

# 2a. 杀掉当前占用这些端口的进程树
foreach ($p in $ports) {
    $conns = Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue
    foreach ($c in $conns) {
        Write-Host "清理端口 $p 占用进程 PID=$($c.OwningProcess)"
        & taskkill /PID $c.OwningProcess /T /F | Out-Null
    }
}

# 2b. 杀掉本项目残留的 node(nest --watch / vite / npm 子进程)、
#     python(uvicorn --reload 父进程)、java(spring-boot:run)
$patterns = @(
    @{ Name = 'node';   Like = '*v3agent*packages*' },
    @{ Name = 'python'; Like = '*uvicorn*app.main*' },
    @{ Name = 'java';   Like = '*v3agent*' },
    @{ Name = 'cmd';    Like = '*spring-boot:run*' }
)
foreach ($pat in $patterns) {
    Get-CimInstance Win32_Process -Filter "Name='$($pat.Name).exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -like $pat.Like } |
        ForEach-Object {
            Write-Host "清理残留进程 $($pat.Name).exe PID=$($_.ProcessId)"
            & taskkill /PID $_.ProcessId /T /F | Out-Null
        }
}
Start-Sleep -Seconds 2

function Read-EnvFile($path) {
    $vars = @{}
    Get-Content $path -Encoding UTF8 | ForEach-Object {
        if ($_ -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$') {
            $vars[$Matches[1]] = $Matches[2].Trim()
        }
    }
    return $vars
}

function Start-ServiceProcess($name, $wd, $cmd, $argList) {
    $out = Join-Path $wd 'dev-out.log'
    $err = Join-Path $wd 'dev-err.log'
    Write-Host "正在启动 $name ... 日志: $out / $err"
    Start-Process -FilePath $cmd -ArgumentList $argList -WorkingDirectory $wd -RedirectStandardOutput $out -RedirectStandardError $err -WindowStyle Hidden
}

function Wait-Port {
    param($Port, $TimeoutSeconds = 180)
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    while ($sw.Elapsed.TotalSeconds -lt $TimeoutSeconds) {
        try {
            $conn = New-Object System.Net.Sockets.TcpClient('localhost', $Port)
            if ($conn.Connected) {
                $conn.Close()
                return $true
            }
        } catch {}
        Start-Sleep -Milliseconds 500
    }
    return $false
}

$nestEnv = Read-EnvFile (Join-Path $root 'NestJS\.env')
$jwtSecret = $nestEnv['JWT_SECRET']
$serviceKey = $nestEnv['NESTJS_SERVICE_KEY']
$modelName = $nestEnv['MODEL_NAME']
# 渠道真实密钥只存放在 model-gateway/.env(被 .gitignore 忽略),
# 历史上曾明文提交进 git 已泄露,严禁再写回任何被跟踪文件
$gwEnv = Read-EnvFile (Join-Path $root 'model-gateway\.env')

$mvn = 'D:\maven\apache-maven-3.9.16\bin\mvn.cmd'

# 3. ai-service (26010)
#    --loop 选 SelectorEventLoop 工厂:psycopg 异步(checkpoint/AsyncPostgresSaver)
#    不兼容 Windows 默认 Proactor;--reload 在 Windows 会挂死,一律不开
Start-ServiceProcess 'ai-service' (Join-Path $root 'ai-service') 'powershell' @(
    '-Command', '& .\.venv\Scripts\activate; python -m uvicorn app.main:app --loop app.win_selector_loop:selector_loop --host 127.0.0.1 --port 26010'
)

# 4. NestJS (26011) —— REDIS_ENABLED=true: 登录防爆破走 Redis(与 model-gateway 同一实例)
$env:REDIS_ENABLED = 'true'
Start-ServiceProcess 'NestJS' (Join-Path $root 'NestJS') 'cmd' @('/c', 'npm run start:dev')

# 5. my-vue-app-ts (26012)
Start-ServiceProcess 'my-vue-app-ts' (Join-Path $root 'my-vue-app-ts') 'cmd' @('/c', 'npm run dev')

# 6. ServerManegeUI (26013)
Start-ServiceProcess 'ServerManegeUI' (Join-Path $root 'ServerManegeUI') 'cmd' @('/c', 'npm run dev')

$mg = Join-Path $root 'model-gateway'
$env:DB_HOST = $nestEnv['DB_HOST']
$env:DB_PORT = $nestEnv['DB_PORT']
$env:DB_USERNAME = $nestEnv['DB_USERNAME']
$env:DB_PASSWORD = $nestEnv['DB_PASSWORD']
$env:DB_DATABASE = $nestEnv['DB_DATABASE']
$env:GATEWAY_SERVICE_KEY = $serviceKey
$env:JWT_SECRET = $jwtSecret
$env:CHANNEL_COMPANY_BASE_URL = 'http://172.18.200.114:3000/v1'
$env:CHANNEL_COMPANY_API_KEY  = $gwEnv['CHANNEL_COMPANY_API_KEY']
$env:CHANNEL_COMPANY_MODELS   = $modelName
$env:CHANNEL_BAILIAN_BASE_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1'
$env:CHANNEL_BAILIAN_API_KEY  = $gwEnv['CHANNEL_BAILIAN_API_KEY']
$env:CHANNEL_BAILIAN_MODELS   = 'qwen-plus,text-embedding-v3'

# 7. model-gateway (26015) - mysql profile
Start-ServiceProcess 'model-gateway' $mg $mvn @(
    '-Dmaven.repo.local=D:\maven\repository',
    'spring-boot:run',
    '-Dspring-boot.run.profiles=mysql',
    "-Dspring-boot.run.jvmArguments=-Dgateway.jwt.secret=$jwtSecret -Dgateway.service-key=$serviceKey -Dgateway.redis.enabled=true"
)

# 8. rag-service (26016) —— 向量存储统一切 pgvector(rag-postgres :5433/rag_db)
#    -DDB_* 显式注入:压掉脚本为 model-gateway 设置的同名 MySQL 环境变量继承
#    (application-pgvector.yml 用 ${DB_*:} 占位,环境变量优先级高于默认值,会连错库)
#    没有RAG_SERVICE_KEY rag-service 的 X-Service-Key 内部鉴权分支永不放行,检索会 401
$rag = Join-Path $root 'rag-service'
# MODEL_CHANNEL_KEY 同时以环境变量注入:-D 大写下划线系统属性对 ${MODEL_CHANNEL_KEY:}
# 占位符解析不可靠(实测未生效,ModelResolver 回退硬编码 text-embedding-v3)
$env:MODEL_CHANNEL_KEY = 'bailian'
$aiEnv = Read-EnvFile (Join-Path $root 'ai-service\.env')
Start-ServiceProcess 'rag-service' $rag $mvn @(
    '-Dmaven.repo.local=D:\maven\repository',
    'spring-boot:run',
    '-Dspring-boot.run.profiles=pgvector',
    "-Dspring-boot.run.jvmArguments=-DGATEWAY_SERVICE_KEY=$serviceKey -DJWT_SECRET=$jwtSecret -DMODEL_CHANNEL_KEY=bailian -DRAG_SERVICE_KEY=$($aiEnv['RAG_SERVICE_KEY']) -DVECTOR_DIMENSION=1024 -DVECTOR_MODE=pgvector -DDB_HOST=localhost -DDB_PORT=5433 -DDB_DATABASE=rag_db -DDB_USERNAME=rag -DDB_PASSWORD=rag"
)

# 9. 公共知识库 Python RAG (26020) —— D:\selfFile\python\RAG
#    ai-service 的 PUBLIC_KB_BASE_URL 指向它;接口契约与内部知识库一致(/api/rag/search + X-Service-Key)
$publicRag = 'D:\selfFile\python\RAG'
Start-ServiceProcess 'public-rag' $publicRag 'C:\Users\Eric_Y\AppData\Local\Programs\Python\Python311\python.exe' @(
    '-m', 'uvicorn', 'app.main:app', '--host', '0.0.0.0', '--port', '26020', '--reload'
)

Write-Host ''
Write-Host '等待 Java 服务就绪...'
if (-not (Wait-Port -Port 26015 -TimeoutSeconds 240)) {
    Write-Warning 'model-gateway (26015) 未在 240 秒内就绪，请检查 D:\selfFile\python\vue3\v3agent\packages\model-gateway\dev-err.log'
} else {
    Write-Host 'model-gateway (26015) 已就绪'
}

if (-not (Wait-Port -Port 26016 -TimeoutSeconds 240)) {
    Write-Warning 'rag-service (26016) 未在 240 秒内就绪，请检查 D:\selfFile\python\vue3\v3agent\packages\rag-service\dev-err.log'
} else {
    Write-Host 'rag-service (26016) 已就绪'
}

if (-not (Wait-Port -Port 26020 -TimeoutSeconds 120)) {
    Write-Warning '公共知识库 (26020) 未在 120 秒内就绪，请检查 D:\selfFile\python\RAG\dev-err.log'
} else {
    Write-Host '公共知识库 (26020) 已就绪'
}

Write-Host ''
Write-Host '全部服务已分离启动，请等待 10-20 秒后访问:'
Write-Host '  基础设施: redis(6379) + MySQL(3306) 已随本脚本启动'
Write-Host '  业务端 http://localhost:26012'
Write-Host '  管理端 http://localhost:26013'
Write-Host '  NestJS  http://localhost:26011'
Write-Host '  ai-service http://localhost:26010'
Write-Host '  model-gateway http://localhost:26015'
Write-Host '  rag-service http://localhost:26016'
Write-Host '  公共知识库(Python RAG) http://localhost:26020'
