const path = require('node:path');
const {loadManagedService} = require('./orbit-account.cjs');

async function main() {
  const service = await loadManagedService(path.join(__dirname, 'orbit-service.json'));
  if (service) {
    console.log('Managed service settings are valid. Live sign-in and model access have not been tested.');
  } else if (process.argv.includes('--allow-unmanaged')) {
    console.log('No orbit-service.json found; building in unmanaged mode.');
  } else {
    console.error('Copy orbit-service.example.json to orbit-service.json and fill in the three public settings.');
    process.exitCode = 1;
  }
}

main().catch(error => {
  console.error(`Orbit service check failed: ${error.message}`);
  process.exitCode = 1;
});
