import './network-guard.cjs';
// Keep argv[1] different from the bundled library URL: neither imported CLI is an entrypoint.
console.log('platform-runtime ' + JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch }));
await import('./suite-library.mjs');
