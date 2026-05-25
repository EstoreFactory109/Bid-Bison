import 'dotenv/config';
import app from './app/app.js';
import { logger } from './utils/logger.js';
import { schedulerService } from './services/scheduler.service.js';
import './workers/user-db-migration.worker.js';
import './workers/token-refresh.worker.js';
import './workers/recommendation.worker.js';
import './workers/rule-evaluation.worker.js';
import './workers/report-sync.worker.js';
import './workers/campaign-sync.worker.js';
import './workers/campaign-execution.worker.js';
import './workers/event-seeder.worker.js';     // seeds system_event_processes from user_data_scheduler
const PORT = Number(process.env['PORT'] ?? '3000');

const server = app.listen(PORT, () => {
  logger.info(`Server running on http://localhost:${PORT}`);
  // Start scheduler after server is listening so DB is ready
  schedulerService.start().catch((err: Error) => {
    logger.error(`Scheduler failed to start: ${err.message}`);
  });
});

server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    logger.error(`Port ${PORT} is already in use. Set a different PORT in .env`);
  } else {
    logger.error(`Server error: ${err.message}`);
  }
  process.exit(1);
});
