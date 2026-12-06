const {app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, session, shell} = require('electron');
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
  readBedrockBearerToken,
  readEncryptedJson,
  removeProviderApiKey,
  saveProviderApiKey,
  writeEncryptedJson
} = require('./credential-vault.cjs');
const {createOpenCodeApi} = require('./opencode-api.cjs');
const {parseConversationExport} = require('./conversation-import.cjs');
const {importConversations, listImportedHistory: listHistory} = require('./imported-history.cjs');
const {readMemoryArchive, readConversationArchive} = require('./memory-import.cjs');
const {customProviderKey, saveCustomProvider, updateOrbitAccountProvider} = require('./custom-provider.cjs');
const {normalizeGitHubToken, updateGitHubMcp, updateComputerMcp} = require('./github-mcp.cjs');
const {createGitHubMcpProxy} = require('./github-mcp-proxy.cjs');
const {CONTROL_MODES, createComputerControl, createWindowsAutomation} = require('./computer-control.cjs');
const {normalizeAccountConfig, signUp, signIn, listAccountModels, createAccountProxy} = require('./orbit-account.cjs');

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
let githubMcpProxy;
let computerControl;
let orbitAccountProxy;
let authFilePath;
let authVaultPath;
let bedrockCredentialVaultPath;
let githubCredentialVaultPath;
let orbitAccountVaultPath;
let credentialsPrepared = false;
let accountOperationPending = false;
let computerOperationPending = false;
let historyImportPending = false;

const settingsPath = () => path.join(app.getPath('userData'), 'settings.json');
const historyImportPath = () => path.join(app.getPath('userData'), 'history-imports');
const memoryPath = () => path.join(app.getPath('userData'), 'memory-imports');

function memoryFile(id) {
  if (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) {
    throw new Error('Choose a valid memory collection.');
  }
  return path.join(memoryPath(), `${id}.dpapi`);
}

async function listMemoryCollections() {
  await mkdir(memoryPath(), {recursive: true});
  const files = (await readdir(memoryPath())).filter(name => /^[0-9a-f-]{36}\.dpapi$/i.test(name));
  return Promise.all(files.map(async name => {
    const id = name.slice(0, -6);
    const collection = await readEncryptedJson(memoryFile(id), safeStorage);
    if (!collection || !Array.isArray(collection.documents)) throw new Error('A saved memory collection is invalid.');
    return {id, name: collection.name, documents: collection.documents.map(doc => doc.name)};
  }));
}

async function importMemoryArchive() {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose a Claude memory ZIP',
    properties: ['openFile'],
    filters: [{name: 'ZIP archives', extensions: ['zip']}]
  });
  if (result.canceled || !result.filePaths[0]) return null;
  const documents = await readMemoryArchive(result.filePaths[0]);
  const id = randomUUID();
  await writeEncryptedJson(memoryFile(id), {name: path.basename(result.filePaths[0]), documents}, safeStorage);
  return listMemoryCollections();
}

async function getMemoryDocument(id, index) {
  if (!Number.isInteger(index) || index < 0 || index >= 200) throw new Error('Choose a valid memory document.');
  const collection = await readEncryptedJson(memoryFile(id), safeStorage);
  const document = collection?.documents?.[index];
  if (!document || typeof document.text !== 'string') throw new Error('The memory document is unavailable.');
  return document;
}

