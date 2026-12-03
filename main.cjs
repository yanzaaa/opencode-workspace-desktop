const {app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, session, shell} = require('electron');
const os = require('node:os');
const {createMobileChatServer} = require('./mobile-chat-server.cjs');
const {spawn} = require('node:child_process');
const {randomBytes, randomUUID} = require('node:crypto');
const {existsSync} = require('node:fs');
const {mkdir, readFile, readdir, stat, writeFile} = require('node:fs/promises');
const path = require('node:path');
const treeKill = require('tree-kill');
const {isAllowedNavigation, isExpectedServerAuth} = require('./server-security.cjs');
const {getOpenCodeBinary, getOpenCodeEnvironment} = require('./opencode-runtime.cjs');
const {
  clearEncryptedJson,
  listProviderCredentialIDs,
  normalizeBedrockCredentials,
  prepareAuthFile,
  protectAuthFile,
  readEncryptedJson,
  saveProviderApiKey,
  writeEncryptedJson
} = require('./credential-vault.cjs');
const {createOpenCodeApi} = require('./opencode-api.cjs');
const {parseConversationExport} = require('./conversation-import.cjs');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();

let serverProcess;
let serverPassword;
let serverOrigin;
let projectPath;
let quitting = false;
let mainWindow;
let advancedWindow;
let chatApi;
let mobileChatServer;
let mobileChatOrigin;
let authFilePath;
let authVaultPath;
let bedrockCredentialVaultPath;
let credentialsPrepared = false;
const phoneAddressArgument = process.argv.find(argument => argument.startsWith('--phone-address='));
const phoneBindAddress = phoneAddressArgument?.slice('--phone-address='.length);
const phoneAccessEnabled = Boolean(phoneBindAddress && isPrivateIPv4(phoneBindAddress));

const settingsPath = () => path.join(app.getPath('userData'), 'settings.json');
const historyImportPath = () => path.join(app.getPath('userData'), 'history-imports');

async function listImportedHistory() {
  const directory = historyImportPath();
  await mkdir(directory, {recursive: true});
  const files = (await readdir(directory)).filter(file => file.endsWith('.json'));
  const conversations = await Promise.all(files.map(async file => {
    const conversation = JSON.parse(await readFile(path.join(directory, file), 'utf8'));
    return {
      id: conversation.id,
      title: conversation.title,
      createdAt: conversation.createdAt,
      importedAt: conversation.importedAt,
      sourceName: conversation.sourceName,
      messageCount: conversation.messages.length
    };
  }));
  return conversations.sort((left, right) =>
    String(right.importedAt).localeCompare(String(left.importedAt)));
}

