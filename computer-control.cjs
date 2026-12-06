const http = require('node:http');
const {spawn} = require('node:child_process');
const {randomBytes} = require('node:crypto');
const {McpServer} = require('@modelcontextprotocol/sdk/server/mcp.js');
const {StreamableHTTPServerTransport} = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const {z} = require('zod');

const point = z.number().int().min(-100000).max(100000);
const windowId = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const processId = z.number().int().min(1).max(0xffffffff);
const runtimeId = z.array(z.number().int().min(-2147483648).max(2147483647)).min(1).max(64);
const keys = {
  ENTER: 0x0d, TAB: 0x09, ESCAPE: 0x1b, BACKSPACE: 0x08, DELETE: 0x2e,
  SPACE: 0x20, LEFT: 0x25, UP: 0x26, RIGHT: 0x27, DOWN: 0x28,
  HOME: 0x24, END: 0x23, PAGEUP: 0x21, PAGEDOWN: 0x22, INSERT: 0x2d
};
const modifiers = {CTRL: 0x11, SHIFT: 0x10, ALT: 0x12, WIN: 0x5b};

function keyCode(key) {
  if (Object.hasOwn(keys, key)) return keys[key];
  if (/^[A-Z0-9]$/.test(key)) return key.charCodeAt(0);
  if (/^F(?:[1-9]|1[0-2])$/.test(key)) return 0x70 + Number(key.slice(1)) - 1;
  throw new Error('Unsupported key.');
}

function createWindowsAutomation(scriptPath, executable) {
  return async (request, signal) => {
    if (signal?.aborted) throw new Error('Computer control is disabled.');
    return new Promise((resolve, reject) => {
      const child = spawn(executable, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', scriptPath], {stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true});
      let output = '';
      let errorOutput = '';
      let settled = false;
      const timer = setTimeout(() => child.kill(), 30000);
      const abort = () => {
        if (['foreground', 'point_target', 'point_element_target', 'window_target', 'field_target', 'element_target', 'windows', 'capture', 'capture_window', 'inspect'].includes(request.action)) child.kill();
      };
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        if (error) reject(error); else resolve(value);
      };
      signal?.addEventListener('abort', abort, {once: true});
      child.on('error', () => finish(new Error('Could not start the Windows automation helper.')));
      child.stdout.on('data', chunk => {
        output += chunk.toString('utf8');
        if (output.length > 24 * 1024 * 1024) child.kill();
      });
      child.stderr.on('data', chunk => { errorOutput = (errorOutput + chunk.toString('utf8')).slice(-2000); });
      child.on('close', code => {
        if (signal?.aborted) return finish(new Error('Computer control was disabled.'));
        if (code !== 0) return finish(new Error(errorOutput.trim() || 'The Windows automation helper failed.'));
        try { finish(null, JSON.parse(output)); }
        catch { finish(new Error('The Windows automation helper returned invalid data.')); }
      });
      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify(request), 'utf8');
    });
  };
}

const CONTROL_MODES = ['ask', 'observe', 'auto'];

