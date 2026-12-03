const supportedMediaTypes = new Set([
  'audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/x-wav', 'audio/ogg', 'audio/webm',
  'audio/flac', 'video/mp4', 'video/webm', 'video/quicktime'
]);

function createOpenCodeApi({getOrigin, getPassword, projectPath, fetchImpl = fetch}) {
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
        payload = {message: text};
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
    return `/api/session/${encodeURIComponent(sessionId)}${suffix}`;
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
      return {uri: file.uri, name: file.name, source: {type: 'inline'}};
    });
  }

  return {
    async listProviders() {
      const result = await request('/api/provider');
      const payload = result?.data && !Array.isArray(result.data) ? result.data : result;
      const source = Array.isArray(payload?.all) ? payload.all
        : Array.isArray(payload?.data) ? payload.data
          : Array.isArray(payload) ? payload : [];
      const providers = source
        .filter(provider => typeof provider?.id === 'string' && provider.id.length > 0)
        .map(provider => ({
          id: provider.id,
          name: provider.name || provider.id
        }));
      const connected = Array.isArray(payload?.connected)
        ? payload.connected.filter(id => typeof id === 'string')
        : source.filter(provider => provider.connected).map(provider => provider.id);
      return {providers, connectedProviderIDs: connected};
    },

    async listModels() {
      const [models, providers] = await Promise.all([
        request('/api/model'),
        this.listProviders()
      ]);
      const providerIds = new Set(providers.connectedProviderIDs.length
        ? providers.connectedProviderIDs
        : providers.providers.map(provider => provider.id));
      const providerNames = new Map(providers.providers.map(provider => [provider.id, provider.name]));
      return (models?.data || [])
        .filter(model => model.type === 'chat' && model.providerID &&
          providerIds.has(model.providerID) &&
          model.enabled !== false && model.status !== 'disabled')
        .map(model => ({
          id: model.id || model.modelID,
          providerID: model.providerID,
          name: model.name || model.modelID || model.id,
          providerName: providerNames.get(model.providerID) || model.providerID,
          variants: model.variants || {}
        }))
        .filter(model => typeof model.id === 'string' && model.id.length > 0);
    },

    async listSessions() {
      const query = new URLSearchParams({
        limit: '100',
        order: 'desc',
        directory: projectPath
      });
      const result = await request(`/api/session?${query}`);
      return result?.data || [];
    },

    async createSession(model) {
      const body = {
        title: 'New chat',
        location: {directory: projectPath}
      };
      if (model) body.model = modelReference(model);
      const result = await request('/api/session', {method: 'POST', body});
      return result.data;
    },

    async getMessages(sessionId) {
      const result = await request(`${sessionRoute(sessionId, '/message')}?limit=100&order=asc`);
      return result?.data || [];
    },

    async sendPrompt(sessionId, input) {
      if (!input || typeof input.text !== 'string' || input.text.length > 100000) {
        throw new Error('Enter a message of 100,000 characters or fewer.');
      }
      const text = input.text.trim();
      const files = promptFiles(input.files || []);
      if (!text && files.length === 0) throw new Error('Write a message or attach a supported file.');
      return request(sessionRoute(sessionId, '/prompt'), {
        method: 'POST',
        body: {text, files},
        timeoutMs: 30000
      });
    },

    async waitForSession(sessionId) {
      return request(`/api/experimental/session/${encodeURIComponent(sessionId)}/wait`, {
        method: 'POST',
        timeoutMs: 600000
      });
    },

    async listPermissions(sessionId) {
      const result = await request(sessionRoute(sessionId, '/permission'));
      return result?.data || [];
    },

    async replyPermission(sessionId, requestId, reply) {
      if (!['once', 'reject'].includes(reply)) throw new Error('Unsupported permission response.');
      return request(sessionRoute(
        sessionId,
        `/permission/${encodeURIComponent(requestId)}/reply`
      ), {method: 'POST', body: {reply}});
    },

    async setModel(sessionId, model) {
      return request(sessionRoute(sessionId, '/model'), {
        method: 'POST',
        body: {model: modelReference(model)}
      });
    },

    async interrupt(sessionId) {
      return request(sessionRoute(sessionId, '/interrupt'), {method: 'POST'});
    }
  };
}

module.exports = {createOpenCodeApi};