async function getImportedConversation(id) {
  if (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) {
    throw new Error('Choose a valid imported conversation.');
  }
  try {
    return JSON.parse(await readFile(path.join(historyImportPath(), `${id}.json`), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('This imported conversation is no longer available.');
    throw new Error('The imported conversation could not be read.');
  }
}

async function importConversationExport(source, sourceName) {
  if (typeof source !== 'string' || Buffer.byteLength(source, 'utf8') > 5 * 1024 * 1024) {
    throw new Error('Choose a JSON export no larger than 5 MB.');
  }
  const conversations = parseConversationExport(source);
  const directory = historyImportPath();
  await mkdir(directory, {recursive: true});
  const importedAt = new Date().toISOString();
  for (const conversation of conversations) {
    const id = randomUUID();
    const stored = {
      ...conversation,
      id,
      sourceName: String(sourceName || 'conversations.json').slice(0, 200),
      importedAt
    };
    await writeFile(path.join(directory, `${id}.json`), JSON.stringify(stored), {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'wx'
    });
  }
  return listImportedHistory();
}

async function readSettings() {
  try {
    const saved = JSON.parse(await readFile(settingsPath(), 'utf8'));
    return saved && typeof saved.projectPath === 'string' ? saved : {};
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

async function chooseProject(initialPath) {
  const defaultProjects = path.join(app.getPath('documents'), 'OpenCode Projects');
  await mkdir(defaultProjects, {recursive: true});
  const defaultPath = initialPath && existsSync(initialPath) ? initialPath : defaultProjects;
  const result = await dialog.showOpenDialog({
    title: 'Choose a project folder',
    message: 'OpenCode can read and write files in the selected folder. Choose a project you trust.',
    defaultPath,
    properties: ['openDirectory', 'createDirectory']
  });
  if (result.canceled || !result.filePaths[0]) return null;
  return path.resolve(result.filePaths[0]);
}

async function getProjectPath() {
  const saved = await readSettings();
  if (saved.projectPath) {
    try {
      if ((await stat(saved.projectPath)).isDirectory()) return path.resolve(saved.projectPath);
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error('The saved project folder could not be accessed.');
    }
  }
  const defaultPath = path.join(app.getPath('userData'), 'workspace');
  await mkdir(defaultPath, {recursive: true});
  await writeSettings({projectPath: defaultPath});
  return defaultPath;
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
      const match = output.match(/opencode server listening on (http:\/\/(?:\d{1,3}\.){3}\d{1,3}:\d+)/i);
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

async function startServer(projectPath) {
  const executable = getOpenCodeBinary({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: __dirname
  });
  if (!existsSync(executable)) throw new Error('The bundled OpenCode runtime is missing. Reinstall the desktop app.');
  serverPassword = randomBytes(32).toString('hex');
  const userData = app.getPath('userData');
  const configDirectory = path.join(userData, 'config', 'opencode');
  await Promise.all([
    configDirectory,
    path.join(userData, 'data'),
    path.join(userData, 'state'),
    path.join(userData, 'cache')
  ].map(directory => mkdir(directory, {recursive: true})));
  authFilePath = path.join(userData, 'data', 'opencode', 'auth.json');
  authVaultPath = path.join(userData, 'credentials', 'opencode-auth.dpapi');
  bedrockCredentialVaultPath = path.join(userData, 'credentials', 'bedrock.dpapi');
  await prepareAuthFile(authFilePath, authVaultPath, safeStorage);
  credentialsPrepared = true;
  const bedrockCredentials = await readEncryptedJson(bedrockCredentialVaultPath, safeStorage);
  const providerEnvironment = bedrockCredentials || {};
  serverProcess = spawn(executable, [
    'serve',
    '--hostname',
    phoneAccessEnabled ? phoneBindAddress : '127.0.0.1',
    '--port',
    '0'
  ], {
    cwd: projectPath,
    env: getOpenCodeEnvironment(userData, serverPassword, process.env, providerEnvironment),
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

function makeAdvancedWindow() {
  if (advancedWindow && !advancedWindow.isDestroyed()) {
    advancedWindow.focus();
    return;
  }
  advancedWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    title: 'OpenCode · Advanced',
    backgroundColor: '#111820',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  advancedWindow.webContents.on('login', (event, details, authInfo, callback) => {
    if (!isExpectedServerAuth(details, authInfo, serverOrigin)) return;
    event.preventDefault();
    callback('opencode', serverPassword);
  });
  advancedWindow.webContents.on('will-navigate', (event, url) => {
    if (isAllowedNavigation(url, serverOrigin)) return;
    event.preventDefault();
    if (/^https?:/i.test(url)) shell.openExternal(url);
  });
  advancedWindow.webContents.setWindowOpenHandler(({url}) => {
    if (/^https?:/i.test(url) && !isAllowedNavigation(url, serverOrigin)) shell.openExternal(url);
    return {action: 'deny'};
  });
  advancedWindow.on('closed', () => { advancedWindow = null; });
  advancedWindow.loadURL(serverOrigin).catch(() => {
    dialog.showErrorBox('OpenCode could not load', 'The local OpenCode page did not load.');
  });
}

function makeWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 900,
    minHeight: 640,
    title: 'Orbit',
    backgroundColor: '#111820',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
  mainWindow.on('closed', () => { mainWindow = null; });
  mainWindow.loadFile(path.join(__dirname, 'chat.html')).catch(() => {
    dialog.showErrorBox('OpenCode chat could not load', 'The app chat window did not load.');
  });
}

function registerChatIpc() {
  const ensureChatSender = event => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
      throw new Error('This action is available only in the app chat window.');
    }
  };
  const handle = (channel, action) => ipcMain.handle(channel, async (event, ...args) => {
    ensureChatSender(event);
    return action(...args);
  });
  handle('chat:list-models', () => chatApi.listModels());
  handle('chat:get-settings-summary', () => getSettingsSummary());
  handle('chat:save-provider-key', (providerID, key) => saveProviderKey(providerID, key));
  handle('chat:save-bedrock-settings', input => saveBedrockSettings(input));
  handle('chat:clear-bedrock-settings', () => clearBedrockSettings());
  handle('chat:list-imported-history', () => listImportedHistory());
  handle('chat:get-imported-conversation', id => getImportedConversation(id));
  handle('chat:import-history', (source, sourceName) => importConversationExport(source, sourceName));
  handle('chat:project-name', () => path.basename(projectPath));
  handle('chat:list-sessions', () => chatApi.listSessions());
  handle('chat:create-session', model => chatApi.createSession(model));
  handle('chat:get-messages', sessionId => chatApi.getMessages(sessionId));
  handle('chat:send-prompt', (sessionId, input) => chatApi.sendPrompt(sessionId, input));
  handle('chat:wait-for-session', sessionId => chatApi.waitForSession(sessionId));
  handle('chat:list-permissions', sessionId => chatApi.listPermissions(sessionId));
  handle('chat:reply-permission', (sessionId, requestId, reply) =>
    chatApi.replyPermission(sessionId, requestId, reply));
  handle('chat:set-model', (sessionId, model) => chatApi.setModel(sessionId, model));
  handle('chat:interrupt', sessionId => chatApi.interrupt(sessionId));
  handle('chat:open-advanced', () => makeAdvancedWindow());
  handle('chat:open-config', async () => {
    const configDirectory = path.join(app.getPath('userData'), 'config', 'opencode');
    await mkdir(configDirectory, {recursive: true});
    const error = await shell.openPath(configDirectory);
    if (error) throw new Error(`Could not open the OpenCode settings folder: ${error}`);
  });
}

function configureMicrophonePermission() {
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const audioOnly = permission === 'media' &&
      details?.mediaTypes?.includes('audio') &&
      !details.mediaTypes.includes('video');
    callback(Boolean(mainWindow && webContents === mainWindow.webContents && audioOnly));
  });
}

async function getSettingsSummary() {
  const [providerStatus, bedrockCredentials, savedProviderIDs] = await Promise.all([
    chatApi.listProviders(),
    readEncryptedJson(bedrockCredentialVaultPath, safeStorage),
    listProviderCredentialIDs(authFilePath)
  ]);
  const availableProviderIDs = new Set(providerStatus.providers.map(provider => provider.id));
  const connectedProviderIDs = savedProviderIDs.filter(id => availableProviderIDs.has(id));
  const bedrockProvider = providerStatus.providers.find(provider =>
    provider.id === 'amazon-bedrock' || /amazon bedrock/i.test(provider.name));
  if (bedrockCredentials && bedrockProvider && !connectedProviderIDs.includes(bedrockProvider.id)) {
    connectedProviderIDs.push(bedrockProvider.id);
  }
  return {
    providers: providerStatus.providers,
    connectedProviderIDs,
    bedrock: {
      configured: Boolean(bedrockCredentials),
      region: bedrockCredentials?.AWS_REGION || '',
      profile: bedrockCredentials?.AWS_PROFILE || ''
    }
  };
}

function scheduleCredentialRestart() {
  setTimeout(() => {
    app.relaunch();
    app.quit();
  }, 300);
  return {restartScheduled: true};
}

async function saveProviderKey(providerID, key) {
  const {providers} = await chatApi.listProviders();
  if (!providers.some(provider => provider.id === providerID)) {
    throw new Error('Choose a provider from the supported provider list.');
  }
  await saveProviderApiKey(authFilePath, providerID, key);
  return scheduleCredentialRestart();
}

async function saveBedrockSettings(input) {
  const credentials = normalizeBedrockCredentials(input);
  await writeEncryptedJson(bedrockCredentialVaultPath, credentials, safeStorage);
  return scheduleCredentialRestart();
}

async function clearBedrockSettings() {
  await clearEncryptedJson(bedrockCredentialVaultPath);
  return scheduleCredentialRestart();
}

async function startMobileChatServer() {
  if (!phoneAccessEnabled) return;
  mobileChatServer = createMobileChatServer({
    address: phoneBindAddress,
    password: serverPassword,
    projectName: path.basename(projectPath),
    chatApi,
    historyApi: {
      list: listImportedHistory,
      get: getImportedConversation,
      import: importConversationExport
    },
    appDirectory: __dirname
  });
  await new Promise((resolve, reject) => {
    mobileChatServer.once('error', reject);
    mobileChatServer.listen(0, phoneBindAddress, resolve);
  });
  mobileChatOrigin = `http://${phoneBindAddress}:${mobileChatServer.address().port}/chat`;
}

function phoneAddresses() {
  const addresses = new Map();
  for (const [interfaceName, entries] of Object.entries(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.internal || (entry.family !== 'IPv4' && entry.family !== 4)) continue;
      if (isPrivateIPv4(entry.address)) {
        addresses.set(entry.address, interfaceName);
      }
    }
  }
  return [...addresses].map(([address, interfaceName]) => ({address, interfaceName}));
}

function isPrivateIPv4(address) {
  const octets = address.split('.').map(Number);
  if (octets.length !== 4 || octets.some(octet => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return false;
  }
  const [first, second] = octets;
  return first === 10 || (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 100 && second >= 64 && second <= 127);
}

function showPhoneAccess() {
  const port = new URL(serverOrigin).port;
  const url = `http://${phoneBindAddress}:${port}`;
  const mobileUrl = mobileChatOrigin || 'Mobile chat is unavailable for this run.';
  dialog.showMessageBox(mainWindow, {
    type: 'warning',
    title: 'Phone access',
    message: 'Orbit phone access is enabled for this app run.',
    detail: `Orbit chat:\n${mobileUrl}\n\nAdvanced OpenCode UI:\n${url}\n\nLogin\nUsername: opencode\nPassword: ${serverPassword}\n\nBoth services bind only to ${phoneBindAddress}. Tailscale traffic is encrypted within your tailnet. Ordinary Wi-Fi HTTP is not encrypted, so use it only on a trusted private network. Never expose or port-forward these addresses to the internet. Anyone who can reach the address and obtain this per-run password can access the selected project and its configured tools. Closing the app ends access.`,
    buttons: ['OK']
  });
}

function restartWithPhoneAccess(address) {
  const args = process.argv.slice(1).filter(argument =>
    argument !== '--phone-access' && !argument.startsWith('--phone-address='));
  if (address) args.push(`--phone-address=${address}`);
  app.relaunch({args});
  app.quit();
}

async function enablePhoneAccess() {
  const addresses = phoneAddresses();
  if (!addresses.length) {
    await dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: 'Phone access unavailable',
      message: 'No private IPv4 network address was found.',
      detail: 'Connect the PC to trusted Wi-Fi or Tailscale and try again.'
    });
    return;
  }
  const buttons = [
    ...addresses.map(({address, interfaceName}) => `Use ${address} (${interfaceName})`),
    'Cancel'
  ];
  const result = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    title: 'Enable phone access?',
    message: 'Choose one private network address for phone access.',
    detail: 'The server will bind only to the selected address for this app run. Tailscale traffic is encrypted within your tailnet; ordinary Wi-Fi HTTP is not encrypted. Never expose or port-forward the server to the public internet. Anyone who can reach the selected address and obtain the per-run password can access the selected project and its configured tools.',
    buttons,
    defaultId: addresses.length,
    cancelId: addresses.length,
    noLink: true
  });
  if (result.response < addresses.length) {
    restartWithPhoneAccess(addresses[result.response].address);
  }
}

