// Disable Ink devtools in compiled binaries to avoid optional dependencies.
process.env.DEV = 'false';

// Bun warns when inherited FORCE_COLOR and NO_COLOR disagree. Normalize before
// loading the CLI so plugin commands do not emit a misleading stderr warning.
const { normalizeColorEnvironment } = await import('./agent/terminalColorEnv');
normalizeColorEnvironment();

await import('./index');

export {};
