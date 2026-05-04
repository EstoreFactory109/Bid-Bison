import 'dotenv/config';
import app from './src/app/app.js';

const PORT = Number(process.env['PORT'] ?? '3000');

const server = app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});

server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Set a different PORT in .env`);
  } else {
    console.error('Server error:', err.message);
  }
  process.exit(1);
});
