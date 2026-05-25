/**
 * PM2 ecosystem config — used for bare-metal / non-Docker deployments.
 *
 * IMPORTANT: Do NOT use cluster mode.
 * BullMQ workers register themselves per-process. Cluster mode would spawn N
 * processes each owning separate worker instances, causing duplicate job
 * processing and race conditions. Use fork mode (single Node process) and let
 * BullMQ handle internal concurrency.
 *
 * Usage:
 *   pnpm build
 *   pm2 start ecosystem.config.cjs --env production
 *   pm2 save && pm2 startup
 */
module.exports = {
  apps: [
    {
      name:             'bidbison-api',
      script:           'dist/server.js',
      instances:        1,
      exec_mode:        'fork',    // never cluster — see note above
      watch:            false,
      max_memory_restart: '768M',

      // Log files — rotate via pm2-logrotate if needed
      error_file:  'logs/pm2-err.log',
      out_file:    'logs/pm2-out.log',
      merge_logs:  true,
      time:        true,           // prefix log lines with timestamp

      // Graceful restart on uncaught exceptions
      max_restarts:    10,
      min_uptime:     '10s',
      restart_delay:  3000,

      env: {
        NODE_ENV: 'development',
        PORT:     '3000',
      },
      env_production: {
        NODE_ENV: 'production',
        PORT:     '3000',
      },
    },
  ],
};
