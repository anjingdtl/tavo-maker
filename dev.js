// dev.js - Development launcher that handles ELECTRON_RUN_AS_NODE
const { spawn } = require('child_process');
const path = require('path');

const electronPath = require('electron');
const mainFile = path.join(__dirname, 'src', 'main', 'main.js');

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronPath, [mainFile], {
    stdio: 'inherit',
    env
});

child.on('close', (code) => {
    process.exit(code);
});
