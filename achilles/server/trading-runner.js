// runner.js — starts the ACHILLES trading server detached
const { SharedBrain } = require('./trading/shared-brain.cjs');
const { start } = require('./trading-server.cjs');
const brain = new SharedBrain({});
const srv = start(brain);
// Keep alive
setInterval(() => {}, 1 << 30);
// Handle graceful shutdown
process.on('SIGINT', () => { try { srv.close(); } catch(_) {} process.exit(0); });
process.on('SIGTERM', () => { try { srv.close(); } catch(_) {} process.exit(0); });
