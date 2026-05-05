import 'dotenv/config';
import app from './app/app.js';
import { logger } from './utils/logger.js';
import './workers/user-db-migration.worker.js';
const PORT = Number(process.env['PORT'] ?? '3000');

const server = app.listen(PORT, () => {
  logger.info(`Server running on http://localhost:${PORT}`);
});

server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    logger.error(`Port ${PORT} is already in use. Set a different PORT in .env`);
  } else {
    logger.error(`Server error: ${err.message}`);
  }
  process.exit(1);
});
