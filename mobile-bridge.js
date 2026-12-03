if (!window.desktopChat) {
  document.documentElement.dataset.mobile = 'true';
  const request = async (route, options = {}) => {
    const response = await fetch(`/api/chat/${route}`, {
      ...options,
      cache: 'no-store',
      credentials: 'same-origin',
      headers: {
        ...(options.body ? {'Content-Type': 'application/json'} : {}),
        ...options.headers
      }
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(result.message || `Mobile chat request failed (HTTP ${response.status}).`);
    }
    return result;
  };
  const post = (route, body) => request(route, {
    method: 'POST',
    body: JSON.stringify(body)
  });
  const query = (route, values) => `${route}?${new URLSearchParams(values)}`;

  window.mobileChat = {
    getProjectName: () => request('project-name'),
    listImportedHistory: () => request('imported-history'),
    getImportedConversation: id => request(`imported-history/${encodeURIComponent(id)}`),
    importHistory: (source, sourceName) =>
      post('imported-history', {source, sourceName}),
    listModels: () => request('models'),
    listSessions: () => request('sessions'),
    getMessages: sessionId => request(query('messages', {sessionId})),
    createSession: model => post('sessions', {model}),
    sendPrompt: (sessionId, input) => post('prompt', {sessionId, input}),
    waitForSession: sessionId => post('wait', {sessionId}),
    listPermissions: sessionId => request(query('permissions', {sessionId})),
    replyPermission: (sessionId, requestId, reply) =>
      post('permission-reply', {sessionId, requestId, reply}),
    setModel: (sessionId, model) => post('model', {sessionId, model}),
    interrupt: sessionId => post('interrupt', {sessionId}),
    openAdvanced: () => Promise.reject(new Error('Open provider settings on the Orbit desktop app.')),
    openConfig: () => Promise.reject(new Error('Open MCP and plugin settings on the Orbit desktop app.'))
  };
}
