import express from 'express';
import cors from 'cors';
import authRoutes from '../routes/auth.routes.js';

const app = express();

app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Mount auth routes — mirrors PHP api/v1/* pattern
app.use('/api/v1', authRoutes);

app.get('/health', (_req, res) => {
  res.json({ status: 'ok' });
});

export default app;
