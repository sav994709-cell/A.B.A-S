import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { initDatabase, db } from '../server/db.ts';
import { apiRouter } from '../server/routes.ts';
import { attachAuth, issueSessionTokens } from '../server/auth.ts';

initDatabase();

const app = express();
app.use(express.json());
app.use(attachAuth);
app.use('/api', apiRouter);

let server: http.Server;
let baseUrl = '';
let adminId = 0;
let student1Id = 0;
let student2Id = 0;
let student3Id = 0;
let adminToken = '';
let student1Token = '';
let student2Token = '';
let student3Token = '';
let createdSurveyId = 0;

async function reqJson(
  path: string,
  opts: { method?: string; token?: string; body?: unknown } = {}
) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method || 'GET',
    headers: {
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
      ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let body: any = {};
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text };
  }
  return { status: res.status, body };
}

before(async () => {
  const suffix = Date.now();
  const insUser = db.prepare(
    `INSERT INTO usuario (nombre, apellido, email, password_hash, id_rol, session_version)
     VALUES (?, 'Test', ?, 'hash', ?, 1)`
  );

  adminId = Number(insUser.run('EncAdmin', `enc.admin.${suffix}@aba.edu.co`, 1).lastInsertRowid);
  student1Id = Number(insUser.run('EncEst1', `enc.est1.${suffix}@aba.edu.co`, 3).lastInsertRowid);
  student2Id = Number(insUser.run('EncEst2', `enc.est2.${suffix}@aba.edu.co`, 3).lastInsertRowid);
  student3Id = Number(insUser.run('EncEst3', `enc.est3.${suffix}@aba.edu.co`, 3).lastInsertRowid);

  adminToken = issueSessionTokens({ idUsuario: adminId, sessionVersion: 1, persistent: false }).accessToken;
  student1Token = issueSessionTokens({ idUsuario: student1Id, sessionVersion: 1, persistent: false }).accessToken;
  student2Token = issueSessionTokens({ idUsuario: student2Id, sessionVersion: 1, persistent: false }).accessToken;
  student3Token = issueSessionTokens({ idUsuario: student3Id, sessionVersion: 1, persistent: false }).accessToken;

  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      const addr = server.address() as { port: number };
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(async () => {
  if (createdSurveyId > 0) {
    db.prepare('DELETE FROM encuesta_definicion WHERE id_encuesta_def = ?').run(createdSurveyId);
  }
  db.prepare('DELETE FROM usuario WHERE id_usuario IN (?, ?, ?, ?)').run(
    adminId,
    student1Id,
    student2Id,
    student3Id
  );
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('Almacenamiento normalizado de respuestas de encuestas y reportes estadísticos', () => {
  it('permite crear encuesta con los 4 tipos de pregunta y exige rol Administrador', async () => {
    const payload = {
      codigo: `encuesta-test-${Date.now()}`,
      titulo: 'Encuesta de calidad didáctica',
      descripcion: 'Evaluación integral con 4 tipos de preguntas',
      preguntas: [
        {
          clave: 'modalidad_preferida',
          enunciado: '¿Qué formato prefieres para estudiar?',
          tipo: 'opcion_unica',
          obligatoria: true,
          opciones: [
            { clave: 'video', etiqueta: 'Video animado' },
            { clave: 'lectura', etiqueta: 'Guía escrita' },
            { clave: 'practica', etiqueta: 'Ejercicios interactivos' },
          ],
        },
        {
          clave: 'mejoras_buscadas',
          enunciado: '¿Qué aspectos valoras más? (puedes elegir varios)',
          tipo: 'opcion_multiple',
          obligatoria: true,
          opciones: [
            { clave: 'claridad', etiqueta: 'Claridad conceptual' },
            { clave: 'ritmo', etiqueta: 'Ritmo pausado' },
            { clave: 'ejemplos', etiqueta: 'Ejemplos concretos' },
          ],
        },
        {
          clave: 'nivel_satisfaccion',
          enunciado: 'Califica tu satisfacción de 1 a 5',
          tipo: 'escala',
          obligatoria: true,
          escala_min: 1,
          escala_max: 5,
        },
        {
          clave: 'comentarios',
          enunciado: 'Escribe una sugerencia opcional',
          tipo: 'texto_libre',
          obligatoria: false,
        },
      ],
    };

    const forbidden = await reqJson('/api/encuestas-analiticas', {
      method: 'POST',
      token: student1Token,
      body: payload,
    });
    assert.equal(forbidden.status, 403);

    const created = await reqJson('/api/encuestas-analiticas', {
      method: 'POST',
      token: adminToken,
      body: payload,
    });
    assert.equal(created.status, 201);
    createdSurveyId = created.body.encuesta.id_encuesta_def;
    assert.equal(created.body.encuesta.preguntas.length, 4);
  });

  it('rechaza respuestas inválidas o incompletas sin dejar registros parciales (atomicidad)', async () => {
    // Falta pregunta obligatoria de escala y se envía valor fuera de rango o opción inexistente
    const badOption = await reqJson(`/api/encuestas-analiticas/${createdSurveyId}/respuestas`, {
      method: 'POST',
      token: student1Token,
      body: {
        respuestas: [
          { clave_pregunta: 'modalidad_preferida', opcion_clave: 'no_existe' },
          { clave_pregunta: 'mejoras_buscadas', opciones_clave: ['claridad'] },
          { clave_pregunta: 'nivel_satisfaccion', valor_numerico: 4 },
        ],
      },
    });
    assert.equal(badOption.status, 400);

    const outOfScale = await reqJson(`/api/encuestas-analiticas/${createdSurveyId}/respuestas`, {
      method: 'POST',
      token: student1Token,
      body: {
        respuestas: [
          { clave_pregunta: 'modalidad_preferida', opcion_clave: 'video' },
          { clave_pregunta: 'mejoras_buscadas', opciones_clave: ['claridad'] },
          { clave_pregunta: 'nivel_satisfaccion', valor_numerico: 9 },
        ],
      },
    });
    assert.equal(outOfScale.status, 400);

    const missingRequired = await reqJson(`/api/encuestas-analiticas/${createdSurveyId}/respuestas`, {
      method: 'POST',
      token: student1Token,
      body: {
        respuestas: [
          { clave_pregunta: 'modalidad_preferida', opcion_clave: 'video' },
        ],
      },
    });
    assert.equal(missingRequired.status, 400);

    const enviosCount = db
      .prepare('SELECT COUNT(*) AS c FROM encuesta_envio WHERE id_encuesta_def = ?')
      .get(createdSurveyId) as { c: number };
    const respCount = db
      .prepare('SELECT COUNT(*) AS c FROM encuesta_respuesta WHERE id_encuesta_def = ?')
      .get(createdSurveyId) as { c: number };
    assert.equal(enviosCount.c, 0);
    assert.equal(respCount.c, 0);
  });

  it('almacena cada envío una sola vez por participante y previene envíos duplicados', async () => {
    const r1 = await reqJson(`/api/encuestas-analiticas/${createdSurveyId}/respuestas`, {
      method: 'POST',
      token: student1Token,
      body: {
        enviado_en_utc: '2026-11-18T15:00:00Z',
        respuestas: [
          { clave_pregunta: 'modalidad_preferida', opcion_clave: 'video' },
          { clave_pregunta: 'mejoras_buscadas', opciones_clave: ['claridad', 'ejemplos'] },
          { clave_pregunta: 'nivel_satisfaccion', valor_numerico: 5 },
          { clave_pregunta: 'comentarios', valor_texto: 'Excelente animación paso a paso.' },
        ],
      },
    });
    assert.equal(r1.status, 201);
    // 1 unica + 2 multiple + 1 escala + 1 texto = 5 filas normalizadas
    assert.equal(r1.body.envio.total_registros_guardados, 5);

    const duplicate = await reqJson(`/api/encuestas-analiticas/${createdSurveyId}/respuestas`, {
      method: 'POST',
      token: student1Token,
      body: {
        enviado_en_utc: '2026-11-18T15:05:00Z',
        respuestas: [
          { clave_pregunta: 'modalidad_preferida', opcion_clave: 'lectura' },
          { clave_pregunta: 'mejoras_buscadas', opciones_clave: ['ritmo'] },
          { clave_pregunta: 'nivel_satisfaccion', valor_numerico: 1 },
        ],
      },
    });
    assert.equal(duplicate.status, 409);

    // Segundo participante en 2026-11-19
    const r2 = await reqJson(`/api/encuestas-analiticas/${createdSurveyId}/respuestas`, {
      method: 'POST',
      token: student2Token,
      body: {
        enviado_en_utc: '2026-11-19T10:30:00Z',
        respuestas: [
          { clave_pregunta: 'modalidad_preferida', opcion_clave: 'video' },
          { clave_pregunta: 'mejoras_buscadas', opciones_clave: ['claridad', 'ritmo'] },
          { clave_pregunta: 'nivel_satisfaccion', valor_numerico: 4 },
          { clave_pregunta: 'comentarios', valor_texto: 'Muy buen ritmo, quisiera más ejemplos de fracciones.' },
        ],
      },
    });
    assert.equal(r2.status, 201);

    // Tercer participante en 2026-11-19 (sin comentario opcional)
    const r3 = await reqJson(`/api/encuestas-analiticas/${createdSurveyId}/respuestas`, {
      method: 'POST',
      token: student3Token,
      body: {
        enviado_en_utc: '2026-11-19T11:45:00Z',
        respuestas: [
          { clave_pregunta: 'modalidad_preferida', opcion_clave: 'practica' },
          { clave_pregunta: 'mejoras_buscadas', opciones_clave: ['ejemplos'] },
          { clave_pregunta: 'nivel_satisfaccion', valor_numerico: 3 },
        ],
      },
    });
    assert.equal(r3.status, 201);
    assert.equal(r3.body.envio.total_registros_guardados, 3);
  });

  it('calcula conteos, porcentajes, promedios, distribuciones y filtros por fecha/tipo sin reprocesar crudos', async () => {
    const studentDenied = await reqJson(`/api/encuestas-analiticas/${createdSurveyId}/reporte`, {
      token: student1Token,
    });
    assert.equal(studentDenied.status, 403);

    const full = await reqJson(`/api/encuestas-analiticas/${createdSurveyId}/reporte`, {
      token: adminToken,
    });
    assert.equal(full.status, 200);
    assert.equal(full.body.resumen.total_envios, 3);
    assert.equal(full.body.resumen.participantes_unicos, 3);
    assert.equal(full.body.resumen.serie_diaria.length, 2);

    // Pregunta 1: opcion_unica -> video: 2 (66.67%), practica: 1 (33.33%), lectura: 0 (0%)
    const q1 = full.body.preguntas.find((q: any) => q.clave === 'modalidad_preferida');
    assert.equal(q1.total_encuestados, 3);
    assert.equal(q1.opciones.find((o: any) => o.clave === 'video').conteo, 2);
    assert.equal(q1.opciones.find((o: any) => o.clave === 'video').porcentaje, 66.67);
    assert.equal(q1.opciones.find((o: any) => o.clave === 'lectura').conteo, 0);
    assert.equal(q1.opciones.find((o: any) => o.clave === 'practica').conteo, 1);

    // Pregunta 2: opcion_multiple -> 3 encuestados, 5 selecciones totales (claridad: 2, ejemplos: 2, ritmo: 1)
    const q2 = full.body.preguntas.find((q: any) => q.clave === 'mejoras_buscadas');
    assert.equal(q2.total_encuestados, 3);
    assert.equal(q2.total_selecciones, 5);
    const claridad = q2.opciones.find((o: any) => o.clave === 'claridad');
    assert.equal(claridad.conteo, 2);
    assert.equal(claridad.porcentaje_sobre_encuestados, 66.67);
    assert.equal(claridad.porcentaje_sobre_selecciones, 40);

    // Pregunta 3: escala -> [5, 4, 3] => promedio 4, min 3, max 5, 5 puntos en distribucion
    const q3 = full.body.preguntas.find((q: any) => q.clave === 'nivel_satisfaccion');
    assert.equal(q3.total_respuestas, 3);
    assert.equal(q3.promedio, 4);
    assert.equal(q3.minimo, 3);
    assert.equal(q3.maximo, 5);
    assert.equal(q3.distribucion.length, 5);
    assert.equal(q3.distribucion.find((d: any) => d.valor === 4).conteo, 1);
    assert.equal(q3.distribucion.find((d: any) => d.valor === 4).porcentaje, 33.33);

    // Pregunta 4: texto_libre -> 2 comentarios reales
    const q4 = full.body.preguntas.find((q: any) => q.clave === 'comentarios');
    assert.equal(q4.total_respuestas, 2);
    assert.equal(q4.respuestas.length, 2);

    // Filtro por fecha (solo 2026-11-19 -> 2 envios: escala [4, 3] => promedio 3.5) + filtro por tipo=escala
    const filtered = await reqJson(
      `/api/encuestas-analiticas/${createdSurveyId}/reporte?desde=2026-11-19&hasta=2026-11-19&tipo=escala`,
      { token: adminToken }
    );
    assert.equal(filtered.status, 200);
    assert.equal(filtered.body.resumen.total_envios, 2);
    assert.equal(filtered.body.preguntas.length, 1);
    assert.equal(filtered.body.preguntas[0].tipo, 'escala');
    assert.equal(filtered.body.preguntas[0].total_respuestas, 2);
    assert.equal(filtered.body.preguntas[0].promedio, 3.5);
  });

  it('resuelve condiciones de carrera ante envíos simultáneos y bloquea duplicados a nivel de base de datos', async () => {
    const beforeState = await reqJson(`/api/encuestas-analiticas/${createdSurveyId}`, {
      token: adminToken,
    });
    assert.equal(beforeState.status, 200);
    assert.equal(beforeState.body.encuesta.mi_participacion.ya_respondio, false);

    // Simular 4 peticiones simultáneas del mismo usuario (adminId aún no respondió esta encuesta)
    const concurrentRequests = Array.from({ length: 4 }, (_, idx) =>
      reqJson(`/api/encuestas-analiticas/${createdSurveyId}/respuestas`, {
        method: 'POST',
        token: adminToken,
        body: {
          respuestas: [
            { clave_pregunta: 'modalidad_preferida', opcion_clave: idx % 2 === 0 ? 'video' : 'lectura' },
            { clave_pregunta: 'mejoras_buscadas', opciones_clave: ['claridad'] },
            { clave_pregunta: 'nivel_satisfaccion', valor_numerico: 5 },
          ],
        },
      })
    );

    const results = await Promise.all(concurrentRequests);
    const createdCount = results.filter((r) => r.status === 201).length;
    const conflictResults = results.filter((r) => r.status === 409);

    assert.equal(createdCount, 1);
    assert.equal(conflictResults.length, 3);
    for (const conflict of conflictResults) {
      assert.equal(conflict.body.code, 'ENCUESTA_YA_RESPONDIDA');
      assert.ok(conflict.body.enviado_en_utc);
    }

    const afterState = await reqJson(`/api/encuestas-analiticas/${createdSurveyId}`, {
      token: adminToken,
    });
    assert.equal(afterState.body.encuesta.mi_participacion.ya_respondio, true);
    assert.ok(afterState.body.encuesta.mi_participacion.enviado_en_utc);

    // Intento directo de salto de API contra la tabla en BD también falla por UNIQUE(id_encuesta_def, id_usuario)
    assert.throws(() => {
      db.prepare(
        `INSERT INTO encuesta_envio (id_encuesta_def, id_usuario, enviado_en_utc, utc_date)
         VALUES (?, ?, '2026-11-19T12:00:00.000Z', '2026-11-19')`
      ).run(createdSurveyId, adminId);
    }, /UNIQUE constraint failed/);
  });

  it('incluye estado ya_respondio en listado, respuestas propias en detalle y participantes en reporte', async () => {
    const listRes = await reqJson('/api/encuestas-analiticas', { token: student1Token });
    assert.equal(listRes.status, 200);
    const item = listRes.body.encuestas.find((e: any) => e.id_encuesta_def === createdSurveyId);
    assert.ok(item);
    assert.equal(item.ya_respondio, true);
    assert.ok(item.enviado_en_utc);

    const detailRes = await reqJson(`/api/encuestas-analiticas/${createdSurveyId}`, {
      token: student1Token,
    });
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.body.encuesta.mi_participacion.ya_respondio, true);
    assert.ok(Array.isArray(detailRes.body.encuesta.mi_participacion.respuestas));
    assert.equal(detailRes.body.encuesta.mi_participacion.respuestas.length, 4);

    const reportRes = await reqJson(`/api/encuestas-analiticas/${createdSurveyId}/reporte`, {
      token: adminToken,
    });
    assert.equal(reportRes.status, 200);
    assert.ok(Array.isArray(reportRes.body.participantes));
    assert.equal(reportRes.body.participantes.length, 4);
    const est1Participant = reportRes.body.participantes.find(
      (p: any) => p.id_usuario === student1Id
    );
    assert.ok(est1Participant);
    assert.equal(est1Participant.respuestas.length, 4);
  });

  it('permite a administradores editar, activar/desactivar y eliminar encuestas con protección de rol e integridad', async () => {
    // Crear una encuesta nueva sin respuestas para probar edición libre, toggle y eliminación
    const tempCode = `enc-crud-${Date.now()}`;
    const createRes = await reqJson('/api/encuestas-analiticas', {
      method: 'POST',
      token: adminToken,
      body: {
        codigo: tempCode,
        titulo: 'Encuesta temporal',
        descripcion: 'Inicial',
        activa: true,
        preguntas: [
          {
            clave: 'p1',
            enunciado: 'Pregunta 1',
            tipo: 'escala',
            obligatoria: true,
            escala_min: 1,
            escala_max: 5,
          },
        ],
      },
    });
    assert.equal(createRes.status, 201);
    const tempId = createRes.body.encuesta.id_encuesta_def;

    // Estudiante no puede editar, cambiar estado ni eliminar
    const forbiddenEdit = await reqJson(`/api/encuestas-analiticas/${tempId}`, {
      method: 'PUT',
      token: student1Token,
      body: {
        codigo: tempCode,
        titulo: 'Hack',
        preguntas: [{ clave: 'p1', enunciado: 'X', tipo: 'texto_libre', obligatoria: true }],
      },
    });
    assert.equal(forbiddenEdit.status, 403);

    const forbiddenToggle = await reqJson(`/api/encuestas-analiticas/${tempId}/estado`, {
      method: 'PATCH',
      token: student1Token,
      body: { activa: false },
    });
    assert.equal(forbiddenToggle.status, 403);

    const forbiddenDelete = await reqJson(`/api/encuestas-analiticas/${tempId}`, {
      method: 'DELETE',
      token: student1Token,
    });
    assert.equal(forbiddenDelete.status, 403);

    // Edición libre cuando no hay respuestas (cambia pregunta a texto_libre y agrega otra)
    const editEmptyRes = await reqJson(`/api/encuestas-analiticas/${tempId}`, {
      method: 'PUT',
      token: adminToken,
      body: {
        codigo: tempCode,
        titulo: 'Encuesta editada',
        descripcion: 'Actualizada',
        activa: true,
        preguntas: [
          { clave: 'p_texto', enunciado: 'Tu comentario', tipo: 'texto_libre', obligatoria: true },
          { clave: 'p_escala', enunciado: 'Calificación', tipo: 'escala', obligatoria: true },
        ],
      },
    });
    assert.equal(editEmptyRes.status, 200);
    assert.equal(editEmptyRes.body.encuesta.titulo, 'Encuesta editada');
    assert.equal(editEmptyRes.body.encuesta.preguntas.length, 2);

    // Desactivar bloquea envíos
    const deactivateRes = await reqJson(`/api/encuestas-analiticas/${tempId}/estado`, {
      method: 'PATCH',
      token: adminToken,
      body: { activa: false },
    });
    assert.equal(deactivateRes.status, 200);
    assert.equal(deactivateRes.body.encuesta.activa, false);

    const closedSubmit = await reqJson(`/api/encuestas-analiticas/${tempId}/respuestas`, {
      method: 'POST',
      token: student1Token,
      body: {
        respuestas: [
          { clave_pregunta: 'p_texto', valor_texto: 'Hola' },
          { clave_pregunta: 'p_escala', valor_numerico: 5 },
        ],
      },
    });
    assert.equal(closedSubmit.status, 409);

    // Reactivar permite enviar
    const reactivateRes = await reqJson(`/api/encuestas-analiticas/${tempId}/estado`, {
      method: 'PATCH',
      token: adminToken,
      body: { activa: true },
    });
    assert.equal(reactivateRes.status, 200);
    assert.equal(reactivateRes.body.encuesta.activa, true);

    const openSubmit = await reqJson(`/api/encuestas-analiticas/${tempId}/respuestas`, {
      method: 'POST',
      token: student1Token,
      body: {
        respuestas: [
          { clave_pregunta: 'p_texto', valor_texto: 'Excelente' },
          { clave_pregunta: 'p_escala', valor_numerico: 5 },
        ],
      },
    });
    assert.equal(openSubmit.status, 201);

    // Con respuestas registradas, protege eliminación de pregunta respondida (409) pero permite reordenar/renombrar
    const blockedDeleteQ = await reqJson(`/api/encuestas-analiticas/${tempId}`, {
      method: 'PUT',
      token: adminToken,
      body: {
        codigo: tempCode,
        titulo: 'Encuesta editada',
        activa: true,
        preguntas: [
          { clave: 'p_escala', enunciado: 'Calificación', tipo: 'escala', obligatoria: true },
        ],
      },
    });
    assert.equal(blockedDeleteQ.status, 409);

    const safeReorderEdit = await reqJson(`/api/encuestas-analiticas/${tempId}`, {
      method: 'PUT',
      token: adminToken,
      body: {
        codigo: tempCode,
        titulo: 'Encuesta editada con respuestas',
        activa: true,
        preguntas: [
          { clave: 'p_escala', enunciado: 'Calificación general', tipo: 'escala', obligatoria: true },
          { clave: 'p_texto', enunciado: 'Tu comentario final', tipo: 'texto_libre', obligatoria: false },
        ],
      },
    });
    assert.equal(safeReorderEdit.status, 200);
    assert.equal(safeReorderEdit.body.encuesta.preguntas[0].clave, 'p_escala');

    // Eliminar encuesta borra en cascada
    const deleteRes = await reqJson(`/api/encuestas-analiticas/${tempId}`, {
      method: 'DELETE',
      token: adminToken,
    });
    assert.equal(deleteRes.status, 200);

    const afterDelete = await reqJson(`/api/encuestas-analiticas/${tempId}`, {
      token: adminToken,
    });
    assert.equal(afterDelete.status, 404);
  });
});
