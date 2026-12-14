# Стенд ESP32: одноразовая база, одноразовый сервер и одноразовое хозяйство на ЭТОМ компьютере.
# Запуск из любой папки:  powershell -ExecutionPolicy Bypass -File esp\bench\bench.ps1 <команда>
# Команды: check | prepare | start | fence | firmware | flash | status | stop
# Что скрипт НЕ делает никогда: не читает, не создаёт, не меняет и не удаляет server\.env; не собирает и не прошивает окружение esp32dev;
# не обращается ни к какому серверу, кроме 127.0.0.1. Все переменные (DATABASE_URL, JWT_SECRET, NODE_ENV, PORT) живут только в этом окне PowerShell.
param(
  [Parameter(Position = 0)][ValidateSet('check', 'prepare', 'start', 'fence', 'firmware', 'flash', 'status', 'stop')][string]$Cmd = 'check',
  [string]$Ip = '',          # адрес компьютера в Wi-Fi, если скрипт определил его неверно
  [int]$Radius = 30          # полуширина квадратного забора вокруг платы, метров
)
$ErrorActionPreference = 'Stop'
$Repo      = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$Server    = Join-Path $Repo 'server'
$Esp       = Join-Path $Repo 'esp'
$RunDir    = Join-Path $Esp 'local\bench-run'          # рабочая папка сервера: вне server\, значит server\.env сервером НЕ читается; папка в .gitignore
$SketchDir = Join-Path $Esp 'local\qamqor_bench'      # копия скетча с вашим Wi-Fi; папка в .gitignore
$Container = 'qamqor-bench-db'
$DbPort    = 54329
$ApiPort   = 4000
$BenchCode = '90000001'
$State     = Join-Path $RunDir 'state.json'

function Say($m)  { Write-Host $m }
function Ok($m)   { Write-Host ("[ok]    " + $m) -ForegroundColor Green }
function Warn($m) { Write-Host ("[внимание] " + $m) -ForegroundColor Yellow }
function Stop-With($m) { Write-Host ("[СТОП]  " + $m) -ForegroundColor Red; exit 1 }

function Get-State { if (Test-Path $State) { return (Get-Content $State -Raw | ConvertFrom-Json) } else { return ([pscustomobject]@{}) } }
function Save-State($o) { New-Item -ItemType Directory -Force -Path $RunDir | Out-Null; $o | ConvertTo-Json -Depth 5 | Set-Content -Path $State -Encoding UTF8 }
function Set-Field($o, $name, $value) { if ($o.PSObject.Properties[$name]) { $o.$name = $value } else { $o | Add-Member -NotePropertyName $name -NotePropertyValue $value } }

function Test-Ignored($path) {
  & git -C $Repo check-ignore -q -- $path 2>$null
  return ($LASTEXITCODE -eq 0)
}

# Docker: понятные сообщения, если он не установлен или Docker Desktop не запущен. Сам скрипт Docker Desktop НЕ запускает.
function Assert-Docker {
  if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    Stop-With 'Docker не найден. Установите Docker Desktop (docker.com), запустите его и повторите команду.'
  }
  $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  & docker version --format '{{.Server.Version}}' *> $null
  $code = $LASTEXITCODE
  $ErrorActionPreference = $prev
  if ($code -ne 0) {
    Stop-With 'Docker Desktop не запущен. Откройте Docker Desktop, подождите, пока в нём появится «Engine running» (зелёный значок), и повторите ту же команду.'
  }
}

function Assert-LocalHost($url) {
  $h = ([uri]$url).Host
  Say ("База данных, которой пользуется этот стенд: хост = " + $h + ", порт = " + ([uri]$url).Port)
  if ($h -ne 'localhost' -and $h -ne '127.0.0.1' -and $h -ne '::1' -and $h -ne '[::1]') {
    Stop-With ("Хост базы '" + $h + "' не localhost. Дальше не идём: миграции не запускаются.")
  }
}

