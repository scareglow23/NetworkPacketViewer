@echo off
rem Oeffnet den NetworkPacketViewer fuer Video-Aufnahmen in einem eigenen Edge-Fenster.
rem Das sichtbare Fenster (inkl. Titelleiste) ist genau 1920x1080 (Full HD, 16:9) bei 100 %% Skalierung.
rem Fenstergroesse 1936x1088 = 1920x1080 sichtbar + unsichtbare Windows-Raender (8 px links/rechts/unten).

setlocal
set "EDGE=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if not exist "%EDGE%" set "EDGE=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"

rem Immer die aktuelle Version bauen
pushd "%~dp0"
echo Baue den NetworkPacketViewer neu ...
call npm run build
if errorlevel 1 (
  popd
  echo.
  echo Build fehlgeschlagen - siehe Meldungen oben.
  pause
  exit /b 1
)
popd

set "HTML=%~dp0dist\index.html"

rem Eigenes Profil, damit die Fenstergroesse auch gilt, wenn Edge schon laeuft.
set "PROFIL=%LOCALAPPDATA%\PacketViewerVideo"

start "" "%EDGE%" --user-data-dir="%PROFIL%" --no-first-run --app="file:///%HTML:\=/%" --window-size=1936,1088 --window-position=100,100
endlocal
