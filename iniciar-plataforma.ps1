# Inicia a plataforma Realm Tabletop: backend (porta 3001) e frontend (porta 5173).
# Cada um roda numa janela propria que reinicia sozinha se cair. Mantenha as duas janelas abertas.
$ErrorActionPreference = 'SilentlyContinue'
$repo = Split-Path -Parent $MyInvocation.MyCommand.Path

# Pasta de configuracao (a que contem RealmTabletop\config.json). Ordem: variavel REALM_APPDATA; pasta do pacote do
# aplicativo Claude (quando a plataforma foi configurada por ele); o APPDATA normal do Windows.
$candidates = @()
if ($env:REALM_APPDATA) { $candidates += $env:REALM_APPDATA }
$candidates += Get-ChildItem (Join-Path $env:LOCALAPPDATA 'Packages\Claude_*\LocalCache\Roaming') -Directory | ForEach-Object { $_.FullName }
$candidates += $env:APPDATA
$appData = $candidates | Where-Object { Test-Path (Join-Path $_ 'RealmTabletop\config.json') } | Select-Object -First 1

# Sem configuracao externa, so inicia se o banco local da instalacao ja existir (criado por npm run db:init).
if (-not $appData) {
  if (-not (Test-Path (Join-Path $repo 'backend\data\realm-tabletop.sqlite'))) {
    Write-Host 'Banco nao encontrado. Na primeira vez, rode: cd backend ; npm install ; npm run db:init  (veja o README.md). Nada foi iniciado.' -ForegroundColor Red
    exit 1
  }
  $appData = $env:APPDATA
}

# Libera as portas da plataforma (so processos que estiverem ocupando 3001 e 5173).
foreach ($port in @(3001, 5173)) {
  Get-NetTCPConnection -State Listen | Where-Object { $_.LocalPort -eq $port } | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }
}
Start-Sleep -Seconds 2

Start-Process powershell -ArgumentList '-NoExit', '-Command', "`$env:APPDATA = '$appData'; cd '$repo\backend'; while (`$true) { node --import tsx src/server.ts; Write-Host 'Backend caiu. Reiniciando em 5 s...' -ForegroundColor Yellow; Start-Sleep -Seconds 5 }"
Start-Process powershell -ArgumentList '-NoExit', '-Command', "cd '$repo\frontend'; while (`$true) { node node_modules\vite\bin\vite.js --port 5173 --strictPort; Write-Host 'Frontend caiu. Reiniciando em 3 s...' -ForegroundColor Yellow; Start-Sleep -Seconds 3 }"

Start-Sleep -Seconds 12
Start-Process 'http://localhost:5173'
Write-Host 'Plataforma iniciada em http://localhost:5173. Mantenha as duas janelas abertas.' -ForegroundColor Green
