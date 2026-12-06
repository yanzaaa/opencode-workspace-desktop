const {app, BrowserWindow, screen} = require('electron');

const pointTest = process.argv.includes('--point-test');
app.commandLine.appendSwitch('force-renderer-accessibility');
if (pointTest) app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.whenReady().then(async () => {
  const window = new BrowserWindow({width: 500, height: 300, title: 'Orbit accessibility test', alwaysOnTop: pointTest});
  await window.loadURL('data:text/html,' + encodeURIComponent(`
    <button onclick="this.textContent='Orbit invoked'">Orbit visible target</button>
    <input aria-label="Orbit editable target">
    <input aria-label="Orbit readonly target" readonly>
    <input aria-label="Orbit password target" type="password">
    <div style="width: 200px; height: 40px; overflow: auto">
      <div style="height: 300px"></div>
      <input aria-label="Orbit clipped target">
    </div>
    <div style="width: 400px; line-height: 2px">
      ${Array.from({length: 320}, (_, index) =>
        `<button aria-label="${index === 319 ? 'Orbit late target' : `Orbit item ${index}`}" style="width: 2px; height: 2px; padding: 0; border: 0"></button>`).join('')}
    </div>
  `));
  const handle = window.getNativeWindowHandle();
  console.log(JSON.stringify({window: Number(handle.readBigUInt64LE()), processId: process.pid}));
  let cover;
  if (pointTest) process.on('message', async message => {
    if (message.action === 'uncover') {
      if (cover) cover.close();
      cover = null;
      process.send({event: 'uncovered'});
      return;
    }
    if (message.action === 'rename') {
      await window.webContents.executeJavaScript(`document.querySelector('button').textContent = ${JSON.stringify(message.name)}`);
      process.send({event: 'renamed'});
      return;
    }
    if (message.action !== 'cover') return;
    const point = screen.screenToDipPoint({x: message.x, y: message.y});
    cover = new BrowserWindow({x: point.x - 50, y: point.y - 50, width: 100, height: 100,
      alwaysOnTop: true, frame: false, show: false, title: 'Orbit approval test'});
    await cover.loadURL('data:text/html,<title>Orbit approval test</title>Approval');
    cover.show();
    process.send({event: 'covered', window: Number(cover.getNativeWindowHandle().readBigUInt64LE())});
  });
});
