const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const path = require('path');
const { pathToFileURL } = require('node:url');
const { saveExport, isWorkspaceUrl, assertWorkspace } = require('./desktop-files');
const workspace = path.join(__dirname, '../../index.html');
const workspaceUrl = pathToFileURL(workspace).href;
const { registerGrokIpc, bindWindow, shutdownGrok } = require('./grok');
const { QwenEngine } = require('./qwen-engine');
const { relativeDir, developmentDir } = require('./qwen-runtime');

let mainWindow, localModel, shutdown;

function sendToWorkspace(channel, data) {
    const contents = mainWindow?.webContents;
    if (contents && !contents.isDestroyed() && isWorkspaceUrl(contents.getURL(), workspaceUrl)) {
        contents.send(channel, data);
    }
}

function handleLocal(channel, fn) {
    ipcMain.handle('local-qwen:' + channel, (event, argument) => {
        assertWorkspace(event, mainWindow, workspaceUrl);
        return fn(argument);
    });
}

async function registerLocalModel() {
    const dir = path.join(app.getPath('userData'), 'local-models', 'qwen-0.5b');
    const runtime = app.isPackaged ? path.join(process.resourcesPath, relativeDir)
        : developmentDir(path.resolve(__dirname, '../..'));
    localModel = new QwenEngine(dir, runtime, status => sendToWorkspace('local-qwen:state', status));
    await localModel.init();
    handleLocal('status', () => localModel.snapshot());
    handleLocal('download', () => localModel.operate('install'));
    handleLocal('cancel', () => localModel.operation?.abort());
    handleLocal('activate', () => localModel.operate('start'));
    handleLocal('stop', () => localModel.stop());
    handleLocal('generate', input => localModel.generate(input, part => sendToWorkspace('local-qwen:delta', part)));
    handleLocal('cancel-generation', id => localModel.pending.get(id)?.abort());
}

function requestShutdown(event) {
    if (shutdown === 'done') return;
    event.preventDefault();
    if (shutdown) return;
    shutdown = Promise.allSettled([localModel?.stop(true), shutdownGrok()]).finally(() => {
        shutdown = 'done';
        app.quit();
    });
}

function createWindow() {
    mainWindow = new BrowserWindow({
        width: 1400,
        height: 900,
        minWidth: 900,
        minHeight: 600,
        title: 'Tavo Maker · 小说家',
        autoHideMenuBar: true,
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            preload: path.join(__dirname, '../preload/preload.js'),
        },
        icon: path.join(__dirname, '../../assets/icon.ico')
    });

    bindWindow(mainWindow);
    mainWindow.webContents.on('will-navigate', (event, url) => {
        if (!isWorkspaceUrl(url, workspaceUrl)) event.preventDefault();
    });
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        // Keep the existing explicit documentation link, never navigate the app window away.
        if (url === 'https://docs.x.ai/build/overview') shell.openExternal(url).catch(() => {});
        return { action: 'deny' };
    });
    mainWindow.loadFile(workspace);

    // Let beforeunload synchronously flush a pending local draft. Only warn on a real write failure.
    mainWindow.webContents.on('will-prevent-unload', event => {
        const choice = dialog.showMessageBoxSync(mainWindow, {
            type: 'warning', message: '有内容未能写入本机草稿。',
            detail: '建议留在工作台，先另存项目或导出资料。',
            buttons: ['返回工作台', '放弃未暂存的内容并离开'], defaultId: 0, cancelId: 0
        });
        if (choice === 1) event.preventDefault();
    });

    mainWindow.on('closed', () => {
        mainWindow = null;
    });
}

app.whenReady().then(async () => {
    registerGrokIpc();
    await registerLocalModel();
    ipcMain.handle('desktop:save-export', (event, filename, contents) =>
        saveExport(event, mainWindow, workspaceUrl, dialog, filename, contents));
    createWindow();
});

app.on('window-all-closed', () => {
    app.quit();
});

app.on('will-quit', requestShutdown);

app.on('activate', () => {
    if (!shutdown && mainWindow === null) createWindow();
});
