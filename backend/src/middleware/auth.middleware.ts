import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { jwtConfig } from '../config/jwt.config.js';

declare global {
  namespace Express {
    interface Request {
      user?: { id: string; email: string };
    }
  }
}

export function authMiddleware(req: Request, res: Response, next: NextFunction): void {
  const header = req.headers['authorization'];

  if (!header?.startsWith('Bearer ')) {
    res.status(401).json({ message: 'Missing or invalid authorization header' });
    return;
  }

  const token = header.slice(7);

  try {
    const decoded = jwt.verify(token, jwtConfig.secret, {
      issuer:   jwtConfig.issuer,
      audience: jwtConfig.audience,
    }) as { id: unknown; email: string };

    const idRaw = decoded.id;
    req.user = {
      id:   idRaw === undefined || idRaw === null ? '' : String(idRaw),
      email: decoded.email,
    };
    next();
  } catch {
    res.status(401).json({ message: 'Invalid or expired token' });
  }
}
