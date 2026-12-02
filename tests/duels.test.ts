import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import express from 'express';
import { WebSocket } from 'ws';
import { attachAuth } from '../server/auth.ts';
import { db, initDatabase } from '../server/db.ts';
import { attachDuelWebSocketServer } from '../server/duels.ts';
import { apiRouter } from '../server/routes.ts';
import type { DuelHistoryItem, DuelRoomSnapshot } from '../src/types.ts';

let httpServer: http.Server;
let duelWsHandle: ReturnType<typeof attachDuelWebSocketServer>;
let baseHttpUrl = '';
let baseWsUrl = '';

let user1Id = 0;
let user1Token = '';
let user2Id = 0;
let user2Token = '';

let tempSaberId = 0;
let tempEvalId = 0;
let tempQ1Id = 0;
let tempQ2Id = 0;

interface WsMessage {
  type: string;
  room?: DuelRoomSnapshot;
  error?: string;
  id_usuario?: number;
  grace_ms?: number;
}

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

  const res = await fetch(`${baseHttpUrl}${path}`, {
    ...options,
    headers,
  });

  const body = (await res.json()) as Record<string, unknown>;
  return { status: res.status, body };
}

function connectDuelWs(codigo: string, token: string): Promise<{ ws: WebSocket; messages: WsMessage[] }> {
  return new Promise((resolve, reject) => {
    const messages: WsMessage[] = [];
    const ws = new WebSocket(
      `${baseWsUrl}/ws/duelos?codigo=${encodeURIComponent(codigo)}&token=${encodeURIComponent(token)}`
    );

    ws.on('message', (raw) => {
      try {
        messages.push(JSON.parse(raw.toString('utf8')) as WsMessage);
      } catch {
        // Ignorar
      }
    });

    ws.once('open', () => resolve({ ws, messages }));
    ws.once('error', (err) => reject(err));
  });
}

