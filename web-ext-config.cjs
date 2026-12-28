// Shared web-ext configuration, picked up by every `web-ext` command (lint, build, sign, run).
// Keeps the packaged add-on to its runtime files and writes artifacts to web-ext-artifacts/.
module.exports = {
  sourceDir: '.',
  artifactsDir: 'web-ext-artifacts',
  // Only LICENSE, manifest.json, icons/ and src/ are part of the add-on. Whatever else lies around stays out.
  ignoreFiles: ['**/*', '!LICENSE', '!manifest.json', '!icons', '!icons/**', '!src', '!src/**', 'src/types.d.ts'],
  build: { overwriteDest: true },
};
