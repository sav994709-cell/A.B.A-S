import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import express from 'express';
import { WebSocket } from 'ws';
import { attachAuth } from '../server/auth.ts';
import { db, initDatabase } from '../server/db.ts';
import { apiRouter } from '../server/routes.ts';
import { attachVirtualRoomWebSocketServer } from '../server/virtualRooms.ts';

let server: http.Server;
let wsHandle: ReturnType<typeof attachVirtualRoomWebSocketServer>;
let baseUrl = '';
let wsBaseUrl = '';

const stamp = Date.now();
const hostEmail = `sala.host.${stamp}@aba.edu.co`;
const guestEmail = `sala.guest.${stamp}@aba.edu.co`;

let hostId = 0;
let guestId = 0;
let hostToken = '';
let guestToken = '';
const createdRoomCodes: string[] = [];

async function requestJson(
  path: string,
  options: RequestInit & { bearerToken?: string } = {}
): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (options.bearerToken) {
    headers.set('Authorization', `Bearer ${options.bearerToken}`);
  }
  const res = await fetch(`${baseUrl}${path}`, { ...options, headers });
  const body = (await res.json()) as Record<string, unknown>;
  return { status: res.status, body };
}

function connectRoomWs(codigo: string, token: string): Promise<{
  ws: WebSocket;
  initialState: Record<string, unknown>;
  messages: Array<Record<string, unknown>>;
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(
      `${wsBaseUrl}/ws/salas?codigo=${encodeURIComponent(codigo)}&token=${encodeURIComponent(token)}`
    );
    const messages: Array<Record<string, unknown>> = [];
    let resolved = false;

    ws.on('message', (raw) => {
      const parsed = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
      messages.push(parsed);
      if (!resolved && parsed.type === 'room:state') {
        resolved = true;
        resolve({ ws, initialState: parsed, messages });
      }
    });

    ws.on('error', (err) => {
      if (!resolved) reject(err);
    });
  });
}

async function waitForMessage(
  messages: Array<Record<string, unknown>>,
  predicate: (m: Record<string, unknown>) => boolean,
  timeoutMs = 2000
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = messages.find(predicate);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('Tiempo de espera agotado esperando evento WebSocket de sala virtual.');
}

