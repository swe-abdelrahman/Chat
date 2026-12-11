import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { createDatabase } from './server/db.js';
import { createServerApp } from './server/app.js';

async function startServer() {
  const port = Number(process.env.PORT || 3000);
  const isProd = process.env.NODE_ENV === 'production';

  const dbPath = path.resolve(process.cwd(), '.data', 'inbox.db');
  const mediaDir = path.resolve(process.cwd(), '.data', 'media');
  const db = createDatabase(dbPath);
  const { app, attachWebSockets } = createServerApp(db, mediaDir);

  if (!isProd) {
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
  attachWebSockets(httpServer);

  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`INBOX server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start INBOX server:', err);
  process.exit(1);
});
