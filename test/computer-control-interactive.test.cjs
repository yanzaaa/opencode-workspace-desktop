const test = require('node:test');
const assert = require('node:assert/strict');
const {spawn, execFileSync} = require('node:child_process');
const path = require('node:path');
const {Client} = require('@modelcontextprotocol/sdk/client/index.js');
const {StreamableHTTPClientTransport} = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const {createComputerControl, createWindowsAutomation} = require('../computer-control.cjs');

test('Windows point activation retains its target after an approval cover appears', {
  skip: process.platform !== 'win32' || process.env.ORBIT_DESKTOP_INTERACTIVE_TEST !== '1', timeout: 90000
}, async () => {
  const executable = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const target = spawn(require('electron'), [path.join(__dirname, 'fixtures', 'computer-control-clipping.cjs'), '--point-test'],
    {stdio: ['ignore', 'pipe', 'pipe', 'ipc']});
  let control, client;
  try {
    const window = await new Promise((resolve, reject) => {
      let buffer = '';
      target.stdout.on('data', chunk => {
        buffer += chunk.toString('utf8');
        const line = buffer.split('\n').find(value => value.trim().startsWith('{'));
        if (line) { try { resolve(JSON.parse(line)); } catch (error) { reject(error); } }
      });
      target.once('error', reject);
      target.once('exit', () => reject(new Error('The target fixture exited before becoming ready.')));
    });
    const automate = createWindowsAutomation(path.resolve(__dirname, '..', 'desktop-automation.ps1'), executable);
    let inspected;
    const deadline = Date.now() + 15000;
    do {
      inspected = await automate({action: 'inspect', window: window.window, processId: window.processId});
      if (inspected.elements.some(item => item.name === 'Orbit visible target')) break;
      await new Promise(resolve => setTimeout(resolve, 500));
    } while (Date.now() < deadline);
    const button = inspected.elements.find(item => item.name === 'Orbit visible target');
    const field = inspected.elements.find(item => item.name === 'Orbit editable target');
    assert.ok(button && field, 'The fixture accessibility tree did not become ready.');
    const center = item => ({x: Math.floor(item.x + item.width / 2), y: Math.floor(item.y + item.height / 2)});
    const point = center(button);
    const snapshot = await automate({action: 'point_target', ...point});
    assert.equal(snapshot.rootWindow, window.window, 'The disposable target must be visible at the test point.');
    assert.equal(snapshot.rootProcessId, window.processId);
    const request = {action: 'point_element_target', ...point, window: snapshot.window,
      processId: snapshot.processId, rootWindow: window.window, rootProcessId: window.processId};
    const element = await automate(request);
    assert.equal(element.name, 'Orbit visible target');
    assert.deepEqual(element.runtimeId, button.runtimeId);
    await assert.rejects(automate({...request, window: 0}), /target.*changed/i);
    const fieldPoint = center(field);
    const fieldWindow = await automate({action: 'point_target', ...fieldPoint});
    assert.equal(fieldWindow.rootWindow, window.window);
    await assert.rejects(automate({action: 'point_element_target', ...fieldPoint, window: fieldWindow.window,
      processId: fieldWindow.processId, rootWindow: window.window, rootProcessId: window.processId}), /no supported accessible/i);
    await assert.rejects(automate({action: 'invoke', window: window.window, processId: window.processId,
      runtimeId: element.runtimeId, elementName: 'Changed name'}), /element changed/i);
    let changeTarget = true;
    control = await createComputerControl({
      confirm: async (action, args, title) => {
        assert.ok(['activate', 'click'].includes(action));
        if (action === 'activate') assert.match(title, /Element: Orbit visible target/);
        else assert.match(title, /If covered, activate accessible element: Orbit visible target/);
        if (changeTarget) {
          const renamed = new Promise(resolve => target.once('message', resolve));
          target.send({action: 'rename', name: 'Orbit changed target'});
          await renamed;
          if (action === 'activate') return true;
        }
        const covered = new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('The test cover did not appear.')), 10000);
          target.once('message', message => { clearTimeout(timer); resolve(message); });
        });
        target.send({action: 'cover', ...point});
        const cover = await covered;
        const current = await automate({action: 'point_target', ...point});
        assert.equal(current.rootWindow, cover.window, 'The disposable cover must obscure the target point.');
        return true;
      },
      automate: (input, signal) => {
        if (input.action === 'invoke' && (input.window !== window.window || input.processId !== window.processId)) {
          throw new Error('Refusing to invoke outside the disposable test window.');
        }
        if (input.action === 'click' &&
            (input.rootWindow !== window.window || input.rootProcessId !== window.processId || input.processId !== window.processId)) {
          throw new Error('Refusing to click outside the disposable test window.');
        }
        return automate(input, signal);
      },
      openUrl: async () => {}
    });
    client = new Client({name: 'point-test', version: '1.0'});
    await client.connect(new StreamableHTTPClientTransport(new URL(control.url)));
    const changed = await client.callTool({name: 'activate_at', arguments: point});
    assert.equal(changed.isError, true);
    assert.match(changed.content[0].text, /element changed/i);
    const renamed = new Promise(resolve => target.once('message', resolve));
    target.send({action: 'rename', name: 'Orbit visible target'});
    await renamed;
    changeTarget = false;
    const activated = await client.callTool({name: 'activate_at', arguments: point});
    assert.notEqual(activated.isError, true, JSON.stringify(activated));
    const after = await automate({action: 'inspect', window: window.window, processId: window.processId});
    assert.ok(after.elements.some(item => item.name === 'Orbit invoked'));
    const uncovered = new Promise(resolve => target.once('message', resolve));
    target.send({action: 'uncover'});
    await uncovered;
    const reset = new Promise(resolve => target.once('message', resolve));
    target.send({action: 'rename', name: 'Orbit visible target'});
    await reset;
    changeTarget = true;
    const staleClick = await client.callTool({name: 'click', arguments: point});
    assert.equal(staleClick.isError, true);
    assert.match(staleClick.content[0].text, /element changed/i);
    const staleUncovered = new Promise(resolve => target.once('message', resolve));
    target.send({action: 'uncover'});
    await staleUncovered;
    const staleReset = new Promise(resolve => target.once('message', resolve));
    target.send({action: 'rename', name: 'Orbit visible target'});
    await staleReset;
    changeTarget = false;
    const clicked = await client.callTool({name: 'click', arguments: point});
    assert.notEqual(clicked.isError, true, JSON.stringify(clicked));
    assert.match(clicked.content[0].text, /accessible control/);
    const afterClick = await automate({action: 'inspect', window: window.window, processId: window.processId});
    assert.ok(afterClick.elements.some(item => item.name === 'Orbit invoked'));
  } finally { await client?.close(); control?.stop(); target.kill(); }
});

