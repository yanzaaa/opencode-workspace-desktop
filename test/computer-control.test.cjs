const test = require('node:test');
const assert = require('node:assert/strict');
const {Client} = require('@modelcontextprotocol/sdk/client/index.js');
const {StreamableHTTPClientTransport} = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const {mkdtemp, mkdir, rm} = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createComputerControl, keyCode} = require('../computer-control.cjs');
const {updateComputerMcp} = require('../github-mcp.cjs');
const {getOpenCodeEnvironment, getOpenCodeBinary} = require('../opencode-runtime.cjs');

async function connect(control) {
  const client = new Client({name: 'test', version: '1.0'});
  await client.connect(new StreamableHTTPClientTransport(new URL(control.url)));
  return client;
}

test('computer tools require approval and execute only validated actions', async () => {
  const requests = [];
  const confirmations = [];
  let approved = false;
  const control = await createComputerControl({
    confirm: async (action, args, title) => { confirmations.push({action, args, title}); return approved; },
    automate: async request => {
      requests.push(request);
      if (['foreground', 'point_target', 'window_target'].includes(request.action)) return {window: 123, processId: 456, title: 'Target'};
      if (request.action === 'capture') return {x: 0, y: 0, width: 10, height: 10, image: 'cG5n'};
      if (request.action === 'windows') return {windows: [{window: 123, processId: 456, title: 'Target'}]};
      return {};
    },
    openUrl: async url => requests.push({url})
  });
  const client = await connect(control);
  try {
    const tools = await client.listTools();
    assert.ok(tools.tools.some(tool => tool.name === 'screen'));
    assert.ok(tools.tools.some(tool => tool.name === 'open_browser'));
    assert.ok(tools.tools.some(tool => tool.name === 'activate_at'));
    const rejected = await client.callTool({name: 'click', arguments: {x: 5, y: 7}});
    assert.equal(rejected.isError, true);
    assert.deepEqual(requests, [{action: 'point_target', x: 5, y: 7}]);
    approved = true;
    const clicked = await client.callTool({name: 'click', arguments: {x: 5, y: 7}});
    assert.notEqual(clicked.isError, true);
    assert.deepEqual(requests[2], {action: 'click', x: 5, y: 7, button: 'left', count: 1, window: 123, processId: 456});
    const typed = await client.callTool({name: 'type_text', arguments: {text: 'hello'}});
    assert.notEqual(typed.isError, true);
    assert.deepEqual(requests.slice(3), [{action: 'foreground'}, {action: 'type', text: 'hello', window: 123, processId: 456}]);
    assert.equal(confirmations.at(-1).title, 'Target');
    const invalidTarget = await client.callTool({name: 'type_text', arguments: {text: 'hello', window: 123}});
    assert.equal(invalidTarget.isError, true);
    const focused = await client.callTool({name: 'focus_window', arguments: {window: 123, processId: 456}});
    assert.notEqual(focused.isError, true);
    assert.deepEqual(requests.slice(-2), [
      {action: 'window_target', window: 123, processId: 456},
      {action: 'focus', window: 123, processId: 456}
    ]);
    const screenshot = await client.callTool({name: 'screen', arguments: {}});
    assert.equal(screenshot.content[1].type, 'image');
    const inspection = await client.callTool({name: 'inspect_window', arguments: {nameContains: 'Search'}});
    assert.notEqual(inspection.isError, true);
    assert.deepEqual(requests.at(-1), {action: 'inspect', nameContains: 'Search', window: 123, processId: 456});
    const invalidFilter = await client.callTool({name: 'inspect_window', arguments: {nameContains: ''}});
    assert.equal(invalidFilter.isError, true);
    const invalid = await client.callTool({name: 'open_browser', arguments: {url: 'file:///C:/test'}});
    assert.equal(invalid.isError, true);
    assert.equal(requests.some(item => item.url), false);
    const good = await client.callTool({name: 'open_browser', arguments: {url: 'https://example.test/'}});
    assert.notEqual(good.isError, true);
    assert.equal(requests.at(-1).url, 'https://example.test/');
    const crossOrigin = await fetch(control.url, {method: 'POST', headers: {origin: 'https://example.test'}});
    assert.equal(crossOrigin.status, 404);
  } finally { await client.close(); control.stop(); }
});

