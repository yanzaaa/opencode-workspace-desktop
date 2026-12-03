const path = require('node:path');

function getOpenCodeBinary({isPackaged, resourcesPath, appPath}) {
  return isPackaged
    ? path.join(resourcesPath, 'opencode', 'opencode.exe')
    : path.join(appPath, 'node_modules', 'opencode-windows-x64-baseline', 'bin', 'opencode.exe');
}

function getOpenCodeEnvironment(
  userData,
  password,
  baseEnvironment = process.env,
  bedrockCredentials = {}
) {
  const inherited = {};
  for (const name of [
    'PATH',
    'SYSTEMROOT',
    'WINDIR',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'TEMP',
    'TMP',
    'COMSPEC',
    'PATHEXT'
  ]) {
    if (baseEnvironment[name] !== undefined) inherited[name] = baseEnvironment[name];
  }

  const configHome = path.join(userData, 'config');
  const environment = {
    ...inherited,
    OPENCODE_SERVER_PASSWORD: password,
    OPENCODE_DISABLE_AUTOUPDATE: 'true',
    OPENCODE_CONFIG_DIR: path.join(configHome, 'opencode'),
    XDG_CONFIG_HOME: configHome,
    XDG_DATA_HOME: path.join(userData, 'data'),
    XDG_STATE_HOME: path.join(userData, 'state'),
    XDG_CACHE_HOME: path.join(userData, 'cache')
  };
  for (const name of [
    'AWS_ACCESS_KEY_ID',
    'AWS_SECRET_ACCESS_KEY',
    'AWS_SESSION_TOKEN',
    'AWS_REGION',
    'AWS_DEFAULT_REGION',
    'AWS_PROFILE'
  ]) {
    if (typeof bedrockCredentials[name] === 'string' && bedrockCredentials[name]) {
      environment[name] = bedrockCredentials[name];
    }
  }
  return environment;
}

module.exports = {getOpenCodeBinary, getOpenCodeEnvironment};
