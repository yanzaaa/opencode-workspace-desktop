const supportedMediaTypes = new Set([
  'audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/x-wav', 'audio/ogg', 'audio/webm',
  'audio/flac', 'video/mp4', 'video/webm', 'video/quicktime'
]);

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeModelRows(payload, providerID) {
  let data = isRecord(payload) && Object.hasOwn(payload, 'data') ? payload.data : payload;
  if (isRecord(data) && Array.isArray(data.data)) data = data.data;
  if (Array.isArray(data)) return data;
  if (!isRecord(data)) return [];
  if (Array.isArray(data.models)) return data.models;

  const rows = [];
  const isModel = model => isRecord(model) &&
    [model.id, model.modelID, model.name, model.type, model.providerID]
      .some(value => typeof value === 'string');
  const append = (modelID, model, fallbackProviderID) => {
    if (!isModel(model)) return;
    rows.push({
      ...model,
      id: model.id || model.modelID || modelID,
      providerID: model.providerID || providerID || fallbackProviderID
    });
  };
  for (const [groupID, group] of Object.entries(data)) {
    if (!isRecord(group)) continue;
    if (isModel(group)) {
      append(groupID, group, '');
      continue;
    }
    for (const [modelID, model] of Object.entries(group)) {
      append(modelID, model, groupID);
    }
  }
  return rows;
}

