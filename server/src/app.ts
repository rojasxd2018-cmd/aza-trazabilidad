import fs from 'node:fs';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { asyncRouter, envolver } from './asyncRouter.js';
import { registrarInspeccion } from './captura.js';
import type { Config } from './config.js';
import type { Db } from './db.js';
import { adminRouter } from './routes/admin.js';
import { authRouter } from './routes/auth.js';
import { dashboardRouter } from './routes/dashboard.js';
import { flujoRouter } from './routes/flujo.js';
import { informesRouter } from './routes/informes.js';
import { inspeccionesRouter } from './routes/inspecciones.js';
import { maestrosRouter } from './routes/maestros.js';
import { operacionesRouter } from './routes/operaciones.js';
import { authApiKey, authenticate } from './security.js';

export function buildApp(db: Db, cfg: Config) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', cfg.trustProxy); // detras de Nginx en el despliegue (seccion 5 del informe)
  app.use(
    helmet({
      // El front carga IBM Plex desde Google Fonts.
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com'],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          // Si se sirve por HTTP (demo sin dominio/TLS) el navegador no debe forzar HTTPS en los recursos.
          ...(cfg.cookieSecure ? {} : { upgradeInsecureRequests: null }),
        },
      },
    }),
  );
  app.use(express.json({ limit: '20kb' }));
  app.use(cookieParser());

  app.get('/health', (_req, res) => res.json({ status: 'ok' }));

  // Autenticacion de personas (unica ruta abierta: /auth/login).
  app.use('/auth', authRouter(db, cfg));

  // Sistema de captura: clave de API propia, solo puede hacer POST de inspecciones (H-U 07, CU-09).
  const cargaLimiter = rateLimit({ windowMs: 60_000, limit: 600, standardHeaders: true, legacyHeaders: false });
  app.post('/api/v1/inspecciones', cargaLimiter, authApiKey(db), envolver(async (req, res) => {
    const out = await registrarInspeccion(db, req.fuente!, req.body);
    res.status(out.status).json(out.body);
  }));

  // Toda la demas API exige token valido (401) y cada ruta declara sus roles (403).
  const api = asyncRouter();
  api.use(authenticate(db, cfg));
  api.use(inspeccionesRouter(db, cfg));
  api.use(dashboardRouter(db, cfg));
  api.use(maestrosRouter(db, cfg));
  api.use(operacionesRouter(db, cfg));
  api.use(flujoRouter(db, cfg));
  api.use(informesRouter(db, cfg));
  api.use(adminRouter(db, cfg));
  app.use('/api', api);
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Ruta no encontrada' }));

  // Frontend compilado (produccion): SPA servida por la misma API.
  if (fs.existsSync(path.join(cfg.webDist, 'index.html'))) {
    app.use(express.static(cfg.webDist));
    app.get('*', (_req, res) => res.sendFile(path.join(cfg.webDist, 'index.html')));
  }

  // JSON mal formado, errores inesperados: sin detalles internos al cliente.
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON mal formado' });
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'Cuerpo demasiado grande' });
    console.error(err);
    res.status(500).json({ error: 'Error interno' });
  });

  return app;
}
