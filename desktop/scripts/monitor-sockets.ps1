# Records every TCP/UDP socket owned by any MobiScribeSync.exe process (main, renderer, GPU, network service, …)
# for $Seconds, sampling every 200 ms. OS-level: catches native code that Chromium's NetLog can't see.
param([string]$Out, [int]$Seconds = 60)
$seen = @{}
$deadline = (Get-Date).AddSeconds($Seconds)
while ((Get-Date) -lt $deadline) {
  $procs = @{}
  foreach ($p in @(Get-CimInstance Win32_Process -Filter "Name='MobiScribeSync.exe'" -ErrorAction SilentlyContinue)) {
    $t = 'main'; if ($p.CommandLine -match '--type=([\w-]+)') { $t = $Matches[1] }
    if ($p.CommandLine -match '--utility-sub-type=([\w.]+)') { $t += ':' + $Matches[1] }
    $procs[[int]$p.ProcessId] = $t
  }
  if ($procs.Count -gt 0) {
    foreach ($c in @(Get-NetTCPConnection -ErrorAction SilentlyContinue | Where-Object { $procs.ContainsKey([int]$_.OwningProcess) })) {
      $seen["tcp [$($procs[[int]$c.OwningProcess])] $($c.LocalAddress):$($c.LocalPort) -> $($c.RemoteAddress):$($c.RemotePort) $($c.State)"] = 1
    }
    foreach ($u in @(Get-NetUDPEndpoint -ErrorAction SilentlyContinue | Where-Object { $procs.ContainsKey([int]$_.OwningProcess) })) {
      $seen["udp [$($procs[[int]$u.OwningProcess])] $($u.LocalAddress):$($u.LocalPort)"] = 1
    }
  }
  Start-Sleep -Milliseconds 200
}
ConvertTo-Json -InputObject @($seen.Keys | Sort-Object) | Set-Content -Path $Out
