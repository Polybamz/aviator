import type { IncomingMessage, ServerResponse } from 'node:http';
import app from '../server.ts';

export default function handler(
  req: IncomingMessage & { url?: string },
  res: ServerResponse
) {
  if (req.url && req.url.startsWith('/api/index')) {
    const urlObj = new URL(req.url, 'http://localhost');
    const subPath = urlObj.searchParams.get('__path');
    if (subPath !== null) {
      urlObj.searchParams.delete('__path');
      const qs = urlObj.searchParams.toString();
      req.url = `/api/${subPath}${qs ? `?${qs}` : ''}`;
    }
  }
  return app(
    req as unknown as Parameters<typeof app>[0],
    res as unknown as Parameters<typeof app>[1]
  );
}
