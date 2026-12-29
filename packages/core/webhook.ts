import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

const address = '127.0.0.1';
export async function listenForRun(run: () => number) {
  // A listener belongs to exactly one rule. Neither the token nor the port
  // is restored on startup. Clients have no way to supply run parameters.
  const token = randomBytes(32).toString('base64url');
  const expected = Buffer.from('Bearer ' + token);
  let host = '',
    next = 0;
  const server = createServer(
    {
      maxHeaderSize: 4096,
      headersTimeout: 3000,
      requestTimeout: 3000,
      connectionsCheckingInterval: 1000,
    },
    (req, res) => {
      const end = (status: number) => {
        res.writeHead(status, {
          Connection: 'close',
          'Cache-Control': 'no-store',
          'Content-Length': 0,
        });
        res.end();
      };
      if (
        req.method !== 'POST' ||
        req.url !== '/run' ||
        req.headers.host !== host ||
        req.headers.origin !== undefined ||
        req.headers['transfer-encoding'] !== undefined ||
        (req.headers['content-length'] ?? '0') !== '0' ||
        req.headersDistinct.host?.length !== 1
      )
        return end(400);
      const auth = Buffer.from(req.headers.authorization ?? '');
      if (
        req.headersDistinct.authorization?.length !== 1 ||
        auth.length !== expected.length ||
        !timingSafeEqual(auth, expected)
      )
        return end(401);
      if (Date.now() < next) return end(429);
      next = Date.now() + 1000;
      try {
        end(run());
      } catch {
        end(503);
      }
    },
  );
  server.maxConnections = 12;
  server.maxRequestsPerSocket = 1;
  server.setTimeout(3000, (socket) => socket.destroy());
  server.on('clientError', (_, socket) => socket.destroy());
  server.on('checkContinue', (_, res) => res.writeHead(417, { Connection: 'close' }).end());
  const dispose = () => {
    server.close();
    server.closeAllConnections();
  };
  await new Promise<void>((resolve, reject) => {
    server.once('error', () => {
      dispose();
      reject(Error('Could not open a local webhook.'));
    });
    server.listen(0, address, () => {
      const info = server.address();
      if (!info || typeof info === 'string') {
        dispose();
        reject(Error('Could not open a local webhook.'));
        return;
      }
      host = address + ':' + info.port;
      resolve();
    });
  });
  server.unref();
  return { token, url: 'http://' + host + '/run', dispose };
}