test('animation is opt-in and applies only to physical actions', async () => {
  const requests = [];
  await assert.rejects(createComputerControl({mode: 'auto', animate: 'yes'}), /Invalid computer animation/);
  const control = await createComputerControl({
    mode: 'auto',
    confirm: async () => { throw new Error('Unexpected approval'); },
    automate: async request => {
      requests.push(request);
      if (['foreground', 'point_target'].includes(request.action)) return {window: 123, processId: 456};
      return {};
    },
    openUrl: async () => {}
  });
  const client = await connect(control);
  try {
    assert.equal(control.animate, false);
    await client.callTool({name: 'move', arguments: {x: 1, y: 2}});
    assert.equal(requests.at(-1).animate, undefined);
    assert.throws(() => control.setAnimate('true'), /Invalid computer animation/);
    control.setAnimate(true);
    const calls = [
      ['move', {x: 1, y: 2}, 'move'],
      ['click', {x: 1, y: 2}, 'click'],
      ['drag', {x: 1, y: 2, endX: 3, endY: 4}, 'drag'],
      ['scroll', {x: 1, y: 2, amount: 120}, 'scroll'],
      ['type_text', {text: 'Hello \u{1f30d}'}, 'type']
    ];
    for (const [name, args, action] of calls) {
      const result = await client.callTool({name, arguments: args});
      assert.notEqual(result.isError, true);
      assert.equal(requests.at(-1).action, action);
      assert.equal(requests.at(-1).animate, true);
    }
    await client.callTool({name: 'list_windows', arguments: {}});
    assert.equal(requests.at(-1).animate, undefined);
    control.setAnimate(false);
    await client.callTool({name: 'move', arguments: {x: 1, y: 2}});
    assert.equal(requests.at(-1).animate, undefined);
  } finally { await client.close(); control.stop(); }
  assert.throws(() => control.setAnimate(true), /Invalid computer animation/);
});

test('capture_window reads a targeted window without approval in observe mode', async () => {
  const requests = [];
  const control = await createComputerControl({
    mode: 'observe',
    confirm: async () => { throw new Error('Unexpected approval'); },
    automate: async request => {
      requests.push(request);
      if (request.action === 'window_target') return {window: 123, processId: 456, title: 'Target'};
      if (request.action === 'capture_window') return {width: 4, height: 3, image: 'cG5n'};
      return {};
    },
    openUrl: async () => {}
  });
  const client = await connect(control);
  try {
    assert.equal((await client.callTool({name: 'capture_window', arguments: {}})).isError, true);
    const result = await client.callTool({name: 'capture_window', arguments: {window: 123, processId: 456}});
    assert.notEqual(result.isError, true);
    assert.equal(result.content[1].type, 'image');
    assert.deepEqual(requests, [
      {action: 'window_target', window: 123, processId: 456},
      {action: 'capture_window', window: 123, processId: 456}
    ]);
    const scrolled = await client.callTool({name: 'scroll_window', arguments: {window: 123, processId: 456, amount: -2}});
    assert.equal(scrolled.isError, true, 'Scrolling changes the window, so observe mode still asks first.');
    assert.equal((await client.callTool({name: 'scroll_window', arguments: {window: 123, processId: 456, amount: 0}})).isError, true);
  } finally { await client.close(); control.stop(); }
});

