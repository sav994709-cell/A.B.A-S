import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { initDatabase } from './server/db.ts';
import { attachAuth } from './server/auth.ts';
import { apiRouter } from './server/routes.ts';
import { attachDuelWebSocketServer } from './server/duels.ts';
import { attachVirtualRoomWebSocketServer } from './server/virtualRooms.ts';
import { recordErrorReport } from './server/errorReports.ts';
import { extractClientIp } from './server/loginGuard.ts';
import type { AuthedRequest } from './server/auth.ts';

async function startServer() {
  initDatabase();

  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: '1mb' }));
  app.use(attachAuth);

  app.use('/api', apiRouter);

  // Manejo de rutas API inexistentes (404)
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Ruta de API no encontrada (404).' });
  });

  // Captura global de excepciones no controladas en backend
  app.use(
    (
      err: unknown,
      req: AuthedRequest,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      const msg = err instanceof Error ? err.message : 'Excepción interna del servidor';
      try {
        recordErrorReport({
          origen: 'sistema',
          tipoError: 'backend_exception',
          gravedad: 'critica',
          titulo: `Excepción en ${req.method} ${req.path}`,
          mensajeError: msg,
          pantalla: `API ${req.path}`,
          accionEnCurso: `${req.method} ${req.path}`,
          contextoTecnico: {
            endpoint: req.path,
            method: req.method,
            status_code: 500,
          },
          user: req.user ?? null,
          clientIp: extractClientIp(req),
        });
      } catch {
        // Evitar fallos secundarios al responder
      }
      if (!res.headersSent) {
        res.status(500).json({ error: 'Ocurrió un error interno en el servidor.' });
      }
    }
  );

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const httpServer = http.createServer(app);
  attachDuelWebSocketServer(httpServer);
  attachVirtualRoomWebSocketServer(httpServer);

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`A.B.A. Plataforma Educativa corriendo en http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Error iniciando el servidor A.B.A.:', err);
  process.exit(1);
});
