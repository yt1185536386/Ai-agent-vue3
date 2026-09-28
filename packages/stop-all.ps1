# 一键停止 v3agent 全部相关服务：应用进程 + redis / MySQL 服务
# 用法: powershell -ExecutionPolicy Bypass -File packages\stop-all.ps1
# 说明: redis 与 MySQLEric 均为手动启动模式，停止后不会自行拉起；
#       下次开发用 packages\start-all-detached.ps1 一键全部拉起。

# ========== 0. 提权守卫（停止 redis / MySQL 服务需要管理员） ==========
$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$isAdmin = (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
    Write-Host '需要管理员权限，正在重新以管理员身份启动本脚本...'
    Start-Process powershell -Verb RunAs -ArgumentList '-ExecutionPolicy','Bypass','-File',$PSCommandPath
    exit
}

$ErrorActionPreference = 'SilentlyContinue'

# ========== 1. 停止应用服务（按端口杀进程树） ==========
# 26010 ai-service / 26011 NestJS / 26012 Vue 前端 / 26013 管理端 UI
# 26015 model-gateway / 26016 rag-service
$ports = @(26010, 26011, 26012, 26013, 26015, 26016)
foreach ($p in $ports) {
    $conns = Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue
    foreach ($c in $conns) {
        Write-Host "停止端口 $p 监听进程 PID=$($c.OwningProcess)"
        & taskkill /PID $c.OwningProcess /T /F | Out-Null
    }
}

# ========== 2. 清理残留父进程（防止 --watch/--reload 自动重拉） ==========
# 只杀监听端口的子进程时，nest --watch / uvicorn --reload / spring-boot:run
# 的父进程仍存活会重新拉起实例，必须一并清掉。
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

# ========== 3. 停止基础设施服务（redis / MySQL） ==========
foreach ($svcName in @('redis', 'MySQLEric')) {
    $svc = Get-Service -Name $svcName -ErrorAction SilentlyContinue
    if ($null -eq $svc) { Write-Warning "服务 $svcName 不存在，跳过"; continue }
    if ($svc.Status -eq 'Running') {
        Write-Host "停止服务 $svcName ..."
        Stop-Service -Name $svcName -Force -ErrorAction SilentlyContinue
        Start-Sleep -Seconds 1
        $svc.Refresh()
        if ($svc.Status -eq 'Stopped') { Write-Host "  $svcName 已停止" }
        else { Write-Warning "  $svcName 停止异常，当前状态: $($svc.Status)（可手动执行 net stop $svcName）" }
    } else {
        Write-Host "服务 $svcName 未在运行"
    }
}

# ========== 4. 复核 ==========
Start-Sleep -Seconds 1
Write-Host ''
Write-Host '===== 停止结果复核 ====='
$leftPorts = @()
foreach ($p in $ports) {
    if (Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue) { $leftPorts += $p }
}
if ($leftPorts.Count -eq 0) { Write-Host '应用端口 26010-26016: 全部已释放' }
else { Write-Warning "仍有端口在监听: $($leftPorts -join ', ')" }

foreach ($svcName in @('redis', 'MySQLEric')) {
    $svc = Get-Service -Name $svcName -ErrorAction SilentlyContinue
    if ($svc) { Write-Host "服务 $svcName : $($svc.Status)" }
}
Write-Host ''
Write-Host '全部相关服务已停止。'