test('Windows inspection and text-field targeting use visible accessibility elements', {
  skip: process.platform !== 'win32' || process.env.ORBIT_DESKTOP_INTERACTIVE_TEST !== '1', timeout: 90000
}, async () => {
  const executable = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const target = spawn(require('electron'), [path.join(__dirname, 'fixtures', 'computer-control-clipping.cjs')],
    {stdio: ['ignore', 'pipe', 'pipe']});
  try {
    const window = await new Promise((resolve, reject) => {
      let buffer = '';
      target.stdout.on('data', chunk => {
        buffer += chunk.toString('utf8');
        let index;
        while ((index = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, index).trim();
          buffer = buffer.slice(index + 1);
          if (!line.startsWith('{')) continue;
          try { resolve(JSON.parse(line)); }
          catch (error) { reject(error); }
        }
      });
      target.once('error', reject);
      target.once('exit', () => reject(new Error('The target fixture exited before becoming ready.')));
    });
    const automate = createWindowsAutomation(path.resolve(__dirname, '..', 'desktop-automation.ps1'), executable);
    const result = await automate({action: 'inspect', window: window.window, processId: window.processId});
    const button = result.elements.find(item => item.name === 'Orbit visible target');
    assert.ok(button?.runtimeId?.length);
    assert.equal(result.truncated, true);
    assert.ok(!result.elements.some(item => item.name === 'Orbit late target'));
    const filtered = await automate({action: 'inspect', window: window.window, processId: window.processId,
      nameContains: 'LATE TARGET'});
    assert.equal(filtered.truncated, false);
    assert.deepEqual(filtered.elements.map(item => item.name), ['Orbit late target']);
    assert.ok(filtered.elements[0].runtimeId?.length);
    assert.ok(!result.elements.some(item => item.name === 'Orbit clipped target'));
    assert.ok(!result.elements.some(item => item.name === 'Orbit password target'));
    const editable = result.elements.find(item => item.name === 'Orbit editable target');
    const readonly = result.elements.find(item => item.name === 'Orbit readonly target');
    assert.ok(editable?.runtimeId?.length);
    assert.ok(readonly?.runtimeId?.length);
    const field = await automate({action: 'field_target', window: window.window, processId: window.processId,
      runtimeId: editable.runtimeId});
    assert.equal(field.name, 'Orbit editable target');
    await automate({action: 'set_value', window: window.window, processId: window.processId,
      runtimeId: editable.runtimeId, elementName: field.name, valueHash: field.valueHash, text: 'Orbit test'});
    await assert.rejects(automate({action: 'set_value', window: window.window, processId: window.processId,
      runtimeId: editable.runtimeId, elementName: field.name, valueHash: field.valueHash, text: 'Overwrite'}), /field changed/i);
    await assert.rejects(automate({action: 'set_value', window: window.window, processId: window.processId,
      runtimeId: readonly.runtimeId, elementName: 'Orbit readonly target', text: 'Orbit test'}), /read-only/i);
    await assert.rejects(automate({action: 'set_value', window: window.window, processId: window.processId,
      runtimeId: editable.runtimeId, elementName: 'Changed name', text: 'Orbit test'}), /field changed/i);
    await assert.rejects(automate({action: 'set_value', window: window.window, processId: window.processId,
      runtimeId: [42, 42, 42], text: 'Orbit test'}), /no longer available/i);
    const identityScript = `Add-Type -AssemblyName UIAutomationClient; Add-Type -AssemblyName UIAutomationTypes; ` +
      `$root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]${window.window}); ` +
      `$items = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition); ` +
      `$ids = @{}; foreach ($item in $items) { ` +
      `if ($item.Current.Name -eq 'Orbit password target') { $ids.password = @($item.GetRuntimeId()) }; ` +
      `if ($item.Current.Name -eq 'Orbit clipped target') { $ids.clipped = @($item.GetRuntimeId()) } }; ` +
      `$ids | ConvertTo-Json -Compress`;
    const identities = JSON.parse(execFileSync(executable, ['-NoProfile', '-NonInteractive', '-Command', identityScript], {encoding: 'utf8'}));
    for (const id of [identities.password, identities.clipped]) {
      assert.ok(id?.length);
      await assert.rejects(automate({action: 'set_value', window: window.window, processId: window.processId,
        runtimeId: id, elementName: 'Ignored', text: 'Orbit test'}), /not a visible, enabled, named, non-password element/i);
    }
    const script = `Add-Type -AssemblyName UIAutomationClient; Add-Type -AssemblyName UIAutomationTypes; ` +
      `$root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]${window.window}); ` +
      `$items = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition); ` +
      `$field = $items | Where-Object { $_.Current.Name -eq 'Orbit editable target' } | Select-Object -First 1; ` +
      `if (-not $field) { exit 1 }; $pattern = $field.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern); ` +
      `if ($pattern.Current.Value -ne 'Orbit test') { exit 1 }`;
    execFileSync(executable, ['-NoProfile', '-NonInteractive', '-Command', script], {stdio: 'pipe'});
    const buttonTarget = await automate({action: 'element_target', window: window.window, processId: window.processId,
      runtimeId: button.runtimeId});
    assert.equal(buttonTarget.name, 'Orbit visible target');
    await assert.rejects(automate({action: 'invoke', window: window.window, processId: window.processId,
      runtimeId: button.runtimeId, elementName: 'Changed name'}), /element changed/i);
    await automate({action: 'invoke', window: window.window, processId: window.processId,
      runtimeId: button.runtimeId, elementName: buttonTarget.name});
    const after = await automate({action: 'inspect', window: window.window, processId: window.processId});
    assert.ok(after.elements.some(item => item.name === 'Orbit invoked'));
  } finally { target.kill(); }
});

