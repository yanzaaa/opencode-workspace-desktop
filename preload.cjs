const {contextBridge, ipcRenderer} = require('electron');

contextBridge.exposeInMainWorld('desktopChat', {
  listModels: () => ipcRenderer.invoke('chat:list-models'),
  getSettingsSummary: () => ipcRenderer.invoke('chat:get-settings-summary'),
  saveProviderKey: (providerID, key) =>
    ipcRenderer.invoke('chat:save-provider-key', providerID, key),
  saveBedrockSettings: settings =>
    ipcRenderer.invoke('chat:save-bedrock-settings', settings),
  clearBedrockSettings: () => ipcRenderer.invoke('chat:clear-bedrock-settings'),
  listImportedHistory: () => ipcRenderer.invoke('chat:list-imported-history'),
  getImportedConversation: id => ipcRenderer.invoke('chat:get-imported-conversation', id),
  importHistory: (source, sourceName) => ipcRenderer.invoke('chat:import-history', source, sourceName),
  getProjectName: () => ipcRenderer.invoke('chat:project-name'),
  listSessions: () => ipcRenderer.invoke('chat:list-sessions'),
  createSession: model => ipcRenderer.invoke('chat:create-session', model),
  getMessages: sessionId => ipcRenderer.invoke('chat:get-messages', sessionId),
  sendPrompt: (sessionId, input) => ipcRenderer.invoke('chat:send-prompt', sessionId, input),
  waitForSession: sessionId => ipcRenderer.invoke('chat:wait-for-session', sessionId),
  listPermissions: sessionId => ipcRenderer.invoke('chat:list-permissions', sessionId),
  replyPermission: (sessionId, requestId, reply) =>
    ipcRenderer.invoke('chat:reply-permission', sessionId, requestId, reply),
  setModel: (sessionId, model) => ipcRenderer.invoke('chat:set-model', sessionId, model),
  interrupt: sessionId => ipcRenderer.invoke('chat:interrupt', sessionId),
  openAdvanced: () => ipcRenderer.invoke('chat:open-advanced'),
  openConfig: () => ipcRenderer.invoke('chat:open-config')
});