# Переменные только для этого окна PowerShell (и процессов, которые оно запускает). Файл server\.env не используется.
function Set-BenchEnv {
  $st = Get-State
  if (-not $st.jwt) {
    $bytes = New-Object byte[] 36; (New-Object System.Security.Cryptography.RNGCryptoServiceProvider).GetBytes($bytes)
    Set-Field $st 'jwt' ([Convert]::ToBase64String($bytes)); Save-State $st
  }
  $env:DATABASE_URL = "postgresql://postgres:bench@localhost:$DbPort/qamqor_bench?schema=public"
  $env:JWT_SECRET   = $st.jwt
  $env:NODE_ENV     = 'development'
  $env:PORT         = "$ApiPort"
  Assert-LocalHost $env:DATABASE_URL
}

function Get-PcIp {
  if ($Ip) { return $Ip }
  $c = Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq 'Up' } | Select-Object -First 1
  if (-not $c) { Stop-With 'Не удалось определить адрес компьютера в сети. Выполните ipconfig и запустите команду с -Ip 192.168.x.x' }
  return $c.IPv4Address.IPAddress
}

function Invoke-Api($method, $path, $body, $token) {
  $h = @{}
  if ($token) { $h['Authorization'] = "Bearer $token" }
  $uri = "http://127.0.0.1:$ApiPort$path"
  if ($null -ne $body) { return Invoke-RestMethod -Method $method -Uri $uri -Headers $h -ContentType 'application/json' -Body ($body | ConvertTo-Json -Depth 8) }
  return Invoke-RestMethod -Method $method -Uri $uri -Headers $h
}

# PID может быть переиспользован: «наш» процесс это node с командной строкой, содержащей наш dist\main.js.
function Test-OurServerPid($procId) {
  if (-not $procId) { return $false }
  $p = Get-CimInstance Win32_Process -Filter ("ProcessId=" + [int]$procId) -ErrorAction SilentlyContinue
  if (-not $p) { return $false }
  return ($p.Name -ieq 'node.exe' -and $p.CommandLine -and $p.CommandLine.ToLower().Contains((Join-Path $Server 'dist\main.js').ToLower()))
}

