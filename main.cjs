const {app, BrowserWindow, dialog, Menu, shell} = require('electron');
const {spawn, spawnSync} = require('node:child_process');
const {randomBytes} = require('node:crypto');
const {existsSync} = require('node:fs');
const {mkdir, readFile, writeFile} = require('node:fs/promises');
const path = require('node:path');
const treeKill = require('tree-kill');
const {isAllowedNavigation, isExpectedServerAuth} = require('./server-security.cjs');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();

let serverProcess;
let serverPassword;
let serverOrigin;
let quitting = false;
let mainWindow;

const settingsPath = () => path.join(app.getPath('userData'), 'settings.json');

async function readSettings() {
  try {
    const saved = JSON.parse(await readFile(settingsPath(), 'utf8'));
    return saved && typeof saved.toolsHome === 'string' ? saved : {};
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new Error('Could not read the desktop app settings.');
  }
}

async function writeSettings(settings) {
  await mkdir(path.dirname(settingsPath()), {recursive: true});
  await writeFile(settingsPath(), JSON.stringify(settings, null, 2), {
    encoding: 'utf8',
    mode: 0o600
  });
}

function isWorkspace(pathname) {
  return existsSync(path.join(pathname, 'Open-Multi-AI.cmd')) &&
    existsSync(path.join(pathname, 'opencode-gateway.mjs')) &&
    existsSync(path.join(pathname, 'OpenCode-Settings.ps1')) &&
    existsSync(path.join(pathname, 'config', 'opencode', 'opencode.jsonc')) &&
    existsSync(path.join(pathname, 'node_modules', 'opencode-windows-x64-baseline', 'bin', 'opencode.exe'));
}

async function chooseWorkspace(initialPath) {
  let candidate = initialPath;
  while (true) {
    if (candidate && isWorkspace(candidate)) return path.resolve(candidate);

    const result = await dialog.showOpenDialog({
      title: 'Choose your OpenCode workspace folder',
      message: 'Select the folder containing Open-Multi-AI.cmd and OpenCode-Settings.ps1.',
      defaultPath: candidate,
      properties: ['openDirectory']
    });
    if (result.canceled || !result.filePaths[0]) return null;
    candidate = result.filePaths[0];
    if (!isWorkspace(candidate)) {
      await dialog.showMessageBox({
        type: 'error',
        title: 'OpenCode workspace not found',
        message: 'That folder is missing the shared OpenCode launcher or settings files.'
      });
      candidate = null;
    }
  }
}

async function getWorkspace() {
  const saved = await readSettings();
  const configured = process.env.OPENCODE_TOOLS_HOME || saved.toolsHome;
  const developmentDefault = path.resolve(__dirname, '..');
  const initial = configured || (!app.isPackaged && isWorkspace(developmentDefault)
    ? developmentDefault
    : null);
  const selected = await chooseWorkspace(initial);
  if (!selected) return null;
  if (selected !== saved.toolsHome) await writeSettings({toolsHome: selected});
  return selected;
}

function nodeRuntime() {
  const bundled = app.isPackaged
    ? path.join(process.resourcesPath, 'runtime', 'node.exe')
    : path.join(__dirname, 'node_modules', 'node-win-x64', 'bin', 'node.exe');
  if (existsSync(bundled)) return bundled;
  const result = spawnSync('where.exe', ['node.exe'], {encoding: 'utf8', windowsHide: true});
  const systemNode = result.status === 0 ? result.stdout.split(/\r?\n/)[0].trim() : '';
  if (systemNode) return systemNode;
  throw new Error('Node.js was not found. Install Node.js or reinstall the desktop package.');
}

function waitForServer(child, password, timeoutMs = 90000) {
  return new Promise((resolve, reject) => {
    let output = '';
    let settled = false;
    let checking = false;
    const finish = (error, origin) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdout.removeListener('data', onData);
      child.stderr.removeListener('data', onData);
      child.removeListener('exit', onExit);
      child.removeListener('error', onError);
      if (error) reject(error);
      else resolve(origin);
    };
    const onData = chunk => {
      output = (output + chunk.toString('utf8')).slice(-16000);
      const match = output.match(/opencode server listening on (http:\/\/127\.0\.0\.1:\d+)/i);
      if (!match || checking) return;
      checking = true;
      const origin = match[1];
      const auth = Buffer.from(`opencode:${password}`).toString('base64');
      fetch(`${origin}/api/info`, {
        headers: {Authorization: `Basic ${auth}`},
        signal: AbortSignal.timeout(8000)
      }).then(response => {
        if (response.ok) finish(null, origin);
        else finish(new Error(`OpenCode server health check failed (HTTP ${response.status}).`));
      }).catch(() => finish(new Error('OpenCode started but its local health check failed.')));
    };
    const onExit = code => finish(new Error(`OpenCode server stopped during startup (exit ${code ?? 1}).`));
    const onError = () => finish(new Error('Could not launch the OpenCode server process.'));
    const timer = setTimeout(() => finish(new Error('OpenCode server did not become ready within 90 seconds.')), timeoutMs);
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('exit', onExit);
    child.once('error', onError);
  });
}

