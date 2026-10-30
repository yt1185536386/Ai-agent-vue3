# 仅做清理:杀掉 26010(ai-service) 与 26016(rag-service) 的进程树及残留父进程
foreach ($p in @(26010, 26016)) {
    $conns = Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue
    foreach ($c in $conns) {
        & taskkill /PID $c.OwningProcess /T /F | Out-Null
    }
}
Get-CimInstance Win32_Process -Filter "Name='cmd.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like '*spring-boot:run*' -and $_.CommandLine -like '*rag*' } |
    ForEach-Object { & taskkill /PID $_.ProcessId /T /F | Out-Null }
Start-Sleep -Seconds 2
'cleanup done' | Out-File -Encoding utf8 "$PSScriptRoot\restart-cleanup.flag"
