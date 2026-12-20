import path from 'node:path';

// Runs before the shared proxy core is imported so both use one store folder.
if (!process.env.OPENCODE_INFINITE_STORE_DIR) {
  process.env.OPENCODE_INFINITE_STORE_DIR = process.env.SNAPYSHOCK_SERVICE_DATA_DIR
    || path.join(process.env.APPDATA || process.env.TEMP || '.', 'opencode', 'opencode-infinite');
}
