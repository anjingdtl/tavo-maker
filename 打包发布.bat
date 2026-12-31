@echo off
chcp 65001 >nul
title Tavo Maker - Build Distribution Package
echo.
echo   ========================================
echo     Tavo Maker Distribution Builder
echo   ========================================
echo.

set "PROJ_DIR=%~dp0"
if "%PROJ_DIR:~-1%"=="\" set "PROJ_DIR=%PROJ_DIR:~0,-1%"
set "OUTPUT=%PROJ_DIR%\..\TavoMaker-Release"
:: Keep previous releases and stage this build in a fresh directory.
if exist "%OUTPUT%" set "OUTPUT=%OUTPUT%\build_%RANDOM%_%RANDOM%"
if exist "%OUTPUT%" exit /b 1
set "PKG_DIR=%OUTPUT%\TavoMaker"
mkdir "%PKG_DIR%" || exit /b 1
node "%PROJ_DIR%\scripts\bundle-qwen.cjs" --source-release "%PKG_DIR%" || exit /b 1

:: Copy core files
echo   Copying core files...
copy "%PROJ_DIR%\package.json"   "%PKG_DIR%\" >nul || exit /b 1
copy "%PROJ_DIR%\index.html"     "%PKG_DIR%\" >nul || exit /b 1
copy "%PROJ_DIR%\dev.js"         "%PKG_DIR%\" >nul || exit /b 1

:: Copy installer files
echo   Copying installer files...
copy "%PROJ_DIR%\installer.ps1"           "%PKG_DIR%\" >nul || exit /b 1
copy "%PROJ_DIR%\launch.vbs"              "%PKG_DIR%\" >nul || exit /b 1
copy "%PROJ_DIR%\安装 Tavo Maker.vbs"     "%PKG_DIR%\" >nul || exit /b 1

:: Copy source directories
echo   Copying source code...
xcopy "%PROJ_DIR%\src"    "%PKG_DIR%\src\"    /e /i /q >nul || exit /b 1
xcopy "%PROJ_DIR%\assets" "%PKG_DIR%\assets\" /e /i /q >nul || exit /b 1

:: Create ZIP
echo.
echo   Creating ZIP archive...
powershell -NoProfile -Command "$ErrorActionPreference='Stop'; Compress-Archive -LiteralPath $env:PKG_DIR -DestinationPath (Join-Path $env:OUTPUT 'TavoMaker.zip')" || exit /b 1

:: Report
echo.
echo   ========================================
echo     Build Complete!
echo   ========================================
echo.
echo   Output: %OUTPUT%\TavoMaker.zip
echo.
echo   Package contents:
echo     - Core: package.json, index.html, dev.js
echo     - Installer: installer.ps1, launch.vbs, Install Tavo Maker.vbs
echo     - Source: src/, assets/, scripts/, verified CPU runtime in resources/
echo.
echo   User instructions:
echo     1. Extract TavoMaker.zip
echo     2. Double-click "Install Tavo Maker.vbs"
echo     3. Click "One-Click Install" in the setup wizard
echo     4. After installation, double-click the desktop shortcut
echo.
pause