function setMenu(projectPath) {
  const template = [
    {
      label: 'Orbit',
      submenu: [
        {label: 'Open project folder', click: () => shell.openPath(projectPath)},
        {label: 'Providers, MCPs and settings…', click: () => makeAdvancedWindow()},
        {
          label: 'Open OpenCode configuration folder',
          click: async () => {
            const configDirectory = path.join(app.getPath('userData'), 'config', 'opencode');
            await mkdir(configDirectory, {recursive: true});
            const error = await shell.openPath(configDirectory);
            if (error) dialog.showErrorBox('Settings folder could not open', error);
          }
        },
        phoneAccessEnabled
          ? {label: 'Phone access details…', click: showPhoneAccess}
          : {label: 'Enable phone access for this run…', click: enablePhoneAccess},
        ...(phoneAccessEnabled
          ? [{label: 'Disable phone access and restart…', click: () => restartWithPhoneAccess(null)}]
          : []),
        {
          label: 'Choose another project…',
          click: async () => {
            const selected = await chooseProject(projectPath);
            if (!selected || selected === projectPath) return;
            await writeSettings({projectPath: selected});
            app.relaunch();
            app.quit();
          }
        },
        {label: 'Restart OpenCode', click: () => { app.relaunch(); app.quit(); }},
        {type: 'separator'},
        {role: 'quit'}
      ]
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'Open OpenCode documentation',
          click: () => shell.openExternal('https://opencode.ai/docs/')
        }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function stopServer(callback) {
  if (mobileChatServer?.listening) {
    mobileChatServer.close();
  }
  mobileChatServer = null;
  const finish = async () => {
    serverProcess = null;
    if (credentialsPrepared) {
      try {
        await protectAuthFile(authFilePath, authVaultPath, safeStorage);
      } catch (error) {
        dialog.showErrorBox(
          'Provider credentials could not be protected',
          `The app could not encrypt OpenCode credentials before closing. They may remain readable in local app data.\n\n${error.message}`
        );
      }
      credentialsPrepared = false;
    }
    callback();
  };

  if (!serverProcess || !serverProcess.pid) {
    void finish();
    return;
  }
  const pid = serverProcess.pid;
  treeKill(pid, 'SIGTERM', () => { void finish(); });
}

app.whenReady().then(async () => {
  if (!gotLock) return;
  try {
    projectPath = await getProjectPath();
    if (!projectPath) {
      app.quit();
      return;
    }
    setMenu(projectPath);
    await startServer(projectPath);
    chatApi = createOpenCodeApi({
      getOrigin: () => serverOrigin,
      getPassword: () => serverPassword,
      projectPath
    });
    registerChatIpc();
    configureMicrophonePermission();
    await startMobileChatServer();
    makeWindow();
  } catch (error) {
    dialog.showErrorBox('Orbit could not start', error.message);
    stopServer(() => app.quit());
  }
});

app.on('before-quit', event => {
  if (quitting || (!serverProcess && !credentialsPrepared)) return;
  event.preventDefault();
  quitting = true;
  stopServer(() => app.quit());
});

app.on('window-all-closed', () => app.quit());
