// Shared web-ext configuration, picked up by every `web-ext` command (lint, build, sign, run).
// Keeps the packaged add-on to its runtime files and writes artifacts to web-ext-artifacts/.
module.exports = {
  sourceDir: '.',
  artifactsDir: 'web-ext-artifacts',
  // Everything that is not part of the add-on. web-ext already ignores dotfiles and node_modules.
  ignoreFiles: [
    'scripts',
    'test',
    'docs',
    'media-sources',
    'src/types.d.ts',
    'package.json',
    'package-lock.json',
    'tsconfig.json',
    'web-ext-config.cjs',
    'web-ext-artifacts',
    'AGENTS.md',
    'CHANGELOG.md',
    'CLAUDE.md',
    'README.md',
  ],
  build: { overwriteDest: true },
};