async function listImportedHistory() {
  return listHistory(historyImportPath());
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

async function importConversationExport(source, sourceName, maxBytes = 5 * 1024 * 1024) {
  if (typeof source !== 'string' || Buffer.byteLength(source, 'utf8') > maxBytes) {
    throw new Error('Choose a JSON export no larger than 5 MB.');
  }
  if (historyImportPending) throw new Error('Another history import is already in progress.');
  historyImportPending = true;
  try {
    return await importConversations(historyImportPath(), parseConversationExport(source), sourceName);
  } finally { historyImportPending = false; }
}

async function importConversationArchive() {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose a Claude conversations ZIP',
    properties: ['openFile'],
    filters: [{name: 'Claude conversations ZIP', extensions: ['zip']}]
  });
  if (result.canceled || !result.filePaths[0]) return null;
  const source = await readConversationArchive(result.filePaths[0]);
  return importConversationExport(source, path.basename(result.filePaths[0]), 128 * 1024 * 1024);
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
  await writeSettings({...saved, projectPath: defaultPath});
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
      fetch(`${origin}/global/health`, {
        headers: {Authorization: `Basic ${auth}`},
        signal: AbortSignal.timeout(8000)
      }).then(async response => {
        if (!response.ok) throw new Error(`OpenCode server health check failed (HTTP ${response.status}).`);
        const health = await response.json();
        if (health.healthy !== true) throw new Error('OpenCode server health check failed.');
        finish(null, origin);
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
  githubCredentialVaultPath = path.join(userData, 'credentials', 'github-mcp.dpapi');
  orbitAccountVaultPath = path.join(userData, 'credentials', 'orbit-account.dpapi');
  await prepareAuthFile(authFilePath, authVaultPath, safeStorage);
  credentialsPrepared = true;
  const bedrockCredentials = await readEncryptedJson(bedrockCredentialVaultPath, safeStorage);
  const bearerToken = await readBedrockBearerToken(authFilePath);
  const githubCredentials = await readEncryptedJson(githubCredentialVaultPath, safeStorage);
  const account = await readEncryptedJson(orbitAccountVaultPath, safeStorage);
  const settings = await readSettings();
  let githubMcpUrl;
  if (githubCredentials?.token) {
    await updateGitHubMcp(gitHubConfigPath(), true);
    githubMcpProxy = await createGitHubMcpProxy(normalizeGitHubToken(githubCredentials.token));
    githubMcpUrl = githubMcpProxy.url;
  }
  if (settings.computerControlEnabled === true) {
    if (process.platform !== 'win32') throw new Error('Computer control is available only on Windows.');
    await updateComputerMcp(computerConfigPath(), true);
    const script = app.isPackaged
      ? path.join(process.resourcesPath, 'app.asar.unpacked', 'desktop-automation.ps1')
      : path.join(__dirname, 'desktop-automation.ps1');
    const executable = path.join(process.env.SystemRoot || process.env.SYSTEMROOT, 'System32',
      'WindowsPowerShell', 'v1.0', 'powershell.exe');
    computerControl = await createComputerControl({
      confirm: confirmComputerAction,
      automate: createWindowsAutomation(script, executable),
      openUrl: url => shell.openExternal(url),
      mode: settings.computerControlMode === undefined ? 'ask' : settings.computerControlMode,
      animate: settings.computerControlAnimate === true
    });
  }
  if (account) {
    const config = normalizeAccountConfig(account.config);
    if (!account.session || typeof account.session.accessToken !== 'string' ||
        typeof account.session.refreshToken !== 'string' || !Number.isSafeInteger(account.session.expiresAt)) {
      throw new Error('The saved Orbit account session is invalid. Remove or reconnect it in Settings.');
    }
    orbitAccountProxy = await createAccountProxy(config, account.session, async session => {
      await writeEncryptedJson(orbitAccountVaultPath, {config, session}, safeStorage);
    });
  }
  const providerEnvironment = {
    ...bedrockCredentials, AWS_BEARER_TOKEN_BEDROCK: bearerToken,
    ORBIT_GITHUB_MCP_URL: githubMcpUrl,
    ORBIT_ACCOUNT_PROXY_URL: orbitAccountProxy?.url,
    ORBIT_COMPUTER_MCP_URL: computerControl?.url
  };
  serverProcess = spawn(executable, [
    'serve',
    '--hostname',
    '127.0.0.1',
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
    icon: path.join(__dirname, 'assets', 'app-icon.png'),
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
    icon: path.join(__dirname, 'assets', 'app-icon.png'),
    backgroundColor: '#111820',
    ...(process.platform === 'win32' ? {
      titleBarStyle: 'hidden',
      titleBarOverlay: {color: '#111a21', symbolColor: '#dce8eb', height: 38},
      autoHideMenuBar: true
    } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  mainWindow.maximize();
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
  handle('chat:open-app-menu', () => {
    const menu = Menu.getApplicationMenu();
    if (!menu) throw new Error('The Orbit menu is unavailable.');
    menu.popup({window: mainWindow});
  });
  handle('chat:list-models', () => chatApi.listModels());
  handle('chat:get-settings-summary', () => getSettingsSummary());
  handle('chat:save-provider-key', (providerID, key) => saveProviderKey(providerID, key));
  handle('chat:save-bedrock-settings', input => saveBedrockSettings(input));
  handle('chat:clear-bedrock-settings', () => clearBedrockSettings());
  handle('chat:save-bedrock-token', (key, region) => saveBedrockToken(key, region));
  handle('chat:clear-bedrock-token', () => clearBedrockToken());
  handle('chat:save-custom-provider', input => saveCustomProviderSettings(input));
  handle('chat:save-github', token => saveGitHubSettings(token));
  handle('chat:clear-github', () => clearGitHubSettings());
  handle('chat:open-github-token-page', () =>
    shell.openExternal('https://github.com/settings/personal-access-tokens'));
  handle('chat:account-signup', input => runAccountOperation(() => createOrbitAccount(input)));
  handle('chat:account-signin', input => runAccountOperation(() => connectOrbitAccount(input)));
  handle('chat:account-disconnect', () => runAccountOperation(() => disconnectOrbitAccount()));
  handle('chat:account-billing', action => runAccountOperation(() => openAccountBilling(action)));
  handle('chat:account-refresh-models', () => runAccountOperation(() => refreshOrbitAccountModels()));
  handle('chat:account-usage', syncBilling => runAccountOperation(() => {
    if (typeof syncBilling !== 'boolean') throw new Error('Invalid account status request.');
    if (!orbitAccountProxy) throw new Error('Connect an Orbit account first.');
    return orbitAccountProxy.accountStatus(syncBilling);
  }));
  handle('chat:computer-status', () => ({
    enabled: Boolean(computerControl), mode: computerControl?.mode || 'ask', animate: computerControl?.animate || false
  }));
  handle('chat:computer-enable', () => setComputerControl(true));
  handle('chat:computer-disable', () => setComputerControl(false));
  handle('chat:computer-mode', mode => setComputerMode(mode));
  handle('chat:computer-animate', value => setComputerAnimation(value));
  handle('chat:list-memory', () => listMemoryCollections());
  handle('chat:import-memory', () => importMemoryArchive());
  handle('chat:get-memory-document', (id, index) => getMemoryDocument(id, index));
  handle('chat:delete-memory', async id => { await clearEncryptedJson(memoryFile(id)); return listMemoryCollections(); });
  handle('chat:list-imported-history', () => listImportedHistory());
  handle('chat:get-imported-conversation', id => getImportedConversation(id));
  handle('chat:import-history', (source, sourceName) => importConversationExport(source, sourceName));
  handle('chat:import-history-archive', () => importConversationArchive());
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

async function runAccountOperation(action) {
  if (accountOperationPending) throw new Error('Another Orbit account action is in progress.');
  accountOperationPending = true;
  try { return await action(); }
  finally { accountOperationPending = false; }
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
  const [providerStatus, bedrockCredentials, savedProviderIDs, bedrockBearer, githubCredentials, account] = await Promise.all([
    chatApi.listProviders(),
    readEncryptedJson(bedrockCredentialVaultPath, safeStorage),
    listProviderCredentialIDs(authFilePath),
    readBedrockBearerToken(authFilePath),
    readEncryptedJson(githubCredentialVaultPath, safeStorage),
    readEncryptedJson(orbitAccountVaultPath, safeStorage)
  ]);
  const availableProviderIDs = new Set(providerStatus.providers.map(provider => provider.id));
  const connectedProviderIDs = savedProviderIDs.filter(id => availableProviderIDs.has(id));
  const bedrockProvider = providerStatus.providers.find(provider =>
    provider.id === 'amazon-bedrock' || /amazon bedrock/i.test(provider.name));
  if ((bedrockCredentials?.AWS_PROFILE || bedrockCredentials?.AWS_ACCESS_KEY_ID) &&
      bedrockProvider && !connectedProviderIDs.includes(bedrockProvider.id)) {
    connectedProviderIDs.push(bedrockProvider.id);
  }
  return {
    providers: providerStatus.providers,
    githubConfigured: Boolean(githubCredentials?.token),
    accountConfigured: Boolean(account?.session),
    connectedProviderIDs,
    bedrock: {
      configured: Boolean(bedrockCredentials),
      hasCredentials: Boolean(bedrockCredentials?.AWS_PROFILE || bedrockCredentials?.AWS_ACCESS_KEY_ID),
      hasBearer: Boolean(bedrockBearer),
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

async function saveBedrockToken(key, region) {
  const settings = normalizeBedrockCredentials({region});
  if (typeof key !== 'string' || !key.trim() || key.length > 16384) throw new Error('Enter a valid Bedrock API key.');
  const previous = await readEncryptedJson(bedrockCredentialVaultPath, safeStorage);
  await writeEncryptedJson(bedrockCredentialVaultPath, {...previous, ...settings}, safeStorage);
  await saveProviderApiKey(authFilePath, 'amazon-bedrock', key.trim());
  return scheduleCredentialRestart();
}

async function clearBedrockToken() {
  await removeProviderApiKey(authFilePath, 'amazon-bedrock');
  return scheduleCredentialRestart();
}

async function saveCustomProviderSettings(input) {
  const key = customProviderKey(input);
  const dir = path.join(app.getPath('userData'), 'config', 'opencode');
  if (existsSync(path.join(dir, 'opencode.jsonc'))) {
    throw new Error('An opencode.jsonc file is present. Add the custom provider through OpenCode settings to avoid overwriting it.');
  }
  await saveCustomProvider(path.join(dir, 'opencode.json'), input);
  await saveProviderApiKey(authFilePath, 'orbit-open-llm', key);
  return scheduleCredentialRestart();
}

function gitHubConfigPath() {
  const directory = path.join(app.getPath('userData'), 'config', 'opencode');
  if (existsSync(path.join(directory, 'opencode.jsonc'))) {
    throw new Error('An opencode.jsonc file is present. Configure GitHub in OpenCode instead.');
  }
  return path.join(directory, 'opencode.json');
}

function computerConfigPath() {
  const directory = path.join(app.getPath('userData'), 'config', 'opencode');
  if (existsSync(path.join(directory, 'opencode.jsonc'))) {
    throw new Error('An opencode.jsonc file is present. Remove or manage it before enabling Orbit computer control.');
  }
  return path.join(directory, 'opencode.json');
}

function safeDialogText(value) {
  return JSON.stringify(value, null, 2).replace(/[\u007f-\uffff]/g,
    character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

async function confirmComputerAction(action, args, title) {
  if (!mainWindow || mainWindow.isDestroyed() || quitting || !computerControl) return false;
  const result = await dialog.showMessageBox(mainWindow, {
    type: 'warning', buttons: ['Deny', 'Allow once'], defaultId: 0, cancelId: 0, noLink: true,
    title: 'Orbit computer action',
    message: `Allow computer action: ${action}?`,
    detail: `${title ? `Target window: ${safeDialogText(title)}\n\n` : ''}${safeDialogText(args)}\n\n` +
      'Screen and window information may be sent to the model. Actions run as your Windows user.'
  });
  return result.response === 1;
}

async function setComputerControl(enabled) {
  if (computerOperationPending) throw new Error('Another computer control change is in progress.');
  computerOperationPending = true;
  try { return await changeComputerControl(enabled); }
  finally { computerOperationPending = false; }
}

async function changeComputerControl(enabled) {
  if (process.platform !== 'win32') throw new Error('Computer control is available only on Windows.');
  if (enabled === Boolean(computerControl)) return {restartScheduled: false};
  if (enabled) {
    const result = await dialog.showMessageBox(mainWindow, {
      type: 'warning', buttons: ['Cancel', 'Enable computer control'], defaultId: 0, cancelId: 0, noLink: true,
      title: 'Enable browser and desktop control?',
      message: 'Allow Orbit to request browser and desktop actions?',
      detail: 'These tools can view your screen, read window content, use the mouse and keyboard, ' +
        'and interact with signed-in websites and applications as your Windows user. Screen and window content ' +
        'may be sent to your model provider. The default asks before each action; you can change this level. ' +
        'This is not a sandbox and cannot control elevated windows or the secure desktop.'
    });
    if (result.response !== 1) return {cancelled: true};
  } else if (computerControl) {
    computerControl.stop();
    computerControl = null;
    await writeSettings({...await readSettings(), computerControlEnabled: false, computerControlMode: 'ask'});
  }
  const config = computerConfigPath();
  await updateComputerMcp(config, enabled);
  if (!enabled) return scheduleCredentialRestart();
  try {
    const settings = await readSettings();
    await writeSettings({...settings, computerControlEnabled: enabled, computerControlMode: 'ask'});
  } catch (error) {
    if (enabled) await updateComputerMcp(config, false);
    throw error;
  }
  return scheduleCredentialRestart();
}

async function setComputerMode(mode) {
  if (!CONTROL_MODES.includes(mode)) throw new Error('Choose a valid computer control level.');
  if (computerOperationPending) throw new Error('Another computer control change is in progress.');
  computerOperationPending = true;
  try {
    if (!computerControl) throw new Error('Enable computer control first.');
    if (mode === computerControl.mode) return {changed: false};
    if (mode !== 'ask') {
      const detail = mode === 'observe'
        ? 'Orbit may automatically capture your screen and read window content, including sensitive information, and send it to the selected model. Mouse and keyboard actions still require approval.'
        : 'Orbit can read your screen and operate the mouse, keyboard, browser, signed-in accounts and applications without further prompts. It can submit forms, change or delete files, and spend money. Untrusted pages or other users with access to this Orbit session can trigger actions. This is not a sandbox.';
      const result = await dialog.showMessageBox(mainWindow, {
        type: 'warning', buttons: ['Cancel', 'Use this level'], defaultId: 0, cancelId: 0, noLink: true,
        title: 'Change computer control level?', message: 'Allow this level of computer access?', detail
      });
      if (result.response !== 1) return {cancelled: true};
    }
    if (!computerControl) throw new Error('Computer control was disabled.');
    const control = computerControl;
    const previous = control.mode;
    control.setMode(mode);
    try { await writeSettings({...await readSettings(), computerControlMode: mode}); }
    catch (error) {
      if (computerControl === control) control.setMode(previous);
      throw error;
    }
    return {changed: true};
  } finally { computerOperationPending = false; }
}

async function setComputerAnimation(value) {
  if (typeof value !== 'boolean') throw new Error('Choose a valid computer animation setting.');
  if (computerOperationPending) throw new Error('Another computer control change is in progress.');
  computerOperationPending = true;
  try {
    if (!computerControl) throw new Error('Enable computer control first.');
    const control = computerControl;
    const previous = control.animate;
    if (previous === value) return {changed: false};
    control.setAnimate(value);
    try { await writeSettings({...await readSettings(), computerControlAnimate: value}); }
    catch (error) {
      if (computerControl === control) control.setAnimate(previous);
      throw error;
    }
    return {changed: true};
  } finally { computerOperationPending = false; }
}

async function saveGitHubSettings(input) {
  const token = normalizeGitHubToken(input);
  await updateGitHubMcp(gitHubConfigPath(), true);
  await writeEncryptedJson(githubCredentialVaultPath, {token}, safeStorage);
  return scheduleCredentialRestart();
}

async function clearGitHubSettings() {
  await updateGitHubMcp(gitHubConfigPath(), false);
  await clearEncryptedJson(githubCredentialVaultPath);
  return scheduleCredentialRestart();
}

function accountConfigPath() {
  const directory = path.join(app.getPath('userData'), 'config', 'opencode');
  if (existsSync(path.join(directory, 'opencode.jsonc'))) {
    throw new Error('An opencode.jsonc file is present. Configure the Orbit account provider in OpenCode instead.');
  }
  return path.join(directory, 'opencode.json');
}

async function createOrbitAccount(input) {
  const config = normalizeAccountConfig(input);
  await signUp(config, input.email, input.password);
  return {created: true};
}

async function connectOrbitAccount(input) {
  const config = normalizeAccountConfig(input);
  const session = await signIn(config, input.email, input.password);
  const models = await listAccountModels(config, session.accessToken);
  await updateOrbitAccountProvider(accountConfigPath(), models);
  if (orbitAccountProxy) {
    await orbitAccountProxy.stop();
    orbitAccountProxy = null;
  }
  await saveProviderApiKey(authFilePath, 'orbit-account', 'local');
  await writeEncryptedJson(orbitAccountVaultPath, {config, session}, safeStorage);
  return scheduleCredentialRestart();
}

async function disconnectOrbitAccount() {
  await updateOrbitAccountProvider(accountConfigPath(), null);
  if (orbitAccountProxy) {
    await orbitAccountProxy.stop();
    orbitAccountProxy = null;
  }
  await removeProviderApiKey(authFilePath, 'orbit-account');
  await clearEncryptedJson(orbitAccountVaultPath);
  return scheduleCredentialRestart();
}

async function openAccountBilling(action) {
  if (!orbitAccountProxy) throw new Error('Connect an Orbit account first.');
  await shell.openExternal(await orbitAccountProxy.billingUrl(action));
}

async function refreshOrbitAccountModels() {
  if (!orbitAccountProxy) throw new Error('Connect an Orbit account first.');
  await updateOrbitAccountProvider(accountConfigPath(), await orbitAccountProxy.models());
  return scheduleCredentialRestart();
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
        {label: 'Phone access unavailable (secure connection required)', enabled: false},
        {
          label: 'Choose another project…',
          click: async () => {
            const selected = await chooseProject(projectPath);
            if (!selected || selected === projectPath) return;
            await writeSettings({...await readSettings(), projectPath: selected});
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
  if (computerControl) {
    computerControl.stop();
    computerControl = null;
  }
  if (githubMcpProxy) {
    githubMcpProxy.server.close();
    githubMcpProxy.server.closeAllConnections();
    githubMcpProxy = null;
  }
  const finish = async () => {
    serverProcess = null;
    if (orbitAccountProxy) {
      await orbitAccountProxy.stop();
      orbitAccountProxy = null;
    }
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
