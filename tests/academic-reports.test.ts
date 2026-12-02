import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import express from 'express';
import { attachAuth, issueSessionTokens } from '../server/auth.ts';
import { db, initDatabase } from '../server/db.ts';
import { apiRouter } from '../server/routes.ts';
import type { PrivateStudentReport, TeacherAcademicReport } from '../server/academicReports.ts';

let server: http.Server;
let baseUrl = '';

const stamp = Date.now();
const estDropEmail = `rep.drop.${stamp}@aba.edu.co`;
const estPeerEmail = `rep.peer.${stamp}@aba.edu.co`;
const profEmail = `rep.prof.${stamp}@aba.edu.co`;

let dropUserId = 0;
let dropEstId = 0;
let peerUserId = 0;
let peerEstId = 0;
let profUserId = 0;

let tokenStudent = '';
let tokenProf = '';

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

describe('Reportes pedagógicos docentes y reporte individual privado', () => {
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

    const regDrop = await requestJson('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        nombre: 'Valeria',
        apellido: 'CaidaTest',
        email: estDropEmail,
        password: 'Password123!',
        id_grado: 1,
      }),
    });
    assert.equal(regDrop.status, 201);
    const dropUser = regDrop.body.user as { id_usuario: number; id_estudiante: number };
    dropUserId = dropUser.id_usuario;
    dropEstId = dropUser.id_estudiante;
    tokenStudent = String(regDrop.body.token);

    const regPeer = await requestJson('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        nombre: 'SecretoCompanero',
        apellido: 'PrivadoPeer',
        email: estPeerEmail,
        password: 'Password123!',
        id_grado: 1,
      }),
    });
    assert.equal(regPeer.status, 201);
    const peerUser = regPeer.body.user as { id_usuario: number; id_estudiante: number };
    peerUserId = peerUser.id_usuario;
    peerEstId = peerUser.id_estudiante;

    // Insertar evaluaciones cronológicas en caída sostenida para Valeria: 4.80 -> 3.40 -> 2.20
    const evalRows = db
      .prepare('SELECT id_evaluacion FROM evaluacion ORDER BY id_evaluacion ASC LIMIT 3')
      .all() as Array<{ id_evaluacion: number }>;
    assert.ok(evalRows.length >= 1);

    const insScore = db.prepare(
      'INSERT INTO puntaje (id_usuario, id_estudiante, id_evaluacion, calificacion, fecha_realizacion) VALUES (?, ?, ?, ?, ?)'
    );
    insScore.run(dropUserId, dropEstId, evalRows[0].id_evaluacion, 4.8, '2026-11-01');
    insScore.run(
      dropUserId,
      dropEstId,
      evalRows[Math.min(1, evalRows.length - 1)].id_evaluacion,
      3.4,
      '2026-11-05'
    );
    insScore.run(
      dropUserId,
      dropEstId,
      evalRows[Math.min(2, evalRows.length - 1)].id_evaluacion,
      2.2,
      '2026-11-10'
    );

    // Nota alta para el compañero (no debe filtrarse nunca en la ficha privada de Valeria)
    insScore.run(peerUserId, peerEstId, evalRows[0].id_evaluacion, 5.0, '2026-11-10');

    // Crear docente de prueba
    const pRes = db
      .prepare('INSERT INTO usuario (nombre, apellido, email, password_hash, id_rol) VALUES (?, ?, ?, ?, ?)')
      .run('Docente', 'ReportesTest', profEmail, 'hash_placeholder', 2);
    profUserId = Number(pRes.lastInsertRowid);
    db.prepare('INSERT INTO profesor (id_usuario, id_grado, especialidad) VALUES (?, ?, ?)').run(
      profUserId,
      1,
      'Matemáticas'
    );
    tokenProf = issueSessionTokens({
      idUsuario: profUserId,
      sessionVersion: 1,
      persistent: false,
    }).accessToken;
  });

  after(async () => {
    for (const uid of [dropUserId, peerUserId, profUserId]) {
      if (uid > 0) {
        db.prepare('DELETE FROM puntaje WHERE id_usuario = ?').run(uid);
        db.prepare('DELETE FROM usuario WHERE id_usuario = ?').run(uid);
      }
    }
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  it('restringe los reportes pedagógicos a docentes y administradores (403 para estudiantes)', async () => {
    const r1 = await requestJson('/api/profesor/reportes', { bearerToken: tokenStudent });
    assert.equal(r1.status, 403);

    const r2 = await requestJson(`/api/profesor/reportes/estudiante/${dropEstId}`, {
      bearerToken: tokenStudent,
    });
    assert.equal(r2.status, 403);
  });

  it('calcula comparativas, competencias, alertas de caída sostenida y criterios transparentes', async () => {
    const res = await requestJson('/api/profesor/reportes?id_grado=1', {
      bearerToken: tokenProf,
    });
    assert.equal(res.status, 200);
    const report = res.body as unknown as TeacherAcademicReport;

    assert.ok(report.criterios.datos_disponibles.length > 0);
    assert.ok(report.criterios.datos_no_registrados.length > 0);
    assert.ok(report.comparativa_grados.length > 0);
    assert.ok(report.competencias_saberes.length > 0);
    assert.ok(report.saberes_intereses.ranking.length > 0);
    assert.ok(
      report.saberes_intereses.ranking[0].total_selecciones >=
        report.saberes_intereses.ranking[report.saberes_intereses.ranking.length - 1]
          .total_selecciones
    );
    assert.ok(['alto', 'medio', 'bajo'].includes(report.saberes_intereses.nivel_confianza));

    const valeria = report.estudiantes.find((e) => e.id_estudiante === dropEstId);
    assert.ok(valeria, 'Valeria debe aparecer en el reporte del grado 1');
    assert.equal(valeria.caida_sostenida, true);
    assert.equal(valeria.tendencia, 'descenso');
    assert.ok(valeria.delta_tendencia < -0.3);

    const alertDrop = report.alertas.find(
      (a) => a.tipo === 'caida_sostenida' && a.id_estudiante === dropEstId
    );
    assert.ok(alertDrop, 'Debe generarse alerta temprana por caída sostenida');
  });

  it('genera un reporte individual privado sin exponer datos ni nombres de otros estudiantes', async () => {
    const res = await requestJson(`/api/profesor/reportes/estudiante/${dropEstId}`, {
      bearerToken: tokenProf,
    });
    assert.equal(res.status, 200);
    const priv = res.body as unknown as PrivateStudentReport;

    assert.equal(priv.estudiante.id_estudiante, dropEstId);
    assert.equal(priv.estudiante.nombre_completo, 'Valeria CaidaTest');
    assert.equal(priv.evolucion_temporal.length, 3);
    assert.equal(priv.resumen.caida_sostenida, true);
    assert.ok(priv.recomendaciones.length >= 1);

    // Garantía estricta de privacidad: ningún identificador o nombre de otro estudiante aparece en la respuesta
    const serialized = JSON.stringify(priv);
    assert.equal(serialized.includes('SecretoCompanero'), false);
    assert.equal(serialized.includes('PrivadoPeer'), false);
    assert.equal(serialized.includes(estPeerEmail), false);
    assert.equal(serialized.includes(`EST-2026-${String(peerUserId).padStart(3, '0')}`), false);
  });
});