async function waitForMessage(
  messages: WsMessage[],
  predicate: (m: WsMessage) => boolean,
  timeoutMs = 2500
): Promise<WsMessage> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const found = messages.find(predicate);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Timeout esperando mensaje WS. Recibidos: ${JSON.stringify(messages.map((m) => m.type))}`);
}

describe('Competencias en tiempo real (Duelos 1 vs 1)', () => {
  before(async () => {
    process.env.NODE_ENV = 'test';
    initDatabase();

    // Crear un saber temporal con 2 preguntas para probar progreso, cierre simultáneo y desconexión
    const sInfo = db
      .prepare('INSERT INTO saber (titulo, descripcion, id_grado) VALUES (?, ?, ?)')
      .run(`Saber Duelo Test ${Date.now()}`, 'Saber temporal para pruebas de competencia', 1);
    tempSaberId = Number(sInfo.lastInsertRowid);

    const eInfo = db
      .prepare('INSERT INTO evaluacion (titulo, instrucciones, id_saber) VALUES (?, ?, ?)')
      .run('Evaluación Duelo Test', 'Responde las 2 preguntas', tempSaberId);
    tempEvalId = Number(eInfo.lastInsertRowid);

    const q1Info = db
      .prepare(
        'INSERT INTO respuestas (enunciado_pregunta, opcion_a, opcion_b, opcion_c, id_evaluacion) VALUES (?, ?, ?, ?, ?)'
      )
      .run('¿Cuánto es 2 + 3?', '4', '5', '6', tempEvalId);
    tempQ1Id = Number(q1Info.lastInsertRowid);
    db.prepare('INSERT INTO respuesta_correcta (id_respuesta, opcion_correcta, explicacion) VALUES (?, ?, ?)').run(
      tempQ1Id,
      'B',
      '2 + 3 es igual a 5.'
    );

    const q2Info = db
      .prepare(
        'INSERT INTO respuestas (enunciado_pregunta, opcion_a, opcion_b, opcion_c, id_evaluacion) VALUES (?, ?, ?, ?, ?)'
      )
      .run('¿Cuál figura tiene 3 lados?', 'Triángulo', 'Cuadrado', 'Círculo', tempEvalId);
    tempQ2Id = Number(q2Info.lastInsertRowid);
    db.prepare('INSERT INTO respuesta_correcta (id_respuesta, opcion_correcta, explicacion) VALUES (?, ?, ?)').run(
      tempQ2Id,
      'A',
      'El triángulo tiene 3 lados.'
    );

    const app = express();
    app.use(express.json({ limit: '1mb' }));
    app.use(attachAuth);
    app.use('/api', apiRouter);

    httpServer = http.createServer(app);
    duelWsHandle = attachDuelWebSocketServer(httpServer, { disconnectGraceMs: 80 });

    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => {
        const addr = httpServer.address();
        if (addr && typeof addr === 'object') {
          baseHttpUrl = `http://127.0.0.1:${addr.port}`;
          baseWsUrl = `ws://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });

    const ts = Date.now();
    const r1 = await requestJson('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        nombre: 'Sofía',
        apellido: 'DueloUno',
        email: `duelo.u1.${ts}@aba.edu.co`,
        password: 'password123',
        id_grado: 1,
      }),
    });
    assert.equal(r1.status, 201);
    user1Id = (r1.body.user as { id_usuario: number }).id_usuario;
    user1Token = String(r1.body.token);

    const r2 = await requestJson('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        nombre: 'Lucas',
        apellido: 'DueloDos',
        email: `duelo.u2.${ts}@aba.edu.co`,
        password: 'password123',
        id_grado: 1,
      }),
    });
    assert.equal(r2.status, 201);
    user2Id = (r2.body.user as { id_usuario: number }).id_usuario;
    user2Token = String(r2.body.token);
  });

  after(async () => {
    await duelWsHandle.close();
    if (tempSaberId > 0) {
      db.prepare('DELETE FROM saber WHERE id_saber = ?').run(tempSaberId);
    }
    if (user1Id > 0) {
      db.prepare('DELETE FROM usuario WHERE id_usuario = ?').run(user1Id);
    }
    if (user2Id > 0) {
      db.prepare('DELETE FROM usuario WHERE id_usuario = ?').run(user2Id);
    }
    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve());
    });
  });

  it('empareja dos jugadores por código con las mismas preguntas y resuelve finalización simultánea sin condición de carrera', async () => {
    // 1. Jugador 1 crea la sala para tempSaberId
    const createRes = await requestJson('/api/duelos/crear', {
      method: 'POST',
      bearerToken: user1Token,
      body: JSON.stringify({ id_saber: tempSaberId }),
    });
    assert.equal(createRes.status, 201);
    const createdRoom = createRes.body.room as DuelRoomSnapshot;
    assert.equal(createdRoom.estado, 'esperando');
    assert.equal(createdRoom.preguntas.length, 2);
    assert.equal(createdRoom.comparacion, null);
    assert.equal('opcion_correcta' in createdRoom.preguntas[0], false);

    // Jugador 1 abre WebSocket esperando al oponente
    const c1 = await connectDuelWs(createdRoom.codigo, user1Token);
    try {
      await waitForMessage(c1.messages, (m) => m.type === 'duel:state' && m.room?.estado === 'esperando');

      // 2. Jugador 2 se une usando el código
      const joinRes = await requestJson('/api/duelos/unirse', {
        method: 'POST',
        bearerToken: user2Token,
        body: JSON.stringify({ codigo: createdRoom.codigo }),
      });
      assert.equal(joinRes.status, 200);
      const joinedRoom = joinRes.body.room as DuelRoomSnapshot;
      assert.equal(joinedRoom.estado, 'en_curso');
      assert.deepEqual(
        joinedRoom.preguntas.map((q) => q.id_respuesta),
        createdRoom.preguntas.map((q) => q.id_respuesta)
      );

      // Jugador 1 recibe la transición automática a 'en_curso'
      await waitForMessage(c1.messages, (m) => m.type === 'duel:state' && m.room?.estado === 'en_curso');

      const c2 = await connectDuelWs(createdRoom.codigo, user2Token);
      try {
        await waitForMessage(c2.messages, (m) => m.type === 'duel:state' && m.room?.estado === 'en_curso');

        // 3. Ambos responden pregunta 1: Jugador 1 acierta ('B'), Jugador 2 falla ('A')
        c1.ws.send(JSON.stringify({ type: 'duel:answer', id_respuesta: tempQ1Id, opcion: 'B' }));
        c2.ws.send(JSON.stringify({ type: 'duel:answer', id_respuesta: tempQ1Id, opcion: 'A' }));

        await waitForMessage(
          c1.messages,
          (m) =>
            m.type === 'duel:state' &&
            m.room?.participantes.every((p) => p.respondidas >= 1) === true
        );

        // 4. Ambos envían su última respuesta (pregunta 2) exactamente al mismo tiempo
        await Promise.all([
          new Promise<void>((resolve) => {
            c1.ws.send(JSON.stringify({ type: 'duel:answer', id_respuesta: tempQ2Id, opcion: 'A' }), () =>
              resolve()
            );
          }),
          new Promise<void>((resolve) => {
            c2.ws.send(JSON.stringify({ type: 'duel:answer', id_respuesta: tempQ2Id, opcion: 'A' }), () =>
              resolve()
            );
          }),
        ]);

        const fin1 = await waitForMessage(c1.messages, (m) => m.type === 'duel:finished');
        const fin2 = await waitForMessage(c2.messages, (m) => m.type === 'duel:finished');

        assert.equal(fin1.room?.estado, 'finalizada');
        assert.equal(fin2.room?.estado, 'finalizada');
        assert.equal(fin1.room?.motivo_cierre, 'completada');
        assert.equal(fin1.room?.id_ganador, user1Id);

        const p1Fin = fin1.room?.participantes.find((p) => p.id_usuario === user1Id);
        const p2Fin = fin1.room?.participantes.find((p) => p.id_usuario === user2Id);
        assert.equal(p1Fin?.aciertos, 2);
        assert.equal(p1Fin?.puntuacion, 5);
        assert.ok((p1Fin?.tiempo_ms ?? 0) > 0);
        assert.equal(p2Fin?.aciertos, 1);
        assert.equal(p2Fin?.puntuacion, 2.5);
        assert.ok((p2Fin?.tiempo_ms ?? 0) > 0);

        assert.equal(fin1.room?.comparacion?.length, 2);
        assert.equal(fin1.room?.comparacion?.[0].respuestas_por_usuario[user1Id]?.es_correcta, true);
        assert.equal(fin1.room?.comparacion?.[0].respuestas_por_usuario[user2Id]?.es_correcta, false);

        // 5. Persistencia para consulta posterior (detalle e historial)
        const getSaved = await requestJson(`/api/duelos/${createdRoom.codigo}`, {
          bearerToken: user2Token,
        });
        assert.equal(getSaved.status, 200);
        const savedRoom = getSaved.body.room as DuelRoomSnapshot;
        assert.equal(savedRoom.estado, 'finalizada');
        assert.equal(savedRoom.comparacion?.length, 2);

        const histRes = await requestJson('/api/duelos/historial', {
          bearerToken: user1Token,
        });
        assert.equal(histRes.status, 200);
        const duelos = histRes.body.duelos as DuelHistoryItem[];
        const foundHist = duelos.find((d) => d.codigo === createdRoom.codigo);
        assert.ok(foundHist);
        assert.equal(foundHist.mi_puntuacion, 5);
        assert.equal(foundHist.oponente_puntuacion, 2.5);
      } finally {
        c2.ws.close();
      }
    } finally {
      c1.ws.close();
    }
  });

  it('finaliza correctamente la partida y notifica al oponente si un jugador se desconecta a mitad de la competencia', async () => {
    const createRes = await requestJson('/api/duelos/crear', {
      method: 'POST',
      bearerToken: user1Token,
      body: JSON.stringify({ id_saber: tempSaberId }),
    });
    assert.equal(createRes.status, 201);
    const codigo = (createRes.body.room as DuelRoomSnapshot).codigo;

    const joinRes = await requestJson('/api/duelos/unirse', {
      method: 'POST',
      bearerToken: user2Token,
      body: JSON.stringify({ codigo }),
    });
    assert.equal(joinRes.status, 200);

    const c1 = await connectDuelWs(codigo, user1Token);
    const c2 = await connectDuelWs(codigo, user2Token);
    try {
      await waitForMessage(c1.messages, (m) => m.type === 'duel:state' && m.room?.estado === 'en_curso');
      await waitForMessage(c2.messages, (m) => m.type === 'duel:state' && m.room?.estado === 'en_curso');

      // Jugador 1 responde la primera pregunta antes de que Jugador 2 se desconecte
      c1.ws.send(JSON.stringify({ type: 'duel:answer', id_respuesta: tempQ1Id, opcion: 'B' }));
      await waitForMessage(
        c1.messages,
        (m) => m.type === 'duel:state' && m.room?.participantes.find((p) => p.id_usuario === user1Id)?.aciertos === 1
      );

      // Jugador 2 se desconecta abruptamente a mitad de partida
      c2.ws.close();

      await waitForMessage(
        c1.messages,
        (m) => m.type === 'duel:opponent_disconnecting' && m.id_usuario === user2Id
      );

      const finishedMsg = await waitForMessage(c1.messages, (m) => m.type === 'duel:finished');
      assert.equal(finishedMsg.room?.estado, 'finalizada');
      assert.equal(finishedMsg.room?.motivo_cierre, 'desconexion');
      assert.equal(finishedMsg.room?.id_ganador, user1Id);

      const p1 = finishedMsg.room?.participantes.find((p) => p.id_usuario === user1Id);
      const p2 = finishedMsg.room?.participantes.find((p) => p.id_usuario === user2Id);
      assert.equal(p1?.aciertos, 1);
      assert.equal(p2?.estado, 'desconectado');

      // Verificar en BD que la comparación y el resultado quedaron guardados
      const getSaved = await requestJson(`/api/duelos/${codigo}`, {
        bearerToken: user1Token,
      });
      assert.equal(getSaved.status, 200);
      const savedRoom = getSaved.body.room as DuelRoomSnapshot;
      assert.equal(savedRoom.motivo_cierre, 'desconexion');
      assert.equal(savedRoom.id_ganador, user1Id);
      assert.equal(savedRoom.comparacion?.length, 2);
    } finally {
      c1.ws.close();
      c2.ws.close();
    }
  });
});
