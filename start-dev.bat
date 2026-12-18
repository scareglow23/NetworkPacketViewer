@echo off
rem Startet den Entwicklungsserver (Vite) und öffnet NetworkPacketViewer im Standardbrowser.
cd /d "%~dp0"

if not exist node_modules (
  echo Abhaengigkeiten fehlen, installiere ...
  call npm install || goto :fehler
)

call npm run dev -- --open
goto :eof

:fehler
echo.
echo Fehler beim Installieren der Abhaengigkeiten.
pause