async function createComputerControl({confirm, automate, openUrl, mode = 'ask', animate = false}) {
  if (!CONTROL_MODES.includes(mode)) throw new Error('Invalid computer control mode.');
  if (typeof animate !== 'boolean') throw new Error('Invalid computer animation setting.');
  const secretPath = `/${randomBytes(32).toString('hex')}`;
  let stopped = false;
  let busy = false;
  const controller = new AbortController();

  async function perform(action, args) {
    if (stopped) throw new Error('Computer control is disabled.');
    if (busy) throw new Error('Another computer action is awaiting confirmation or running.');
    busy = true;
    try {
      let target;
      if (['type', 'key', 'inspect', 'focus', 'set_value', 'invoke', 'capture_window', 'scroll_window'].includes(action)) {
        if (args.window !== undefined || args.processId !== undefined || ['focus', 'set_value', 'invoke', 'capture_window', 'scroll_window'].includes(action)) {
          if (args.window === undefined || args.processId === undefined) {
            throw new Error('Provide both the window handle and process ID from list_windows.');
          }
          target = await automate({action: 'window_target', window: args.window, processId: args.processId}, controller.signal);
        } else {
          target = await automate({action: 'foreground'}, controller.signal);
        }
      } else if (['click', 'drag', 'scroll', 'activate'].includes(action)) {
        target = await automate({action: 'point_target', x: args.x, y: args.y}, controller.signal);
      }
      if (target) {
        if (!Number.isSafeInteger(target.window) || target.window === 0 ||
            !Number.isSafeInteger(target.processId) || target.processId < 1) {
          throw new Error('No active target window. Click the target and try again.');
        }
      }
      if (action === 'set_value' || action === 'invoke') {
        const element = await automate({action: action === 'set_value' ? 'field_target' : 'element_target', window: target.window,
          processId: target.processId, runtimeId: args.runtimeId}, controller.signal);
        if (typeof element.name !== 'string' || !element.name) throw new Error('The target element has no accessible name.');
        target.elementName = element.name;
        if (action === 'set_value') {
          if (typeof element.valueHash !== 'string' || !/^[0-9a-f]{64}$/.test(element.valueHash)) {
            throw new Error('The target field value could not be verified.');
          }
          target.valueHash = element.valueHash;
        }
      }
      if (action === 'activate') {
        if (!windowId.safeParse(target.rootWindow).success || !processId.safeParse(target.rootProcessId).success) {
          throw new Error('The target window could not be verified.');
        }
        const element = await automate({action: 'point_element_target', x: args.x, y: args.y,
          window: target.window, processId: target.processId, rootWindow: target.rootWindow,
          rootProcessId: target.rootProcessId}, controller.signal);
        if (typeof element.name !== 'string' || !element.name.trim() || element.name.length > 300 ||
            !runtimeId.safeParse(element.runtimeId).success) {
          throw new Error('The target element could not be verified.');
        }
        target.elementName = element.name;
        target.runtimeId = element.runtimeId;
      }
      if (action === 'click' && args.button === 'left' && args.count === 1 &&
          windowId.safeParse(target.rootWindow).success && processId.safeParse(target.rootProcessId).success) {
        const element = await automate({action: 'point_element_target', x: args.x, y: args.y,
          window: target.window, processId: target.processId, rootWindow: target.rootWindow,
          rootProcessId: target.rootProcessId, optional: true}, controller.signal);
        if (element.supported !== false) {
          if (element.supported !== true || typeof element.name !== 'string' || !element.name.trim() ||
              element.name.length > 300 || !runtimeId.safeParse(element.runtimeId).success) {
            throw new Error('The target element could not be verified.');
          }
          target.fallbackName = element.name;
          target.fallbackRuntimeId = element.runtimeId;
        }
      }
      const needsApproval = () => mode === 'ask' || (mode === 'observe' && !['capture', 'capture_window', 'inspect', 'windows'].includes(action));
      const approvalTitle = target?.fallbackName
        ? `${target.title || 'Window'}\nIf covered, activate accessible element: ${target.fallbackName}`
        : target?.elementName ? `${target.title || 'Window'}\nElement: ${target.elementName}` : target?.title;
      if (needsApproval() && !await confirm(action, args, approvalTitle)) {
        throw new Error('Computer action was not approved.');
      }
      if (stopped) throw new Error('Computer control is disabled.');
      if (action === 'open_browser') {
        await openUrl(args.url);
        return {content: [{type: 'text', text: 'Opened the URL in the default browser.'}]};
      }
      const input = {...args, action};
      if (animate && ['move', 'click', 'drag', 'scroll', 'type'].includes(action)) input.animate = true;
      if (target) {
        input.window = action === 'activate' ? target.rootWindow : target.window;
        input.processId = action === 'activate' ? target.rootProcessId : target.processId;
        if (target.elementName !== undefined) input.elementName = target.elementName;
        if (target.valueHash !== undefined) input.valueHash = target.valueHash;
        if (target.fallbackName !== undefined) {
          input.fallbackName = target.fallbackName;
          input.fallbackRuntimeId = target.fallbackRuntimeId;
        }
        if (action === 'activate') {
          input.action = 'invoke';
          input.runtimeId = target.runtimeId;
          delete input.x;
          delete input.y;
        } else if (target.rootWindow !== undefined) {
          input.rootWindow = target.rootWindow;
          input.rootProcessId = target.rootProcessId;
        }
      }
      if (action === 'key') {
        input.keyCode = keyCode(args.key);
        input.modifierCodes = args.modifiers.map(name => modifiers[name]);
        delete input.key;
        delete input.modifiers;
      }
      const result = await automate(input, controller.signal);
      if (stopped) throw new Error('Computer control is disabled.');
      if (action === 'capture') {
        if (typeof result.image !== 'string' || result.image.length > 20 * 1024 * 1024) {
          throw new Error('The screenshot is too large to send.');
        }
        return {content: [
          {type: 'text', text: `Virtual desktop: origin (${result.x}, ${result.y}), ${result.width} by ${result.height} pixels. Add the origin to image coordinates before clicking.`},
          {type: 'image', data: result.image, mimeType: 'image/png'}
        ]};
      }
      if (action === 'capture_window') {
        if (typeof result.image !== 'string' || result.image.length > 20 * 1024 * 1024) {
          throw new Error('The window image is too large to send.');
        }
        return {content: [
          {type: 'text', text: `Window image: ${result.width} by ${result.height} pixels, captured without bringing the window forward. Image coordinates are relative to the window; use inspect_window for screen coordinates.`},
          {type: 'image', data: result.image, mimeType: 'image/png'}
        ]};
      }
      if (action === 'scroll_window') {
        return {content: [{type: 'text', text: `Scrolled ${JSON.stringify(String(result.name ?? ''))} to ${Number(result.percent)}%.`}]};
      }
      if (action === 'inspect' || action === 'windows') return {content: [{type: 'text', text: JSON.stringify(result)}]};
      if (action === 'click' && result.method === 'accessibility') {
        return {content: [{type: 'text', text: 'Activated the approved accessible control because the point was covered.'}]};
      }
      return {content: [{type: 'text', text: 'Action completed.'}]};
    } finally { busy = false; }
  }

  function makeMcpServer() {
    const mcp = new McpServer({name: 'Orbit computer control', version: '1.0.0'});
    const register = (name, description, inputSchema, action) => mcp.registerTool(name, {
      description: `${description} Behavior depends on the computer-control level chosen in Orbit settings.`,
      inputSchema
    }, async args => {
      try { return await perform(action, args); }
      catch (error) { return {isError: true, content: [{type: 'text', text: error.message}]}; }
    });
    register('screen', 'Capture the entire Windows virtual desktop. Screen contents are sent to the model.', {}, 'capture');
    register('capture_window', 'Capture one window identified by list_windows, even if it is covered by other windows, without moving the cursor or changing focus. Window contents are sent to the model. Minimized windows cannot be captured.', {
      window: windowId, processId
    }, 'capture_window');
    register('list_windows', 'List visible top-level windows with handles, process IDs and titles.', {}, 'windows');
    register('focus_window', 'Focus a window identified by list_windows. Minimized windows are restored.', {
      window: windowId, processId
    }, 'focus');
    register('inspect_window', 'Read visible accessibility element names, runtime IDs and screen coordinates from the active window or a window identified by list_windows. If results are truncated, use nameContains to find controls by name. Prefer invoke_element for supported buttons and links, and set_text_field when replacing a supported field value; these avoid coordinate and focus problems.', {
      window: windowId.optional(), processId: processId.optional(),
      nameContains: z.string().min(1).max(200).optional()
    }, 'inspect');
    register('set_text_field', 'Set a visible, non-password editable field using its runtimeId from inspect_window. Replaces its entire value.', {
      window: windowId, processId, runtimeId,
      text: z.string().max(200).refine(value => !/[\x00-\x08\x0b-\x1f\x7f]/.test(value))
    }, 'set_value');
    register('invoke_element', 'Activate a named button, link or menu item using its runtimeId from inspect_window. This uses accessibility rather than a physical click, and may work when another window covers the target after approval.', {
      window: windowId, processId, runtimeId
    }, 'invoke');
    register('activate_at', 'Activate the named accessible button, link or menu item currently visible at screen coordinates. The target is captured before approval and verified again afterward, so it can work if an approval window covers it. This invokes accessibility and is not a physical mouse click.', {
      x: point, y: point
    }, 'activate');
    register('scroll_window', 'Scroll the largest visible scrollable area of a window identified by list_windows, or the one whose accessible name contains nameContains, using accessibility. Works in the background without moving the cursor or changing focus. amount is in pages; positive is up (or left when horizontal) and negative is down (or right). Then use inspect_window or capture_window to see newly visible content.', {
      window: windowId, processId, amount: z.number().int().min(-20).max(20).refine(value => value !== 0),
      horizontal: z.boolean().default(false), nameContains: z.string().min(1).max(200).optional()
    }, 'scroll_window');
    register('click', 'Click absolute screen coordinates with the physical mouse. Physical mouse and keyboard tools wait for the person at the computer to pause and fail if they keep working; when someone may be using the computer, prefer inspect_window, invoke_element, set_text_field, scroll_window and capture_window, which work in the background. A single left click on a supported named accessible button, link or menu item can instead activate that same control if the target is covered after approval.', {
      x: point, y: point, button: z.enum(['left', 'right']).default('left'), count: z.number().int().min(1).max(2).default(1)
    }, 'click');
    register('move', 'Move the mouse to absolute screen coordinates.', {x: point, y: point}, 'move');
    register('drag', 'Drag from one absolute screen coordinate to another.', {
      x: point, y: point, endX: point, endY: point
    }, 'drag');
    register('scroll', 'Scroll at absolute screen coordinates; positive is up and negative is down.', {
      x: point, y: point, amount: z.number().int().min(-1200).max(1200).refine(value => value !== 0)
    }, 'scroll');
    register('type_text', 'Type literal text into the previously active window or a window identified by list_windows. Supply both window and processId together.', {
      text: z.string().min(1).max(200).refine(value => !/[\x00-\x08\x0b-\x1f\x7f]/.test(value)),
      window: windowId.optional(), processId: processId.optional()
    }, 'type');
    register('press_key', 'Press a key with optional modifiers in the previously active window or a window identified by list_windows. Supply both window and processId together.', {
      key: z.string().refine(value => { try { keyCode(value); return true; } catch { return false; } }),
      modifiers: z.array(z.enum(['CTRL', 'SHIFT', 'ALT', 'WIN'])).max(4)
        .refine(value => new Set(value).size === value.length).default([]),
      window: windowId.optional(), processId: processId.optional()
    }, 'key');
    register('open_browser', 'Open an HTTP(S) URL in the default browser.', {
      url: z.string().max(512).refine(value => {
        try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password; }
        catch { return false; }
      })
    }, 'open_browser');
    return mcp;
  }

  const server = http.createServer(async (req, res) => {
    if (stopped || req.url !== secretPath || req.headers.origin ||
        req.headers.host !== `127.0.0.1:${server.address().port}`) {
      res.writeHead(404).end();
      return;
    }
    if (req.method !== 'POST') { res.writeHead(405, {Allow: 'POST'}).end(); return; }
    const mcp = makeMcpServer();
    const transport = new StreamableHTTPServerTransport({sessionIdGenerator: undefined, enableJsonResponse: true});
    res.on('close', () => { void transport.close(); void mcp.close(); });
    try {
      await mcp.connect(transport);
      await transport.handleRequest(req, res);
    } catch {
      if (!res.headersSent) res.writeHead(500).end('Computer control request failed.');
      else res.destroy();
    }
  });
  server.headersTimeout = 15000;
  server.requestTimeout = 30000;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}${secretPath}`,
    get mode() { return mode; },
    get animate() { return animate; },
    setMode(value) {
      if (stopped || !CONTROL_MODES.includes(value)) throw new Error('Invalid computer control mode.');
      mode = value;
    },
    setAnimate(value) {
      if (stopped || typeof value !== 'boolean') throw new Error('Invalid computer animation setting.');
      animate = value;
    },
    stop() {
      stopped = true;
      controller.abort();
      server.close();
      server.closeAllConnections();
    }
  };
}

module.exports = {CONTROL_MODES, createComputerControl, createWindowsAutomation, keyCode};