function Test-ServerUp {
  try { Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$ApiPort/health" -TimeoutSec 3 | Out-Null; return $true }
  catch { return ($null -ne $_.Exception.Response) }   # любой ответ HTTP, даже ошибка, значит сервер слушает
}

switch ($Cmd) {

  'check' {
    Say 'Проверка без запуска чего-либо:'
    Say ("  папка проекта: " + $Repo)
    foreach ($p in @($SketchDir, $RunDir)) { if (Test-Ignored $p) { Ok ($p + ' в .gitignore') } else { Stop-With ($p + ' НЕ в .gitignore: стоп') } }
    foreach ($tool in 'node', 'npm', 'pio', 'git') { if (Get-Command $tool -ErrorAction SilentlyContinue) { Ok ($tool + ' найден') } else { Warn ($tool + ' не найден') } }
    if (Test-Path (Join-Path $Server 'node_modules')) { Ok 'server\node_modules есть' } else { Warn 'выполните: cd server; npm install' }
    Ok ('server\.env скрипт не открывает и не меняет (существует ли он, не проверяется)')
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { Warn 'Docker не найден' }
    else { & docker version --format '{{.Server.Version}}' *> $null; if ($LASTEXITCODE -eq 0) { Ok 'Docker Desktop запущен' } else { Warn 'Docker Desktop не запущен (для start он нужен)' } }
    $ErrorActionPreference = $prev
    try { Say ("  адрес компьютера: " + (Get-PcIp)) } catch { Warn 'адрес компьютера не определён' }
    Assert-LocalHost "postgresql://postgres:bench@localhost:$DbPort/qamqor_bench"
  }

  'prepare' {
    if (-not (Test-Ignored $SketchDir)) { Stop-With ($SketchDir + ' не в .gitignore: стоп') }
    $dst = Join-Path $SketchDir 'qamqor_collar.ino'
    if (Test-Path $dst) { Stop-With ('Файл уже есть: ' + $dst + '. Он не перезаписывается (там ваш Wi-Fi). Удалите его сами, если нужна свежая копия.') }
    New-Item -ItemType Directory -Force -Path $SketchDir | Out-Null
    $src = Join-Path $Esp 'qamqor_collar\qamqor_collar.ino'
    $new = (Get-Content $src -Raw -Encoding UTF8) -replace '#define DEVICE_CODE "[0-9]{8}"', ('#define DEVICE_CODE "' + $BenchCode + '"')
    [IO.File]::WriteAllText($dst, $new, (New-Object System.Text.UTF8Encoding($false)))   # UTF-8 БЕЗ метки BOM: компилятор её не принимает
    Ok ('Создана копия: ' + $dst + ' (код ' + $BenchCode + ')')
    Say 'Теперь откройте этот файл и ВРУЧНУЮ впишите ваши WIFI_SSID и WIFI_PASS (строки #define вверху). Свои настоящие файлы esp\local\qamqor_collar скрипт не трогал.'
  }

  'start' {
    Assert-Docker
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    $exists = (& docker ps -a --filter "name=^$Container$" --format '{{.Names}}') -eq $Container
    if ($exists) { & docker start $Container *> $null } else {
      & docker run -d --name $Container -e POSTGRES_PASSWORD=bench -e POSTGRES_DB=qamqor_bench -p "127.0.0.1:${DbPort}:5432" postgres:16 *> $null
    }
    $dockerCode = $LASTEXITCODE
    $ErrorActionPreference = $prev
    if ($dockerCode -ne 0) { Stop-With 'Docker не смог запустить контейнер базы (первый запуск скачивает образ postgres:16, нужен интернет). Смотрите: docker logs qamqor-bench-db' }
    Say 'Жду, пока база проснётся (до 90 секунд)...'
    $good = 0
    for ($i = 0; $i -lt 45 -and $good -lt 2; $i++) {
      Start-Sleep -Seconds 2
      $ErrorActionPreference = 'Continue'
      & docker exec $Container psql -U postgres -d qamqor_bench -c 'select 1' *> $null
      $okq = ($LASTEXITCODE -eq 0)
      $ErrorActionPreference = 'Stop'
      if ($okq) { $good++ } else { $good = 0 }
    }
    if ($good -lt 2) { Stop-With 'База не ответила за 90 секунд. Смотрите: docker logs qamqor-bench-db' }
    Ok 'База отвечает'

    Set-BenchEnv                                         # печатает хост базы и останавливается, если он не localhost
    if (-not (Test-Path (Join-Path $Server 'node_modules'))) { Stop-With 'Нет server\node_modules. Выполните: cd server; npm install' }
    New-Item -ItemType Directory -Force -Path $RunDir | Out-Null
    $prisma = Join-Path $Server 'node_modules\.bin\prisma.cmd'
    Say 'Миграции (в одноразовую базу выше):'
    & $prisma migrate deploy --schema (Join-Path $Server 'prisma\schema.prisma')
    if ($LASTEXITCODE -ne 0) { Stop-With 'Миграции не прошли. Сервер не запускается.' }
    # Всегда пересобираем: старый dist мог остаться от другой версии исходников.
    Say 'Собираю сервер из исходников (npm run build)...'
    Push-Location $Server; npm run build; $b = $LASTEXITCODE; Pop-Location
    if ($b -ne 0) { Stop-With 'Сборка сервера не прошла.' }
    $st = Get-State
    if (Test-OurServerPid $st.serverPid) { Warn 'Сервер уже запущен этим скриптом.' }
    else {
      $log = Join-Path $RunDir 'server.log'; $err = Join-Path $RunDir 'server.err.log'
      $p = Start-Process -FilePath node -ArgumentList ('"' + (Join-Path $Server 'dist\main.js') + '"') -WorkingDirectory $RunDir -PassThru -WindowStyle Hidden -RedirectStandardOutput $log -RedirectStandardError $err
      Set-Field $st 'serverPid' $p.Id; Save-State $st
      Say 'Жду сервер...'
      $up = $false
      for ($i = 0; $i -lt 30 -and -not $up; $i++) { Start-Sleep -Seconds 2; if ($p.HasExited) { break }; $up = Test-ServerUp }
      if (-not $up) { Stop-With ('Сервер не поднялся. Смотрите ' + $err + ' и ' + $log) }
    }
    Ok ("Сервер слушает порт $ApiPort. Windows может спросить про брандмауэр: разрешите «Частные сети».")
    Say ("Лог сервера (окно для наблюдения):  Get-Content '" + (Join-Path $RunDir 'server.log') + "' -Wait -Tail 30")
    Say ("Адрес для прошивки: http://" + (Get-PcIp) + ":$ApiPort/api/v1/device/telemetry")
  }

  'fence' {
    if (-not (Test-ServerUp)) { Stop-With 'Сервер не отвечает. Сначала команда start.' }
    $st = Get-State
    if (-not $st.email) {
      $suffix = -join ((48..57) + (97..122) | Get-Random -Count 8 | ForEach-Object { [char]$_ })
      Set-Field $st 'email' ("bench$suffix@example.com"); Set-Field $st 'password' (-join ((48..57) + (97..122) + (65..90) | Get-Random -Count 16 | ForEach-Object { [char]$_ }))
      Save-State $st
      $r = Invoke-Api 'Post' '/api/v1/auth/register' @{ email = $st.email; password = $st.password; fullName = 'Bench Owner'; farmName = 'Bench farm' } $null
      Ok 'Создан одноразовый владелец и хозяйство (данные в esp\local\bench-run\state.json).'
    }
    $token = (Invoke-Api 'Post' '/api/v1/auth/login' @{ email = $st.email; password = $st.password } $null).token
    if (-not $st.animalId) {
      $a = Invoke-Api 'Post' '/api/v1/animals' @{ name = 'Bench cow'; tag = 'BENCH-1'; species = 'CATTLE' } $token
      Set-Field $st 'animalId' $a.id; Save-State $st
      Ok 'Создано животное.'
    }
    if (-not $st.claimed) {
      Invoke-Api 'Post' '/api/v1/devices' @{ code = $BenchCode; animalId = $st.animalId } $token | Out-Null
      Set-Field $st 'claimed' $true; Save-State $st
      Ok ("Ошейник с кодом $BenchCode привязан к животному.")
    }
    Say 'Жду первую позицию с платы (до 10 минут). Плата должна быть включена, в Wi-Fi и около окна, чтобы GPS увидел спутники...'
    $lat = $null; $lng = $null
    for ($i = 0; $i -lt 60 -and $null -eq $lat; $i++) {
      $list = Invoke-Api 'Get' '/api/v1/animals' $null $token
      $me = @($list) | Where-Object { $_.id -eq $st.animalId } | Select-Object -First 1
      if ($me -and $null -ne $me.lat) { $lat = [double]$me.lat; $lng = [double]$me.lng } else { Start-Sleep -Seconds 10 }
    }
    if ($null -eq $lat) { Stop-With 'Позиция с платы не пришла. Проверьте лог платы (нужны строки [http] ok и годный GPS) и повторите fence.' }
    Ok ("Позиция платы получена (координаты на экран не выводятся).")
    $dLat = $Radius / 111195.0; $dLng = $Radius / (111195.0 * [Math]::Cos($lat * [Math]::PI / 180))
    $ring = @(@(($lng - $dLng), ($lat - $dLat)), @(($lng + $dLng), ($lat - $dLat)), @(($lng + $dLng), ($lat + $dLat)), @(($lng - $dLng), ($lat + $dLat)), @(($lng - $dLng), ($lat - $dLat)))
    $g = Invoke-Api 'Post' '/api/v1/geofences' @{ name = 'Bench pen'; polygon = @{ type = 'Polygon'; coordinates = @(, $ring) }; animalIds = @($st.animalId) } $token
    Ok ("Забор создан: квадрат " + (2 * $Radius) + " x " + (2 * $Radius) + " м, плата в центре.")
    Say ("Если плата уже была включена до этой команды, нажмите на ней кнопку EN (сброс) или ждите до 5 минут: пока забора не было, она спала. Потом возьмите ноутбук и плату (USB), отойдите на " + ($Radius + 10) + " м от места старта и смотрите лог платы.")
  }

  'firmware' {
    $ino = Join-Path $SketchDir 'qamqor_collar.ino'
    if (-not (Test-Path $ino)) { Stop-With 'Нет копии скетча. Сначала: bench.ps1 prepare' }
    $raw = [IO.File]::ReadAllBytes($ino)
    if ($raw.Length -ge 3 -and $raw[0] -eq 0xEF -and $raw[1] -eq 0xBB -and $raw[2] -eq 0xBF) {   # редактор добавил метку BOM: компилятор на ней падает, убираем
      [IO.File]::WriteAllBytes($ino, $raw[3..($raw.Length - 1)]); Warn 'Убрана метка BOM в начале файла скетча.'
    }
    $txt = Get-Content $ino -Raw -Encoding UTF8
    if ($txt -match 'YOUR_WIFI' -or $txt -match 'YOUR_PASSWORD') { Stop-With 'В копии скетча ещё стоят YOUR_WIFI / YOUR_PASSWORD. Впишите свой Wi-Fi вручную.' }
    if ($txt -notmatch ('#define DEVICE_CODE "' + $BenchCode + '"')) { Stop-With ('В копии скетча DEVICE_CODE не ' + $BenchCode + '.') }
    $url = "http://" + (Get-PcIp) + ":$ApiPort/api/v1/device/telemetry"
    $env:QAMQOR_BENCH_URL = $url
    $env:PLATFORMIO_SRC_DIR = 'local/qamqor_bench'
    if (-not $env:PLATFORMIO_CORE_DIR -and (Test-Path 'C:\pio_core')) { $env:PLATFORMIO_CORE_DIR = 'C:/pio_core' }
    Push-Location $Esp
    try {
      & pio run -e bench
      if ($LASTEXITCODE -ne 0) { Stop-With 'Сборка не прошла.' }
      $bytes = [IO.File]::ReadAllBytes((Join-Path $Esp '.pio\build\bench\firmware.elf'))
      $text = [Text.Encoding]::GetEncoding(28591).GetString($bytes)
      $found = @([regex]::Matches($text, 'https?://[\x21-\x7e]{5,90}') | ForEach-Object { $_.Value } | Where-Object { $_ -match 'api/v1/device' } | Sort-Object -Unique)
      Say ('Адреса сервера в прошивке: ' + ($found -join ', '))
      if ($found.Count -ne 1 -or $found[0] -ne $url) { Stop-With 'В прошивке не один адрес или он не ваш. НЕ ПРОШИВАТЬ.' }
      if ($text -match 'onrender\.com') { Stop-With 'В прошивке есть onrender.com. НЕ ПРОШИВАТЬ.' }
      Ok 'Адрес в прошивке один и он ваш. Дальше: flash.'
    } finally { Pop-Location }
  }

  'flash' {
    $url = "http://" + (Get-PcIp) + ":$ApiPort/api/v1/device/telemetry"
    $env:QAMQOR_BENCH_URL = $url
    $env:PLATFORMIO_SRC_DIR = 'local/qamqor_bench'
    if (-not $env:PLATFORMIO_CORE_DIR -and (Test-Path 'C:\pio_core')) { $env:PLATFORMIO_CORE_DIR = 'C:/pio_core' }
    Say 'Прошивается ТОЛЬКО окружение bench. Актуаторы должны быть отключены (см. инструкцию, шаг 1).'
    Push-Location $Esp
    try { & pio run -e bench -t upload } finally { Pop-Location }
    if ($LASTEXITCODE -ne 0) { Stop-With 'Прошивка не прошла.' }
    Ok 'Готово. Смотрите лог платы: pio device monitor (скорость 115200).'
  }

  'status' {
    $st = Get-State
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    $c = & docker ps --filter "name=^$Container$" --format '{{.Status}}' 2>$null
    $ErrorActionPreference = $prev
    Say ("База: " + $(if ($c) { $c } else { 'не запущена' }))
    Say ("Сервер: " + $(if (Test-OurServerPid $st.serverPid) { 'работает' } else { 'не запущен' }))
  }

  'stop' {
    $st = Get-State
    if (Test-OurServerPid $st.serverPid) { Stop-Process -Id $st.serverPid -Force; Ok 'Сервер остановлен.' }
    elseif ($st.serverPid) { Warn ('Процесс ' + $st.serverPid + ' не наш сервер (другой процесс или уже завершён): не трогаю.') }
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    if (Get-Command docker -ErrorAction SilentlyContinue) {
      & docker version --format '{{.Server.Version}}' *> $null
      if ($LASTEXITCODE -eq 0) { & docker rm -f $Container *> $null; Ok 'Контейнер базы удалён вместе с данными.' }
      else { Warn 'Docker Desktop не запущен: контейнер (если он был) удалите потом командой stop ещё раз.' }
    }
    $ErrorActionPreference = $prev
    if (Test-Path $State) { Remove-Item $State -Force }
    Ok 'server\.env не тронут. Прошивка esp32dev не собиралась и не прошивалась.'
  }
}
