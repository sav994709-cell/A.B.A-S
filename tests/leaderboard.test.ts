import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import bcrypt from 'bcryptjs';
import express from 'express';
import { attachAuth, signSessionToken } from '../server/auth.ts';
import { db, initDatabase } from '../server/db.ts';
import { getEvaluationLeaderboard, recordEvaluationScore } from '../server/leaderboard.ts';
import { apiRouter } from '../server/routes.ts';

let server: http.Server;
let baseUrl = '';

const createdUserIds: number[] = [];
let testSaberId = 0;
let testEvalId = 0;
let testQuestion1Id = 0;
let testQuestion2Id = 0;

let studentToken = '';
let studentUserId = 0;
let teacherToken = '';
let teacherUserId = 0;
let user3Id = 0;
let user4Id = 0;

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

  const res = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers,
  });

  const body = (await res.json()) as Record<string, unknown>;
  return { status: res.status, body };
}

function createTestUser(nombre: string, apellido: string, email: string, idRol: number): number {
  const hash = bcrypt.hashSync('prueba2026', 10);
  const info = db
    .prepare('INSERT INTO usuario (nombre, apellido, email, password_hash, id_rol) VALUES (?, ?, ?, ?, ?)')
    .run(nombre, apellido, email, hash, idRol);
  const userId = Number(info.lastInsertRowid);
  createdUserIds.push(userId);

  if (idRol === 3) {
    db.prepare('INSERT INTO estudiante (id_usuario, id_grado, codigo_estudiantil) VALUES (?, ?, ?)').run(
      userId,
      1,
      `TEST-${userId}`
    );
  }
  return userId;
}

