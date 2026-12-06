const {app, nativeImage} = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-icon-')));
app.whenReady().then(() => {
  const source = nativeImage.createFromPath(path.join(__dirname, 'orbit-source.png'));
  if (source.isEmpty()) throw new Error('Orbit logo source could not be loaded.');
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const images = sizes.map(size => source.resize({width: size, height: size, quality: 'best'}).toPNG());
  fs.writeFileSync(path.join(__dirname, 'app-icon.png'), images[images.length - 1]);
  const header = Buffer.alloc(6 + sizes.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  for (let i = 0; i < sizes.length; i++) {
    const entry = 6 + i * 16;
    header[entry] = sizes[i] === 256 ? 0 : sizes[i];
    header[entry + 1] = header[entry];
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(images[i].length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += images[i].length;
  }
  fs.writeFileSync(path.join(__dirname, 'app.ico'), Buffer.concat([header, ...images]));
  app.quit();
}).catch(error => {
  console.error(error);
  app.exit(1);
});
