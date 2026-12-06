const test = require('node:test');
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {createServer} = require('node:http');
const {mkdtemp, rm} = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createWindowsAutomation} = require('../computer-control.cjs');

test('Windows accessibility operates a disposable Google Chrome page', {
  skip: process.platform !== 'win32' || process.env.ORBIT_CHROME_INTERACTIVE_TEST !== '1', timeout: 90000
}, async () => {
  const chrome = process.env.ORBIT_CHROME_BINARY || path.join(process.env.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe');
  const executable = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const profile = await mkdtemp(path.join(os.tmpdir(), 'orbit-chrome-test-'));
  const server = createServer((request, response) => {
    response.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
    response.end('<title>Orbit isolated Chrome test</title><input aria-label="Orbit Chrome field">' +
      '<button onclick="this.textContent=\'Orbit Chrome activated\'">Orbit Chrome button</button>' +
      '<button onclick="this.textContent=\'Orbit Chrome value: \'+document.querySelector(\'input\').value">Orbit Chrome verify</button>' +
      '<div role="region" aria-label="Orbit scroll region" tabindex="0" ' +
      'style="height: 100px; width: 240px; overflow-y: scroll">' +
      '<div style="height: 180px"></div><button>Orbit below the fold</button></div>');
  });
  let browser;
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    browser = spawn(chrome, [
      `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
      '--force-renderer-accessibility', `--app=http://127.0.0.1:${server.address().port}/`
    ], {stdio: 'ignore'});
    let launchError;
    browser.once('error', error => { launchError = error; });
    const automate = createWindowsAutomation(path.resolve(__dirname, '..', 'desktop-automation.ps1'), executable);
    const deadline = Date.now() + 30000;
    let target, inspected;
    while (Date.now() < deadline) {
      if (launchError) throw launchError;
      if (browser.exitCode !== null || browser.signalCode !== null) {
        throw new Error('The disposable Chrome process exited before becoming ready.');
      }
      const {windows} = await automate({action: 'windows'});
      target = windows.find(window => window.processId === browser.pid && window.title.includes('Orbit isolated Chrome test'));
      if (target) {
        inspected = await automate({action: 'inspect', window: target.window, processId: browser.pid});
        if (inspected.elements.some(element => element.name === 'Orbit Chrome button')) break;
      }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    const button = inspected?.elements.find(element => element.name === 'Orbit Chrome button');
    const field = inspected?.elements.find(element => element.name === 'Orbit Chrome field');
    assert.ok(button && field, 'The disposable Chrome accessibility tree did not become ready.');
    const base = {window: target.window, processId: browser.pid};
    const fieldTarget = await automate({action: 'field_target', ...base, runtimeId: field.runtimeId});
    await automate({action: 'set_value', ...base, runtimeId: field.runtimeId,
      elementName: fieldTarget.name, valueHash: fieldTarget.valueHash, text: 'Orbit Chrome test'});
    await assert.rejects(automate({action: 'set_value', ...base, runtimeId: field.runtimeId,
      elementName: fieldTarget.name, valueHash: fieldTarget.valueHash, text: 'Changed'}), /field changed/i);
    const buttonTarget = await automate({action: 'element_target', ...base, runtimeId: button.runtimeId});
    await automate({action: 'invoke', ...base, runtimeId: button.runtimeId, elementName: buttonTarget.name});
    const after = await automate({action: 'inspect', ...base, nameContains: 'Orbit Chrome activated'});
    assert.ok(after.elements.some(element => element.name === 'Orbit Chrome activated'));
    const beforeScroll = await automate({action: 'inspect', ...base, nameContains: 'Orbit below the fold'});
    assert.equal(beforeScroll.elements.length, 0);
    const scrolled = await automate({action: 'scroll_window', ...base, amount: -3, nameContains: 'Orbit scroll region'});
    assert.ok(scrolled.percent > 0);
    const afterScroll = await automate({action: 'inspect', ...base, nameContains: 'Orbit below the fold'});
    assert.ok(afterScroll.elements.some(element => element.name === 'Orbit below the fold'));
    if (process.env.ORBIT_CHROME_PHYSICAL_TEST === '1') {
      const currentField = await automate({action: 'field_target', ...base, runtimeId: field.runtimeId});
      await automate({action: 'set_value', ...base, runtimeId: field.runtimeId,
        elementName: currentField.name, valueHash: currentField.valueHash, text: ''});
      await automate({action: 'focus', ...base});
      const point = {x: Math.floor(field.x + field.width / 2), y: Math.floor(field.y + field.height / 2)};
      const snapshot = await automate({action: 'point_target', ...point});
      assert.equal(snapshot.rootWindow, target.window, 'The Chrome test field is obscured.');
      assert.equal(snapshot.rootProcessId, browser.pid);
      await automate({action: 'click', ...point, window: snapshot.window, processId: snapshot.processId,
        rootWindow: target.window, rootProcessId: browser.pid, button: 'left', count: 1, animate: true});
      await automate({action: 'type', ...base, text: 'Hello Chrome ✓ 🌍', animate: true});
      const verify = inspected.elements.find(element => element.name === 'Orbit Chrome verify');
      assert.ok(verify, 'The Chrome verification control is unavailable.');
      const verifyTarget = await automate({action: 'element_target', ...base, runtimeId: verify.runtimeId});
      await automate({action: 'invoke', ...base, runtimeId: verify.runtimeId, elementName: verifyTarget.name});
      const result = await automate({action: 'inspect', ...base, nameContains: 'Orbit Chrome value: Hello Chrome'});
      assert.ok(result.elements.some(element => element.name === 'Orbit Chrome value: Hello Chrome ✓ 🌍'));
    }
  } finally {
    if (browser?.pid && browser.exitCode === null && browser.signalCode === null) {
      const closed = new Promise(resolve => browser.once('exit', resolve));
      browser.kill();
      await closed;
    }
    await new Promise(resolve => server.close(resolve));
    await rm(profile, {recursive: true, force: true, maxRetries: 10, retryDelay: 500});
  }
});