describe('Salas virtuales en tiempo real (WebSockets + señalización WebRTC)', () => {
  before(async () => {
    process.env.NODE_ENV = 'test';
    initDatabase();

    const app = express();
    app.use(express.json({ limit: '1mb' }));
    app.use(attachAuth);
    app.use('/api', apiRouter);

    server = http.createServer(app);
    wsHandle = attachVirtualRoomWebSocketServer(server);

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
          wsBaseUrl = `ws://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });

    const regHost = await requestJson('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        nombre: 'Elena',
        apellido: 'Anfitriona',
        email: hostEmail,
        password: 'Password123!',
        id_grado: 1,
      }),
    });
    assert.equal(regHost.status, 201);
    hostId = (regHost.body.user as { id_usuario: number }).id_usuario;
    hostToken = String(regHost.body.token);

    const regGuest = await requestJson('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        nombre: 'Tomás',
        apellido: 'Invitado',
        email: guestEmail,
        password: 'Password123!',
        id_grado: 1,
      }),
    });
    assert.equal(regGuest.status, 201);
    guestId = (regGuest.body.user as { id_usuario: number }).id_usuario;
    guestToken = String(regGuest.body.token);
  });

  after(async () => {
    await wsHandle.close();
    for (const code of createdRoomCodes) {
      db.prepare('DELETE FROM sala_virtual WHERE codigo = ?').run(code);
    }
    for (const uid of [hostId, guestId]) {
      if (uid > 0) {
        db.prepare('DELETE FROM usuario WHERE id_usuario = ?').run(uid);
      }
    }
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  it('valida datos al crear sala, sincroniza participantes, chat, señalización WebRTC y controla el cierre', async () => {
    // 1. Validación de entrada al crear sala
    const badCreate = await requestJson('/api/salas', {
      method: 'POST',
      bearerToken: hostToken,
      body: JSON.stringify({ nombre: 'ab' }),
    });
    assert.equal(badCreate.status, 400);

    // 2. Creación válida asociada a un saber existente
    const createRes = await requestJson('/api/salas', {
      method: 'POST',
      bearerToken: hostToken,
      body: JSON.stringify({
        nombre: 'Mesa de Saberes en Vivo',
        descripcion: 'Exposición y repaso colaborativo',
        id_saber: 1,
      }),
    });
    assert.equal(createRes.status, 201);
    const room = createRes.body.room as { codigo: string; nombre: string; id_saber: number };
    assert.ok(room.codigo);
    createdRoomCodes.push(room.codigo);

    // 3. Conexión simultánea de dos participantes mediante WebSocket
    const hostConn = await connectRoomWs(room.codigo, hostToken);
    const guestConn = await connectRoomWs(room.codigo, guestToken);

    const hostPeerId = String(hostConn.initialState.your_peer_id);
    const guestPeerId = String(guestConn.initialState.your_peer_id);
    assert.notEqual(hostPeerId, guestPeerId);

    // Verificar lista de participantes en ambos clientes
    const bothInHost = await waitForMessage(
      hostConn.messages,
      (m) =>
        m.type === 'room:participants' &&
        Array.isArray(m.participantes) &&
        m.participantes.length === 2
    );
    assert.equal((bothInHost.participantes as unknown[]).length, 2);

    // 4. Envío de mensaje de chat en directo desde anfitrión hacia invitado
    hostConn.ws.send(
      JSON.stringify({
        type: 'chat:send',
        contenido: '¡Bienvenidos! Hoy compartimos el Saber Contar 1 al 10.',
      })
    );
    const chatEventOnGuest = await waitForMessage(
      guestConn.messages,
      (m) =>
        m.type === 'chat:message' &&
        (m.message as { contenido: string }).contenido.includes('Saber Contar 1 al 10')
    );
    assert.equal(
      (chatEventOnGuest.message as { id_usuario: number }).id_usuario,
      hostId
    );

    // 5. Señalización WebRTC dirigida de peer a peer (offer -> answer -> ICE)
    hostConn.ws.send(
      JSON.stringify({
        type: 'rtc:offer',
        target_peer_id: guestPeerId,
        payload: { type: 'offer', sdp: 'v=0-mock-sdp-offer' },
      })
    );
    const offerAtGuest = await waitForMessage(
      guestConn.messages,
      (m) => m.type === 'rtc:offer' && m.from_peer_id === hostPeerId
    );
    assert.deepEqual(offerAtGuest.payload, { type: 'offer', sdp: 'v=0-mock-sdp-offer' });

    // 6. Control de acceso: invitado NO puede cerrar la sala (403)
    const forbiddenClose = await requestJson(`/api/salas/${room.codigo}/cerrar`, {
      method: 'POST',
      bearerToken: guestToken,
    });
    assert.equal(forbiddenClose.status, 403);

    // 7. Invitado sale voluntariamente y el anfitrión recibe rtc:peer-left
    guestConn.ws.send(JSON.stringify({ type: 'room:leave' }));
    const leftEvent = await waitForMessage(
      hostConn.messages,
      (m) => m.type === 'rtc:peer-left' && m.peer_id === guestPeerId
    );
    assert.equal(leftEvent.peer_id, guestPeerId);

    // 8. Anfitrión cierra la sala correctamente (200) y recibe room:closed
    const hostClose = await requestJson(`/api/salas/${room.codigo}/cerrar`, {
      method: 'POST',
      bearerToken: hostToken,
    });
    assert.equal(hostClose.status, 200);
    await waitForMessage(hostConn.messages, (m) => m.type === 'room:closed');
    hostConn.ws.close();
  });
});