test('Windows cursor easing compiles and stays on the intended path', {skip: process.platform !== 'win32'}, async () => {
  const executable = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const scriptPath = path.resolve(__dirname, '..', 'desktop-automation.ps1').replace(/'/g, "''");
  const command = `$ErrorActionPreference='Stop'; $s=[IO.File]::ReadAllText('${scriptPath}'); ` +
    `$m=[regex]::Match($s,"(?s)Add-Type -TypeDefinition @'\\r?\\n(.*?)\\r?\\n'@"); ` +
    `if (-not $m.Success) { throw 'Could not extract OrbitDesktop' }; Add-Type -TypeDefinition $m.Groups[1].Value; ` +
    `$points=@(0..12 | ForEach-Object { $p=[OrbitDesktop]::CursorWaypoint(100,-40,-20,80,$_,12); @{x=$p.x;y=$p.y} }); ` +
    `$points | ConvertTo-Json -Compress`;
  const {stdout} = await promisify(execFile)(executable, ['-NoProfile', '-NonInteractive', '-Command', command], {timeout: 30000});
  const points = JSON.parse(stdout);
  assert.deepEqual(points[0], {x: 100, y: -40});
  assert.deepEqual(points.at(-1), {x: -20, y: 80});
  assert.deepEqual(points[6], {x: 40, y: 20});
  for (let i = 1; i < points.length; i++) {
    assert.ok(points[i].x <= points[i - 1].x && points[i].y >= points[i - 1].y);
  }
  assert.ok(points[1].y + 40 < points[6].y - points[5].y);
});

test('disabling during approval prevents the action', async () => {
  let begin, approve;
  const started = new Promise(resolve => { begin = resolve; });
  const waiting = new Promise(resolve => { approve = resolve; });
  let executed = false;
  const control = await createComputerControl({
    confirm: async () => { begin(); await waiting; return true; },
    automate: async request => {
      if (request.action === 'point_target') return {window: 123, processId: 456};
      executed = true;
      return {};
    },
    openUrl: async () => { executed = true; }
  });
  const client = await connect(control);
  try {
    const pending = client.callTool({name: 'click', arguments: {x: 1, y: 1}}).catch(() => null);
    await started;
    control.stop();
    approve();
    await pending;
    assert.equal(executed, false);
  } finally { await client.close(); control.stop(); }
});

test('explicit targets are validated before approval and again when acted on', async () => {
  let confirms = 0;
  const requests = [];
  const control = await createComputerControl({
    confirm: async () => { confirms++; return true; },
    automate: async request => {
      requests.push(request);
      if (request.action === 'window_target') {
        if (request.processId !== 456) throw new Error('The target window is no longer available.');
        return {window: request.window, processId: request.processId, title: 'Target'};
      }
      if (request.action === 'focus') throw new Error('The target window is no longer available.');
      return {};
    },
    openUrl: async () => {}
  });
  const client = new Client({name: 'test', version: '1.0'});
  await client.connect(new StreamableHTTPClientTransport(new URL(control.url)));
  try {
    const stale = await client.callTool({name: 'focus_window', arguments: {window: 123, processId: 457}});
    assert.equal(stale.isError, true);
    assert.equal(confirms, 0);
    const changed = await client.callTool({name: 'focus_window', arguments: {window: 123, processId: 456}});
    assert.equal(changed.isError, true);
    assert.equal(confirms, 1);
    assert.deepEqual(requests.map(request => request.action), ['window_target', 'window_target', 'focus']);
  } finally { await client.close(); control.stop(); }
});

test('setting an accessible text field requires approval and preserves its target identity', async () => {
  const requests = [];
  let approved = false;
  const control = await createComputerControl({
    confirm: async () => approved,
    automate: async request => {
      requests.push(request);
      if (request.action === 'window_target') return {window: request.window, processId: request.processId, title: 'Target'};
      if (request.action === 'field_target') return {name: 'Message', valueHash: 'a'.repeat(64)};
      if (request.action === 'element_target') return {name: 'Message'};
      return {};
    },
    openUrl: async () => {}
  });
  const client = await connect(control);
  try {
    const args = {window: 123, processId: 456, runtimeId: [42, -7, 9], text: 'sample'};
    assert.equal((await client.callTool({name: 'set_text_field', arguments: args})).isError, true);
    assert.deepEqual(requests.map(request => request.action), ['window_target', 'field_target']);
    approved = true;
    assert.notEqual((await client.callTool({name: 'set_text_field', arguments: args})).isError, true);
    assert.deepEqual(requests.at(-1), {...args, action: 'set_value', elementName: 'Message', valueHash: 'a'.repeat(64)});
    assert.equal((await client.callTool({name: 'set_text_field', arguments: {...args, runtimeId: []}})).isError, true);
    const invoke = {window: 123, processId: 456, runtimeId: [42, -7, 9]};
    approved = false;
    assert.equal((await client.callTool({name: 'invoke_element', arguments: invoke})).isError, true);
    approved = true;
    assert.notEqual((await client.callTool({name: 'invoke_element', arguments: invoke})).isError, true);
    assert.deepEqual(requests.at(-1), {...invoke, action: 'invoke', elementName: 'Message'});
  } finally { await client.close(); control.stop(); }
});

test('point activation requires approval and preserves accessible target identity', async () => {
  const requests = [];
  let approved = false;
  const control = await createComputerControl({
    confirm: async (action, args, title) => {
      assert.equal(action, 'activate');
      assert.equal(title, 'Target\nElement: Submit');
      return approved;
    },
    automate: async request => {
      requests.push(request);
      if (request.action === 'point_target') return {window: 123, processId: 456, rootWindow: 124, rootProcessId: 456, title: 'Target'};
      if (request.action === 'point_element_target') return {name: 'Submit', runtimeId: [42, -7, 9]};
      return {};
    },
    openUrl: async () => {}
  });
  const client = await connect(control);
  try {
    const args = {x: 10, y: 20};
    assert.equal((await client.callTool({name: 'activate_at', arguments: args})).isError, true);
    assert.deepEqual(requests.map(request => request.action), ['point_target', 'point_element_target']);
    approved = true;
    assert.notEqual((await client.callTool({name: 'activate_at', arguments: args})).isError, true);
    assert.deepEqual(requests.at(-1), {
      action: 'invoke', window: 124, processId: 456, runtimeId: [42, -7, 9], elementName: 'Submit'
    });
  } finally { await client.close(); control.stop(); }
});

test('point activation rejects unverifiable targets before approval', async () => {
  let confirms = 0;
  const requests = [];
  const control = await createComputerControl({
    confirm: async () => { confirms++; return true; },
    automate: async request => {
      requests.push(request);
      if (request.action === 'point_target') return {window: 123, processId: 456, rootWindow: 124, rootProcessId: 456};
      if (request.action === 'point_element_target') return {name: 'Submit', runtimeId: []};
      return {};
    },
    openUrl: async () => {}
  });
  const client = await connect(control);
  try {
    assert.equal((await client.callTool({name: 'activate_at', arguments: {x: 10, y: 20}})).isError, true);
    assert.equal(confirms, 0);
    assert.deepEqual(requests.map(request => request.action), ['point_target', 'point_element_target']);
  } finally { await client.close(); control.stop(); }
});

test('single left clicks preserve the approved accessible target as a covered-window fallback', async () => {
  const requests = [];
  let approved = false;
  const control = await createComputerControl({
    confirm: async (action, args, title) => {
      assert.equal(action, 'click');
      assert.equal(title, 'Target\nIf covered, activate accessible element: Submit');
      return approved;
    },
    automate: async request => {
      requests.push(request);
      if (request.action === 'point_target') return {window: 123, processId: 456, rootWindow: 124, rootProcessId: 456, title: 'Target'};
      if (request.action === 'point_element_target') return {supported: true, name: 'Submit', runtimeId: [42, 9]};
      return {method: 'accessibility'};
    },
    openUrl: async () => {}
  });
  const client = await connect(control);
  try {
    const args = {x: 10, y: 20};
    assert.equal((await client.callTool({name: 'click', arguments: args})).isError, true);
    assert.deepEqual(requests.map(item => item.action), ['point_target', 'point_element_target']);
    approved = true;
    const result = await client.callTool({name: 'click', arguments: args});
    assert.notEqual(result.isError, true);
    assert.match(result.content[0].text, /accessible control/);
    assert.deepEqual(requests.at(-1), {action: 'click', ...args, button: 'left', count: 1,
      window: 123, processId: 456, rootWindow: 124, rootProcessId: 456,
      fallbackName: 'Submit', fallbackRuntimeId: [42, 9]});
  } finally { await client.close(); control.stop(); }
});

test('ordinary clicks on unsupported elements remain physical', async () => {
  const requests = [];
  const control = await createComputerControl({
    confirm: async () => true,
    automate: async request => {
      requests.push(request);
      if (request.action === 'point_target') return {window: 123, processId: 456, rootWindow: 124, rootProcessId: 456};
      if (request.action === 'point_element_target') return {supported: false};
      return {method: 'mouse'};
    },
    openUrl: async () => {}
  });
  const client = await connect(control);
  try {
    assert.notEqual((await client.callTool({name: 'click', arguments: {x: 10, y: 20}})).isError, true);
    assert.equal(requests.at(-1).fallbackRuntimeId, undefined);
  } finally { await client.close(); control.stop(); }
});

test('right and double clicks remain physical mouse actions', async () => {
  const requests = [];
  const control = await createComputerControl({
    confirm: async () => true,
    automate: async request => {
      requests.push(request);
      if (request.action === 'point_target') return {window: 123, processId: 456, rootWindow: 124, rootProcessId: 456};
      return {};
    },
    openUrl: async () => {}
  });
  const client = await connect(control);
  try {
    for (const args of [{x: 10, y: 20, button: 'right', count: 1}, {x: 10, y: 20, button: 'left', count: 2}]) {
      assert.notEqual((await client.callTool({name: 'click', arguments: args})).isError, true);
    }
    assert.deepEqual(requests.map(request => request.action), ['point_target', 'click', 'point_target', 'click']);
  } finally { await client.close(); control.stop(); }
});

test('control levels apply immediately and only bypass their intended approvals', async () => {
  let confirms = 0;
  const actions = [];
  const control = await createComputerControl({
    confirm: async () => { confirms++; return false; },
    automate: async request => {
      actions.push(request.action);
      if (['foreground', 'point_target', 'window_target'].includes(request.action)) return {window: 123, processId: 456, title: 'Target'};
      if (request.action === 'capture') return {x: 0, y: 0, width: 10, height: 10, image: 'cG5n'};
      return {};
    },
    openUrl: async () => {}
  });
  const client = await connect(control);
  try {
    control.setMode('observe');
    assert.notEqual((await client.callTool({name: 'screen', arguments: {}})).isError, true);
    assert.notEqual((await client.callTool({name: 'inspect_window', arguments: {}})).isError, true);
    assert.notEqual((await client.callTool({name: 'list_windows', arguments: {}})).isError, true);
    assert.equal(confirms, 0);
    assert.equal((await client.callTool({name: 'focus_window', arguments: {window: 123, processId: 456}})).isError, true);
    assert.equal(confirms, 1);
    assert.equal((await client.callTool({name: 'click', arguments: {x: 1, y: 1}})).isError, true);
    assert.equal(confirms, 2);
    control.setMode('auto');
    assert.notEqual((await client.callTool({name: 'click', arguments: {x: 1, y: 1}})).isError, true);
    assert.equal(confirms, 2);
    control.setMode('ask');
    assert.equal((await client.callTool({name: 'screen', arguments: {}})).isError, true);
    assert.equal(confirms, 3);
    assert.equal(actions.filter(action => action === 'click').length, 1);
    assert.throws(() => control.setMode('invalid'), /Invalid/);
  } finally { await client.close(); control.stop(); }
});

test('key names are restricted to supported keys', () => {
  assert.equal(keyCode('A'), 65);
  assert.equal(keyCode('F12'), 0x7b);
  assert.throws(() => keyCode('F13'), /Unsupported/);
  assert.throws(() => keyCode('__proto__'), /Unsupported/);
});

test('bundled OpenCode discovers the computer MCP server', {skip: process.platform !== 'win32', timeout: 120000}, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'orbit-computer-test-'));
  const control = await createComputerControl({
    confirm: async () => false,
    automate: async () => ({}),
    openUrl: async () => {}
  });

  try {
    const configDirectory = path.join(root, 'config', 'opencode');
    await mkdir(configDirectory, {recursive: true});
    await updateComputerMcp(path.join(configDirectory, 'opencode.json'), true);
    const executable = getOpenCodeBinary({isPackaged: false, appPath: path.resolve(__dirname, '..')});
    const env = getOpenCodeEnvironment(root, 'synthetic-password', process.env, {ORBIT_COMPUTER_MCP_URL: control.url});
    const result = await promisify(execFile)(executable, ['mcp', 'list'], {
      cwd: root, env, timeout: 90000, maxBuffer: 1024 * 1024
    });

    assert.match(result.stdout, /orbit-computer/i);
    assert.match(result.stdout, /connected/i);
  } finally { control.stop(); await rm(root, {recursive: true, force: true}); }
});
