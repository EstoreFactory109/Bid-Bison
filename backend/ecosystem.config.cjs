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

      // Log files — rotated daily by pm2-logrotate (install once: pm2 install pm2-logrotate)
      // pm2-logrotate defaults: rotate at 10MB, keep 30 files, rotate daily at midnight
      error_file:  'logs/pm2-err.log',
      out_file:    'logs/pm2-out.log',
      merge_logs:  true,
      time:        true,           // prefix log lines with timestamp

      // Graceful restart on uncaught exceptions
      max_restarts:    10,
      min_uptime:     '10s',
      restart_delay:  3000,

      // env is the DEFAULT environment — production so `pm2 start` works without --env flag.
      // Use `pm2 start ecosystem.config.cjs --env development` for local development.
      env: {
        NODE_ENV: 'production',
        PORT:     '3000',
      },
      env_development: {
        NODE_ENV: 'development',
        PORT:     '3000',
      },
    },
  ],
};