function createOpenCodeApi({
  getOrigin,
  getPassword,
  projectPath,
  getConnectedProviderIDs = async () => [],
  getAdditionalModels = async () => [],
  fetchImpl = fetch
}) {
  const selectedModels = new Map();
  const pendingPrompts = new Map();
  async function request(route, options = {}) {
    const headers = {
      Authorization: `Basic ${Buffer.from(`opencode:${getPassword()}`).toString('base64')}`
    };
    const init = {method: options.method || 'GET', headers};
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }

    const response = await fetchImpl(new URL(route, getOrigin()), {
      ...init,
      signal: AbortSignal.timeout(options.timeoutMs || 30000)
    });
    const text = response.status === 204 ? '' : await response.text();
    let payload;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        if (response.ok) throw new Error('OpenCode returned an unexpected response.');
        payload = {message: `OpenCode request failed (HTTP ${response.status}).`};
      }
    }
    if (!response.ok) {
      throw new Error(payload?.message || `OpenCode request failed (HTTP ${response.status}).`);
    }
    return payload;
  }

  function sessionRoute(sessionId, suffix = '') {
    if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 128) {
      throw new Error('A valid chat session is required.');
    }
    return `/session/${encodeURIComponent(sessionId)}${suffix}`;
  }

  function projectRoute(route) {
    return `${route}?${new URLSearchParams({directory: projectPath})}`;
  }

  function modelReference(model) {
    if (!model || typeof model.providerID !== 'string' || typeof model.id !== 'string') {
      throw new Error('Select an available model before sending a message.');
    }
    return {providerID: model.providerID, id: model.id};
  }

  function promptFiles(files) {
    if (!Array.isArray(files) || files.length > 8) {
      throw new Error('Attach up to 8 supported files at a time.');
    }
    let totalBytes = 0;
    return files.map(file => {
      if (!file || typeof file.uri !== 'string' || typeof file.name !== 'string') {
        throw new Error('An attachment could not be read.');
      }
      const match = file.uri.match(/^data:([^;,]+);base64,([A-Za-z0-9+/=]+)$/);
      if (!match) throw new Error(`Could not read ${file.name} as a supported file.`);
      const mime = match[1].toLowerCase();
      if (!(mime.startsWith('text/') || mime === 'application/pdf' ||
          mime.startsWith('image/') || supportedMediaTypes.has(mime))) {
        throw new Error(`${file.name} is not a supported file type.`);
      }
      totalBytes += Math.floor(match[2].length * 3 / 4);
      if (totalBytes > 20 * 1024 * 1024) {
        throw new Error('Attachments must total 20 MB or less.');
      }
      return {type: 'file', url: file.uri, filename: file.name, mime};
    });
  }

  return {
    async listProviders() {
      const result = await request(projectRoute('/provider'));
      const payload = result?.data && !Array.isArray(result.data) ? result.data : result;
      const source = Array.isArray(payload?.all) ? payload.all
        : Array.isArray(payload?.data) ? payload.data
          : Array.isArray(payload) ? payload : [];
      const providers = source
        .filter(provider => typeof provider?.id === 'string' && provider.id.length > 0)
        .map(provider => {
          const result = {
            id: provider.id,
            name: provider.name || provider.id
          };
          if (isRecord(provider.models)) result.models = provider.models;
          return result;
        });
      const reportedConnected = Array.isArray(payload?.connected)
        ? payload.connected.filter(id => typeof id === 'string')
        : Array.isArray(result?.connected)
          ? result.connected.filter(id => typeof id === 'string')
          : [];
      const providerConnected = source
        .filter(provider => provider.connected === true)
        .map(provider => provider.id);
      const locallyConnected = await getConnectedProviderIDs();
      const connected = new Set([
        ...reportedConnected,
        ...providerConnected,
        ...(Array.isArray(locallyConnected)
          ? locallyConnected.filter(id => typeof id === 'string')
          : [])
      ]);
      return {providers, connectedProviderIDs: [...connected]};
    },

    async listModels() {
      const [providers, additionalModels] = await Promise.all([
        this.listProviders(),
        getAdditionalModels()
      ]);
      const providerIds = new Set(providers.connectedProviderIDs);
      const providerNames = new Map(providers.providers.map(provider => [provider.id, provider.name]));
      const catalogModels = providers.providers.flatMap(provider =>
        normalizeModelRows(provider.models, provider.id));
      const source = [...catalogModels, ...normalizeModelRows(additionalModels)];
      const uniqueModels = new Map();
      for (const model of source) {
        if ((model.type !== undefined && model.type !== 'chat') || !model.providerID ||
            !providerIds.has(model.providerID) || model.enabled === false ||
            model.status === 'disabled' || model.status === 'deprecated' ||
            model.capabilities?.output?.text === false) continue;
        const normalized = {
          id: model.id || model.modelID,
          providerID: model.providerID,
          name: model.name || model.modelID || model.id,
          providerName: model.providerName || providerNames.get(model.providerID) || model.providerID,
          variants: model.variants || {}
        };
        if (typeof normalized.id === 'string' && normalized.id.length > 0) {
          uniqueModels.set(`${normalized.providerID}/${normalized.id}`, normalized);
        }
      }
      return [...uniqueModels.values()];
    },

    async listSessions() {
      const result = await request(projectRoute('/session'));
      if (!Array.isArray(result)) throw new Error('OpenCode returned an invalid session list.');
      return result;
    },

    async createSession(model) {
      const result = await request(projectRoute('/session'), {method: 'POST', body: {}});
      if (model) {
        const selected = modelReference(model);
        selectedModels.set(result.id, selected);
        return {...result, model: selected};
      }
      return result;
    },

    async getMessages(sessionId) {
      const result = await request(projectRoute(sessionRoute(sessionId, '/message')));
      if (!Array.isArray(result)) throw new Error('OpenCode returned invalid messages.');
      return result.map(({info, parts}) => ({
        ...info,
        type: info.role,
        parts,
        error: info.error?.data || info.error
      }));
    },

    async sendPrompt(sessionId, input) {
      if (!input || typeof input.text !== 'string' || input.text.length > 100000) {
        throw new Error('Enter a message of 100,000 characters or fewer.');
      }
      const text = input.text.trim();
      const files = promptFiles(input.files || []);
      if (!text && files.length === 0) throw new Error('Write a message or attach a supported file.');
      if (pendingPrompts.has(sessionId)) throw new Error('This chat already has a message running.');
      const model = input.model ? modelReference(input.model) : selectedModels.get(sessionId);
      if (!model) throw new Error('Select an available model before sending a message.');
      selectedModels.set(sessionId, model);
      const promise = request(projectRoute(sessionRoute(sessionId, '/message')), {
        method: 'POST',
        body: {
          model: {providerID: model.providerID, modelID: model.id},
          parts: [...(text ? [{type: 'text', text}] : []), ...files]
        },
        timeoutMs: 600000
      });
      pendingPrompts.set(sessionId, promise.then(() => null, error => error));
    },

    async waitForSession(sessionId) {
      sessionRoute(sessionId);
      const pending = pendingPrompts.get(sessionId);
      if (!pending) throw new Error('No message is running in this chat.');
      try {
        const error = await pending;
        if (error) throw error;
      } finally {
        pendingPrompts.delete(sessionId);
      }
    },

    async listPermissions(sessionId) {
      sessionRoute(sessionId);
      const result = await request(projectRoute('/permission'));
      if (!Array.isArray(result)) throw new Error('OpenCode returned invalid permissions.');
      return result.filter(item => item.sessionID === sessionId).map(item => ({
        ...item, action: item.permission, resources: item.patterns
      }));
    },

    async replyPermission(sessionId, requestId, reply) {
      if (!['once', 'reject'].includes(reply)) throw new Error('Unsupported permission response.');
      sessionRoute(sessionId);
      if (typeof requestId !== 'string' || !requestId || requestId.length > 128) {
        throw new Error('A valid permission request is required.');
      }
      const permissions = await this.listPermissions(sessionId);
      if (!permissions.some(item => item.id === requestId)) {
        throw new Error('This permission request is no longer pending in the selected chat.');
      }
      return request(projectRoute(`/permission/${encodeURIComponent(requestId)}/reply`),
        {method: 'POST', body: {reply}});
    },

    async setModel(sessionId, model) {
      sessionRoute(sessionId);
      selectedModels.set(sessionId, modelReference(model));
    },

    async interrupt(sessionId) {
      return request(projectRoute(sessionRoute(sessionId, '/abort')), {method: 'POST'});
    }
  };
}

module.exports = {createOpenCodeApi};