test('Windows tools interact with a disposable test window', {
  skip: process.platform !== 'win32' || process.env.ORBIT_DESKTOP_INTERACTIVE_TEST !== '1', timeout: 120000
}, async () => {
  const executable = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const target = spawn(executable, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', path.join(__dirname, 'fixtures', 'computer-control-target.ps1')], {stdio: ['ignore', 'pipe', 'pipe']});
  let buffer = '';
  let readyResolve, finishedResolve;
  const ready = new Promise(resolve => { readyResolve = resolve; });
  const finished = new Promise(resolve => { finishedResolve = resolve; });
  target.stdout.on('data', chunk => {
    buffer += chunk.toString('utf8');
    let index;
    while ((index = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line.startsWith('{')) continue;
      const data = JSON.parse(line);
      if (data.event === 'ready') readyResolve(data);
      if (data.event === 'completed') finishedResolve(data);
    }
  });
  const automate = createWindowsAutomation(path.resolve(__dirname, '..', 'desktop-automation.ps1'), executable);
  let targetProcessId;
  const safeAutomate = async (request, signal) => {
    if (['click', 'drag', 'scroll', 'type', 'key', 'focus'].includes(request.action) &&
        request.processId !== targetProcessId) {
      throw new Error('Refusing to act outside the disposable test process.');
    }
    if (request.action === 'move' || request.action === 'drag') {
      const x = request.action === 'drag' ? request.endX : request.x;
      const y = request.action === 'drag' ? request.endY : request.y;
      const point = await automate({action: 'point_target', x, y}, signal);
      if (point.processId !== targetProcessId) throw new Error('The disposable test target is obscured.');
    }
    const result = await automate(request, signal);
    if (request.action === 'point_target' && result.processId !== targetProcessId) {
      throw new Error('The disposable test target is obscured.');
    }
    return result;
  };
  const withTimeout = (promise, message) => {
    let timer;
    return Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), 15000); })
    ]).finally(() => clearTimeout(timer));
  };
  let approvalWindow;
  const control = await createComputerControl({
    mode: 'auto',
    animate: process.env.ORBIT_DESKTOP_ANIMATION_TEST === '1',
    confirm: async action => {
      if (['click', 'type'].includes(action)) {
        approvalWindow = spawn(executable, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
          '-File', path.join(__dirname, 'fixtures', 'computer-control-target.ps1')], {stdio: ['ignore', 'pipe', 'pipe']});
        await withTimeout(new Promise(resolve => approvalWindow.stdout.once('data', resolve)),
          'The approval fixture did not become ready.');
        const closed = new Promise(resolve => approvalWindow.once('exit', resolve));
        approvalWindow.kill();
        await withTimeout(closed, 'The approval fixture did not close.');
        approvalWindow = null;
      }
      return true;
    },
    automate: safeAutomate, openUrl: async () => {}
  });
  const client = new Client({name: 'test', version: '1.0'});
  await client.connect(new StreamableHTTPClientTransport(new URL(control.url)));
  try {
    const window = await withTimeout(ready, 'The target fixture did not become ready.');
    targetProcessId = window.processId;
    if (process.env.ORBIT_DESKTOP_MANUAL_FOCUS === '1') {
      console.log('Click the text box in the Orbit isolated control test window to start the test.');
      const deadline = Date.now() + 60000;
      while ((await automate({action: 'foreground'})).processId !== window.processId) {
        if (Date.now() >= deadline) throw new Error('The disposable test window was not focused.');
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    }
    const listed = await client.callTool({name: 'list_windows', arguments: {}});
    assert.notEqual(listed.isError, true, JSON.stringify(listed));
    const windows = JSON.parse(listed.content[0].text).windows;
    assert.ok(windows.some(entry => entry.window === window.window && entry.processId === window.processId));
    const focus = await client.callTool({
      name: 'focus_window', arguments: {window: window.window, processId: window.processId}
    });
    assert.notEqual(focus.isError, true, JSON.stringify(focus));
    const foreground = await automate({action: 'foreground'});
    assert.equal(foreground.processId, window.processId);
    const screen = await client.callTool({name: 'screen', arguments: {}});
    assert.equal(screen.content[1].type, 'image');
    const inspect = await client.callTool({
      name: 'inspect_window', arguments: {window: window.window, processId: window.processId}
    });
    assert.notEqual(inspect.isError, true, JSON.stringify(inspect));
    const pointTarget = await automate({action: 'point_target', x: window.x, y: window.y});
    assert.equal(pointTarget.processId, window.processId,
      `Fixture geometry ${JSON.stringify(window)}; target window ${pointTarget.window}`);
    if (process.env.ORBIT_DESKTOP_MANUAL_FOCUS !== '1') control.setMode('ask');
    const move = await client.callTool({name: 'move', arguments: {x: window.x, y: window.y}});
    assert.notEqual(move.isError, true, JSON.stringify(move));
    const cursorScript = `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; ` +
      `public static class CursorProbe { [StructLayout(LayoutKind.Sequential)] public struct Point { public int x, y; } ` +
      `[DllImport("user32.dll")] public static extern bool GetCursorPos(out Point point); }'; ` +
      `$point = New-Object CursorProbe+Point; [void][CursorProbe]::GetCursorPos([ref]$point); ` +
      `@{x=$point.x;y=$point.y} | ConvertTo-Json -Compress`;
    const cursor = JSON.parse(execFileSync(executable, ['-NoProfile', '-NonInteractive', '-Command', cursorScript], {encoding: 'utf8'}));
    assert.deepEqual(cursor, {x: window.x, y: window.y});
    const drag = await client.callTool({name: 'drag', arguments: {
      x: window.x, y: window.y, endX: window.x + 30, endY: window.y
    }});
    assert.notEqual(drag.isError, true, JSON.stringify(drag));
    const scroll = await client.callTool({name: 'scroll', arguments: {x: window.x, y: window.y, amount: -120}});
    assert.notEqual(scroll.isError, true, JSON.stringify(scroll));
    const click = await client.callTool({name: 'click', arguments: {x: window.x, y: window.y}});
    assert.notEqual(click.isError, true, JSON.stringify(click));
    const text = process.env.ORBIT_DESKTOP_ANIMATION_TEST === '1' ? 'Hello Orbit ✓ 🌍' : 'Hello Orbit ✓';
    const typed = await client.callTool({
      name: 'type_text', arguments: {text, window: window.window, processId: window.processId}
    });
    assert.notEqual(typed.isError, true, JSON.stringify(typed));
    const enter = await client.callTool({
      name: 'press_key', arguments: {key: 'ENTER', window: window.window, processId: window.processId}
    });
    assert.notEqual(enter.isError, true, JSON.stringify(enter));
    assert.equal((await withTimeout(finished, 'The target fixture did not receive the input.')).text, text);
  } finally { await client.close(); control.stop(); target.kill(); approvalWindow?.kill(); }
});
