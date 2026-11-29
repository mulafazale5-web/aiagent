import 'dotenv/config';
import path from 'path';
import express, { Request, Response } from 'express';
import { createServer as createViteServer } from 'vite';
import { buildNovaSystemInstruction } from './server/novaSystem.ts';
import {
  formatUpstreamError,
  getGeminiClient,
  hasConfiguredGeminiApiKey,
  openChatStreamWithRetry,
  validateAndBuildChatContents,
} from './server/geminiHelpers.ts';

const PORT = 3000;

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      envConfigured: hasConfiguredGeminiApiKey(),
    });
  });

  app.post('/api/chat', async (req: Request, res: Response) => {
    try {
      const { history, focus, scratchpad } = req.body as {
        history?: unknown;
        focus?: unknown;
        scratchpad?: unknown;
      };

      const validated = validateAndBuildChatContents(history);
      if (validated.error || !validated.contents) {
        res
          .status(400)
          .json({ error: validated.error || 'Invalid request payload.' });
        return;
      }

      const ai = getGeminiClient();
      const systemInstruction = buildNovaSystemInstruction({
        focus: typeof focus === 'string' ? focus : undefined,
        scratchpad: typeof scratchpad === 'string' ? scratchpad : undefined,
      });

      const stream = await openChatStreamWithRetry(
        ai,
        validated.contents,
        systemInstruction
      );

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');

      for await (const chunk of stream) {
        const text = chunk.text;
        if (text) {
          res.write(`data: ${JSON.stringify({ chunk: text })}\n\n`);
        }
      }

      res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
      res.end();
    } catch (error) {
      const formatted = formatUpstreamError(error);
      console.error('[Nova Chat Error]', formatted.status, formatted.message);
      if (!res.headersSent) {
        res.status(formatted.status).json({ error: formatted.message });
      } else {
        res.write(`data: ${JSON.stringify({ error: formatted.message })}\n\n`);
        res.end();
      }
    }
  });

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Nova Study & Work Partner server listening on port ${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Nova server:', err);
  process.exit(1);
});