describe('Tabla de posiciones (Leaderboard) de evaluaciones', () => {
  before(async () => {
    process.env.NODE_ENV = 'test';
    initDatabase();

    const app = express();
    app.use(express.json({ limit: '1mb' }));
    app.use(attachAuth);
    app.use('/api', apiRouter);

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });

    const stamp = Date.now();
    studentUserId = createTestUser('Elena', 'Rojas', `elena.lb.${stamp}@aba.edu.co`, 3);
    teacherUserId = createTestUser('Marcos', 'Vega', `marcos.lb.${stamp}@aba.edu.co`, 2);
    user3Id = createTestUser('Lucía', 'Pardo', `lucia.lb.${stamp}@aba.edu.co`, 3);
    user4Id = createTestUser('Tomás', 'Silva', `tomas.lb.${stamp}@aba.edu.co`, 3);

    studentToken = signSessionToken(studentUserId, 1);
    teacherToken = signSessionToken(teacherUserId, 1);

    // Crear un saber y una evaluación aislados de 2 preguntas para probar puntajes exactos
    const saberInfo = db
      .prepare('INSERT INTO saber (titulo, descripcion, id_grado) VALUES (?, ?, ?)')
      .run(`Saber Test Leaderboard ${stamp}`, 'Saber temporal de pruebas', 1);
    testSaberId = Number(saberInfo.lastInsertRowid);

    const evalInfo = db
      .prepare('INSERT INTO evaluacion (titulo, instrucciones, id_saber) VALUES (?, ?, ?)')
      .run(`Evaluación Leaderboard ${stamp}`, 'Responde las 2 preguntas', testSaberId);
    testEvalId = Number(evalInfo.lastInsertRowid);

    const q1 = db
      .prepare(
        'INSERT INTO respuestas (enunciado_pregunta, opcion_a, opcion_b, opcion_c, id_evaluacion) VALUES (?, ?, ?, ?, ?)'
      )
      .run('Pregunta 1 de prueba', '1', '2', '3', testEvalId);
    testQuestion1Id = Number(q1.lastInsertRowid);
    db.prepare('INSERT INTO respuesta_correcta (id_respuesta, opcion_correcta, explicacion) VALUES (?, ?, ?)').run(
      testQuestion1Id,
      'A',
      'La respuesta correcta es A.'
    );

    const q2 = db
      .prepare(
        'INSERT INTO respuestas (enunciado_pregunta, opcion_a, opcion_b, opcion_c, id_evaluacion) VALUES (?, ?, ?, ?, ?)'
      )
      .run('Pregunta 2 de prueba', 'Rojo', 'Verde', 'Azul', testEvalId);
    testQuestion2Id = Number(q2.lastInsertRowid);
    db.prepare('INSERT INTO respuesta_correcta (id_respuesta, opcion_correcta, explicacion) VALUES (?, ?, ?)').run(
      testQuestion2Id,
      'B',
      'La respuesta correcta es B.'
    );
  });

  after(async () => {
    if (testSaberId > 0) {
      db.prepare('DELETE FROM saber WHERE id_saber = ?').run(testSaberId);
    }
    for (const uid of createdUserIds) {
      db.prepare('DELETE FROM usuario WHERE id_usuario = ?').run(uid);
    }
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  it('incluye la columna id_usuario e índice de ranking en la tabla puntaje', () => {
    const cols = db.prepare('PRAGMA table_info(puntaje)').all() as Array<{ name: string }>;
    assert.ok(cols.some((c) => c.name === 'id_usuario'));

    const indexes = db.prepare("PRAGMA index_list('puntaje')").all() as Array<{ name: string }>;
    assert.ok(indexes.some((idx) => idx.name === 'idx_puntaje_leaderboard'));
  });

  it('registra automáticamente el puntaje al finalizar una evaluación para cualquier usuario autenticado', async () => {
    // Estudiante responde ambas preguntas bien -> 5.00
    const studentSubmit = await requestJson(`/api/evaluaciones/${testEvalId}/responder`, {
      method: 'POST',
      bearerToken: studentToken,
      body: JSON.stringify({
        respuestas: {
          [testQuestion1Id]: 'A',
          [testQuestion2Id]: 'B',
        },
      }),
    });

    assert.equal(studentSubmit.status, 200);
    assert.equal(studentSubmit.body.calificacion, 5);
    const savedStudent = studentSubmit.body.puntaje_guardado as { id_puntaje: number; calificacion: number };
    assert.ok(savedStudent.id_puntaje > 0);
    assert.equal(savedStudent.calificacion, 5);

    // Usuario con rol Profesor (sin registro en estudiante) responde 1 bien y 1 mal -> 2.50
    const teacherSubmit = await requestJson(`/api/evaluaciones/${testEvalId}/responder`, {
      method: 'POST',
      bearerToken: teacherToken,
      body: JSON.stringify({
        respuestas: {
          [testQuestion1Id]: 'A',
          [testQuestion2Id]: 'C',
        },
      }),
    });

    assert.equal(teacherSubmit.status, 200);
    assert.equal(teacherSubmit.body.calificacion, 2.5);
    const savedTeacher = teacherSubmit.body.puntaje_guardado as { id_puntaje: number; id_usuario: number };
    assert.equal(savedTeacher.id_usuario, teacherUserId);

    // Verificar en la consulta del endpoint que ambos resultados quedaron disponibles para compararse
    const lbRes = await requestJson(`/api/evaluaciones/${testEvalId}/leaderboard`, {
      bearerToken: teacherToken,
    });
    assert.equal(lbRes.status, 200);
    const entries = lbRes.body.entries as Array<{
      nombre_usuario: string;
      calificacion: number;
      fecha_realizacion: string;
      posicion: number;
      es_usuario_actual: boolean;
    }>;

    assert.equal(entries.length, 2);
    assert.equal(entries[0].nombre_usuario, 'Elena Rojas');
    assert.equal(entries[0].calificacion, 5);
    assert.equal(entries[0].posicion, 1);
    assert.equal(entries[0].es_usuario_actual, false);
    assert.ok(entries[0].fecha_realizacion.length > 0);

    assert.equal(entries[1].nombre_usuario, 'Marcos Vega');
    assert.equal(entries[1].calificacion, 2.5);
    assert.equal(entries[1].posicion, 2);
    assert.equal(entries[1].es_usuario_actual, true);
  });

  it('ordena los resultados por puntaje descendente, maneja empates y destaca el podio de 3 primeros lugares', async () => {
    // Limpiar puntajes previos de esta evaluación de prueba para controlar fechas exactas
    db.prepare('DELETE FROM puntaje WHERE id_evaluacion = ?').run(testEvalId);

    // Insertar registros con empates y fechas en distinto orden cronológico
    recordEvaluationScore({
      idUsuario: user3Id,
      idEstudiante: null,
      idEvaluacion: testEvalId,
      calificacion: 4.0,
      fechaRealizacion: '2026-08-10 09:50:00',
    });
    recordEvaluationScore({
      idUsuario: teacherUserId,
      idEstudiante: null,
      idEvaluacion: testEvalId,
      calificacion: 5.0,
      fechaRealizacion: '2026-08-10 10:05:00',
    });
    recordEvaluationScore({
      idUsuario: studentUserId,
      idEstudiante: null,
      idEvaluacion: testEvalId,
      calificacion: 5.0,
      fechaRealizacion: '2026-08-10 10:00:00',
    });
    recordEvaluationScore({
      idUsuario: user4Id,
      idEstudiante: null,
      idEvaluacion: testEvalId,
      calificacion: 2.5,
      fechaRealizacion: '2026-08-10 09:40:00',
    });

    const entries = getEvaluationLeaderboard(testEvalId, studentUserId);
    assert.equal(entries.length, 4);

    // Orden esperado: Elena (5.00, 10:00), Marcos (5.00, 10:05), Lucía (4.00, 09:50), Tomás (2.50, 09:40)
    assert.deepEqual(
      entries.map((e) => ({
        nombre: e.nombre_usuario,
        calificacion: e.calificacion,
        posicion: e.posicion,
        actual: e.es_usuario_actual,
      })),
      [
        { nombre: 'Elena Rojas', calificacion: 5.0, posicion: 1, actual: true },
        { nombre: 'Marcos Vega', calificacion: 5.0, posicion: 1, actual: false },
        { nombre: 'Lucía Pardo', calificacion: 4.0, posicion: 3, actual: false },
        { nombre: 'Tomás Silva', calificacion: 2.5, posicion: 4, actual: false },
      ]
    );

    // Podio (posicion <= 3): los tres mejores lugares
    const podium = entries.filter((e) => e.posicion <= 3);
    assert.equal(podium.length, 3);
  });

  it('permite múltiples intentos del mismo usuario y conserva cada registro ordenado en la tabla', async () => {
    const secondAttempt = await requestJson(`/api/evaluaciones/${testEvalId}/responder`, {
      method: 'POST',
      bearerToken: studentToken,
      body: JSON.stringify({
        respuestas: {
          [testQuestion1Id]: 'B',
          [testQuestion2Id]: 'C',
        },
      }),
    });
    assert.equal(secondAttempt.status, 200);
    assert.equal(secondAttempt.body.calificacion, 0);

    const lbRes = await requestJson(`/api/evaluaciones/${testEvalId}/leaderboard`, {
      bearerToken: studentToken,
    });
    assert.equal(lbRes.status, 200);
    const entries = lbRes.body.entries as Array<{ nombre_usuario: string; calificacion: number }>;
    assert.equal(entries.length, 5);
    assert.equal(entries[entries.length - 1].nombre_usuario, 'Elena Rojas');
    assert.equal(entries[entries.length - 1].calificacion, 0);
  });
});