async function startServer(toolsHome) {
  const node = nodeRuntime();
  const gateway = path.join(toolsHome, 'opencode-gateway.mjs');
  if (!existsSync(gateway)) throw new Error('The OpenCode gateway script is missing.');

  serverPassword = randomBytes(32).toString('hex');
  const env = {
    ...process.env,
    OPENCODE_SERVER_PASSWORD: serverPassword,
    OPENCODE_DISABLE_AUTOUPDATE: 'true',
    PATH: `${path.dirname(node)};${process.env.PATH || ''}`
  };
  serverProcess = spawn(node, [
    gateway,
    '--workspace',
    'serve',
    '--hostname',
    '127.0.0.1',
    '--port',
    '0'
  ], {
    cwd: path.resolve(toolsHome, '..'),
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
  serverProcess.once('exit', code => {
    if (!quitting) {
      dialog.showErrorBox('OpenCode stopped', `The local OpenCode process exited with code ${code}.`);
      app.quit();
    }
  });
  serverOrigin = await waitForServer(serverProcess, serverPassword);
}

function openSettings(toolsHome) {
  const script = path.join(toolsHome, 'OpenCode-Settings.ps1');
  const node = nodeRuntime();
  const child = spawn('powershell.exe', [
    '-NoLogo',
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    script
  ], {
    env: {...process.env, PATH: `${path.dirname(node)};${process.env.PATH || ''}`},
    windowsHide: true,
    stdio: 'ignore'
  });
  child.once('error', () => dialog.showErrorBox('Settings could not be opened', 'PowerShell could not start the settings window.'));
}

function makeWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    title: 'OpenCode Workspace',
    backgroundColor: '#111820',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  mainWindow.webContents.on('login', (event, details, authInfo, callback) => {
    if (!isExpectedServerAuth(details, authInfo, serverOrigin)) return;
    event.preventDefault();
    callback('opencode', serverPassword);
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (isAllowedNavigation(url, serverOrigin)) return;
    event.preventDefault();
    if (/^https?:/i.test(url)) shell.openExternal(url);
  });
  mainWindow.webContents.setWindowOpenHandler(({url}) => {
    if (/^https?:/i.test(url) && !isAllowedNavigation(url, serverOrigin)) shell.openExternal(url);
    return {action: 'deny'};
  });
  mainWindow.loadURL(serverOrigin).catch(() => {
    dialog.showErrorBox('OpenCode could not load', 'The local OpenCode page did not load.');
  });
}

function setMenu(toolsHome) {
  const template = [
    {
      label: 'OpenCode Workspace',
      submenu: [
        {label: 'Provider and desktop settings…', click: () => openSettings(toolsHome)},
        {label: 'Restart OpenCode', click: () => { app.relaunch(); app.quit(); }},
        {type: 'separator'},
        {role: 'quit'}
      ]
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'Open workspace guide',
          click: () => shell.openPath(path.join(toolsHome, 'START-HERE.md'))
        }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function stopServer(callback) {
  if (!serverProcess || !serverProcess.pid) {
    callback();
    return;
  }
  const pid = serverProcess.pid;
  treeKill(pid, 'SIGTERM', () => {
    serverProcess = null;
    callback();
  });
}

app.whenReady().then(async () => {
  if (!gotLock) return;
  try {
    const toolsHome = await getWorkspace();
    if (!toolsHome) {
      app.quit();
      return;
    }
    setMenu(toolsHome);
    await startServer(toolsHome);
    makeWindow();
  } catch (error) {
    dialog.showErrorBox('OpenCode Workspace could not start', error.message);
    stopServer(() => app.quit());
  }
});

app.on('before-quit', event => {
  if (quitting || !serverProcess) return;
  event.preventDefault();
  quitting = true;
  stopServer(() => app.quit());
});

app.on('window-all-closed', () => app.quit());
