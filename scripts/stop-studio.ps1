# Stops any Motovlog AI Studio backend listening on the given port.
param(
    [int]$Port = 8000
)
$conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($conn) {
    $p = Get-Process -Id $conn.OwningProcess -ErrorAction SilentlyContinue
    if ($p -and $p.ProcessName -match "python") {
        Stop-Process -Id $p.Id -Force
        Write-Host "stopped backend (pid $($p.Id)) on port $Port"
    } else {
        Write-Warning "port $Port is used by $($p.ProcessName) (pid $($p.Id)) - not touching it."
    }
} else {
    Write-Host "nothing listening on port $Port"
}
