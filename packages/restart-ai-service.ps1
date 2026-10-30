# 分离重启 ai-service(26010),命令与 start-all-detached.ps1 第 3 步一致
$wd = 'D:\selfFile\python\vue3\v3agent\packages\ai-service'
Start-Process -FilePath 'powershell' -WorkingDirectory $wd -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $wd 'dev-out.log') `
    -RedirectStandardError (Join-Path $wd 'dev-err.log') `
    -ArgumentList @('-Command', '& .\.venv\Scripts\activate; python -m uvicorn app.main:app --loop app.win_selector_loop:selector_loop --host 127.0.0.1 --port 26010')
Write-Host 'ai-service started, waiting for 26010...'
$sw = [System.Diagnostics.Stopwatch]::StartNew()
while ($sw.Elapsed.TotalSeconds -lt 120) {
    if (Get-NetTCPConnection -LocalPort 26010 -State Listen -ErrorAction SilentlyContinue) { Write-Host '26010 LISTENING'; exit 0 }
    Start-Sleep -Seconds 3
}
Write-Warning '26010 not ready in 120s'
exit 1
