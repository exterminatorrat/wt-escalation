import { createHash } from 'node:crypto';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD = 16384;

function encodeFrame(opcode, payload) {
  const length = payload.length;
  let header;
  if (length < 126) {
    header = Buffer.from([0x80 | opcode, length]);
  } else if (length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payload]);
}

function parseFrame(buffer) {
  if (buffer.length < 2) return null;
  const first = buffer[0];
  const second = buffer[1];
  const opcode = first & 0x0f;
  const masked = (second & 0x80) !== 0;
  let length = second & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (buffer.length < 4) return null;
    length = buffer.readUInt16BE(2);
    offset = 4;
  } else if (length === 127) {
    if (buffer.length < 10) return null;
    const big = buffer.readBigUInt64BE(2);
    if (big > BigInt(MAX_PAYLOAD)) throw new Error('WebSocket frame too large');
    length = Number(big);
    offset = 10;
  }
  if (length > MAX_PAYLOAD) throw new Error('WebSocket frame too large');
  if (!masked) throw new Error('WebSocket client frames must be masked');
  if (buffer.length < offset + 4 + length) return null;
  const mask = buffer.subarray(offset, offset + 4);
  offset += 4;
  const payload = Buffer.from(buffer.subarray(offset, offset + length));
  for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
  return { opcode, payload, consumed: offset + length };
}

export function attachWsHub(server, { allowPeer, authorize, onConnect, onMessage }) {
  const clients = new Set();

  function sendText(client, text) {
    if (client.closed || !client.socket.writable) return;
    try {
      client.socket.write(encodeFrame(1, Buffer.from(text, 'utf8')));
    } catch {
      client.closed = true;
      clients.delete(client);
    }
  }

  function sendJson(client, value) {
    sendText(client, JSON.stringify(value));
  }

  function broadcast(value) {
    const text = JSON.stringify(value);
    for (const client of clients) sendText(client, text);
  }

  function closeClient(client) {
    if (client.closed) return;
    client.closed = true;
    clients.delete(client);
    try { client.socket.write(encodeFrame(8, Buffer.alloc(0))); } catch {}
    try { client.socket.end(); } catch {}
  }

  function reject(socket, status, message) {
    try {
      socket.write(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    } catch {}
    socket.destroy();
  }

  server.on('upgrade', (req, socket, head) => {
    let pathname = '';
    try { pathname = new URL(req.url, 'http://viewer.local').pathname; } catch {}
    if (pathname !== '/ws') return reject(socket, 404, 'Not Found');
    if (allowPeer && !allowPeer(req)) return reject(socket, 403, 'Forbidden');
    if (!authorize(req)) return reject(socket, 401, 'Unauthorized');
    const key = req.headers['sec-websocket-key'];
    if (String(req.headers.upgrade || '').toLowerCase() !== 'websocket' || typeof key !== 'string' || !key) {
      return reject(socket, 400, 'Bad Request');
    }
    const accept = createHash('sha1').update(key + GUID).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    const client = { socket, closed: false, buffer: Buffer.alloc(0) };
    clients.add(client);
    socket.on('close', () => { client.closed = true; clients.delete(client); });
    socket.on('error', () => { client.closed = true; clients.delete(client); });
    const processBuffer = () => {
      try {
        while (!client.closed) {
          const frame = parseFrame(client.buffer);
          if (!frame) break;
          client.buffer = client.buffer.subarray(frame.consumed);
          if (frame.opcode === 8) {
            closeClient(client);
            return;
          }
          if (frame.opcode === 9) {
            try { client.socket.write(encodeFrame(10, frame.payload)); } catch {}
            continue;
          }
          if (frame.opcode === 1) {
            if (onMessage) onMessage(client, frame.payload.toString('utf8'));
          }
        }
      } catch {
        closeClient(client);
      }
    };
    socket.on('data', chunk => {
      if (client.closed) return;
      client.buffer = client.buffer.length ? Buffer.concat([client.buffer, chunk]) : Buffer.from(chunk);
      processBuffer();
    });
    if (head && head.length) client.buffer = Buffer.from(head);
    if (onConnect) onConnect(client);
    if (client.buffer.length) processBuffer();
  });

  return {
    broadcast,
    sendJson,
    closeAll() {
      for (const client of [...clients]) closeClient(client);
    },
    get size() { return clients.size; },
  };
}
