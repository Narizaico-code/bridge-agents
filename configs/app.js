'use strict';

import express from 'express';
import path from 'node:path';
import { loadModels } from './models.js';
import { accessAuth } from '../middlewares/access-auth.js';
import { errorHandler, notFound } from '../middlewares/error-handler.js';
import { batchRoutes } from '../src/batches.routes.js';
import { messageRoutes } from '../src/messages/message.routes.js';
import { sessionRoutes } from '../src/sessions/session.routes.js';
import { getNgrokUrl } from '../src/cli/ngrok.js';

export function createApp(deps) {
  const app = express();
  const models = loadModels();
  if (!deps.trigger) deps.trigger = { active: true };
  if (!deps.autoMode) deps.autoMode = { active: deps.config?.bridge?.autoMode === true };
  app.disable('x-powered-by');
  app.use(express.json({ limit: '12mb' }));
  app.use(express.urlencoded({ extended: false, limit: '64kb' }));
  app.use(accessAuth({ token: deps.config?.bridge?.accessToken || '' }));

  app.get('/health', (_req, res) => {
    res.json({ success: true, message: 'Aduana en línea', data: { ok: true } });
  });

  app.get('/api/config', async (_req, res, next) => {
    try {
      const { driveDir, dataDir, dryRun } = deps.config.bridge;
      let ngrokUrl = null;
      try {
        if (typeof deps.resolveNgrokUrl === 'function') {
          ngrokUrl = await deps.resolveNgrokUrl();
        } else if (deps.ngrok && typeof deps.ngrok.getUrl === 'function') {
          ngrokUrl = await deps.ngrok.getUrl();
        } else if (deps.config.port) {
          ngrokUrl = await getNgrokUrl({ port: deps.config.port });
        }
      } catch {
        ngrokUrl = null;
      }
      res.json({
        success: true,
        message: 'Configuración',
        data: {
          host: deps.config.host,
          port: deps.config.port,
          driveDir,
          dataDir,
          outbox: path.join(driveDir, 'outbox'),
          inbox: path.join(driveDir, 'inbox'),
          dryRun: dryRun !== false,
          triggerActive: deps.trigger.active !== false,
          autoMode: deps.autoMode.active === true,
          projectsRoot: deps.config.bridge.projectsRoot || '',
          triggerTag: deps.config.smtp?.tag || process.env.BRIDGE_TRIGGER_TAG || 'BRIDGE',
          ngrokUrl: ngrokUrl || null,
          models,
          tools: Object.keys(models),
        },
      });
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/telemetry', (_req, res, next) => {
    const telemetry = deps.telemetry;
    if (!telemetry?.refresh) {
      res.json({ success: true, message: 'Telemetría', data: { sessions: [] } });
      return;
    }
    telemetry.refresh()
      .then((sessions) => {
        res.json({ success: true, message: 'Telemetría', data: { sessions } });
      })
      .catch(next);
  });

  app.post('/api/trigger/toggle', (_req, res) => {
    deps.trigger.active = deps.trigger.active === false;
    deps.hub.publish({ type: 'trigger.updated', data: { active: deps.trigger.active } });
    res.json({
      success: true,
      message: deps.trigger.active ? 'Trigger Gmail activado' : 'Trigger Gmail pausado',
      data: { active: deps.trigger.active },
    });
  });

  app.post('/api/auto-mode/toggle', (_req, res) => {
    deps.autoMode.active = deps.autoMode.active !== true;
    deps.hub.publish({ type: 'automode.updated', data: { active: deps.autoMode.active } });
    res.json({
      success: true,
      message: deps.autoMode.active ? 'Modo AUTO activado' : 'Modo MANUAL activado',
      data: { active: deps.autoMode.active },
    });
  });

  app.use('/api/sessions', sessionRoutes(deps));
  app.use('/api/messages', messageRoutes(deps));
  app.use('/api/batches', batchRoutes(deps));
  app.use(express.static(deps.config.bridge.publicDir));
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
