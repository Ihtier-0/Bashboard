const base = require('../package.json').build;
module.exports = {
  ...base,
  appId: 'io.bashboard.test',
  productName: 'Bashboard Test',
  directories: { output: 'release/test' },
  files: [
    'dist/test/desktop/**/*',
    'package.json',
    '!dist/test/desktop/agent.cjs',
    '!dist/test/desktop/bashboard.cjs',
    '!dist/test/desktop/pty/**',
    '!dist/test/desktop/keyring/**',
  ],
  extraResources: [
    { from: 'dist/test/desktop/pty', to: 'pty' },
    { from: 'dist/test/desktop/keyring', to: 'keyring' },
    { from: 'dist/test/desktop/bashboard.cjs', to: 'bashboard.cjs' },
    { from: 'dist/test/desktop/agent.cjs', to: 'agent.cjs' },
  ],
  extraMetadata: {
    main: 'dist/test/desktop/main.cjs',
    name: 'bashboard-test',
    desktopName: 'bashboard-test.desktop',
  },
  win: { target: ['portable'] },
  linux: { ...base.linux, target: ['AppImage'], executableName: 'bashboard-test' },
};
