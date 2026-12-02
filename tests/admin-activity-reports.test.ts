import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import express from 'express';
import { attachAuth, issueSessionTokens } from '../server/auth.ts';
import { db, initDatabase } from '../server/db.ts';
import { apiRouter } from '../server/routes.ts';
import type { AdminActivityReportPayload } from '../server/adminActivityReports.ts';

let server: http.Server;
let baseUrl = '';

const stamp = Date.now();
const adminEmail = `adm.rep.${stamp}@aba.edu.co`;
const activeEstEmail = `act.est.${stamp}@aba.edu.co`;
const dormantEstEmail = `dorm.est.${stamp}@aba.edu.co`;

let adminUserId = 0;
let activeUserId = 0;
let activeEstId = 0;
let dormantUserId = 0;

let tokenAdmin = '';
let tokenStudent = '';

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

describe('Reportes de actividad y uso de plataforma para Administrador', () => {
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

    // 1. Crear estudiante activo con sesiones y eventos funcionales reales
    const regActive = await requestJson('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        nombre: 'Mateo',
        apellido: 'ActivoAnalytics',
        email: activeEstEmail,
        password: 'Password123!',
        id_grado: 2,
      }),
    });
    assert.equal(regActive.status, 201);
    const activeUser = regActive.body.user as { id_usuario: number; id_estudiante: number };
    activeUserId = activeUser.id_usuario;
    activeEstId = activeUser.id_estudiante;
    tokenStudent = String(regActive.body.token);

    // 2. Crear estudiante sin actividad (inactivo)
    const regDormant = await requestJson('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        nombre: 'Laura',
        apellido: 'InactivaAnalytics',
        email: dormantEstEmail,
        password: 'Password123!',
        id_grado: 2,
      }),
    });
    assert.equal(regDormant.status, 201);
    const dormantUser = regDormant.body.user as { id_usuario: number };
    dormantUserId = dormantUser.id_usuario;

    // 3. Crear Administrador para consultar el endpoint
    const regAdm = await requestJson('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        nombre: 'Admin',
        apellido: 'Analitica',
        email: adminEmail,
        password: 'Password123!',
        id_grado: 1,
      }),
    });
    assert.equal(regAdm.status, 201);
    const admUser = regAdm.body.user as { id_usuario: number };
    adminUserId = admUser.id_usuario;
    db.prepare('DELETE FROM estudiante WHERE id_usuario = ?').run(adminUserId);
    db.prepare('UPDATE usuario SET id_rol = 1 WHERE id_usuario = ?').run(adminUserId);
    db.prepare(
      "INSERT OR IGNORE INTO administrador (id_usuario, nivel_acceso) VALUES (?, 'SuperAdmin')"
    ).run(adminUserId);
    tokenAdmin = issueSessionTokens({
      idUsuario: adminUserId,
      sessionVersion: 1,
      persistent: false,
    }).accessToken;

    // 4. Sembrar sesiones de actividad y eventos funcionales recientes para Mateo
    const today = new Date().toISOString().slice(0, 10);
    const nowMs = Date.now();
    db.prepare(
      `INSERT INTO sesion_actividad
       (id_usuario, session_key, fecha_dia, inicio_ms, fin_ms, duracion_activa_ms, pausas_ms, estado, ultimo_latido_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'finalizada', ?)`
    ).run(
      activeUserId,
      `adm-rep-ses-1-${stamp}`,
      today,
      nowMs - 2_400_000,
      nowMs - 600_000,
      1_500_000, // 25 min activos
      300_000, // 5 min pausados
      nowMs - 600_000
    );

    db.prepare(
      'INSERT INTO puntaje (id_usuario, id_estudiante, id_evaluacion, calificacion, fecha_realizacion) VALUES (?, ?, 1, 4.5, ?)'
    ).run(activeUserId, activeEstId, today);

    db.prepare(
      `INSERT INTO movimiento_puntos
       (id_usuario, tipo, fuente, referencia_id, clave_unica, puntos_base, puntos_adicionales, total_puntos, descripcion, fecha_movimiento)
       VALUES (?, 'ganado', 'video', 1, ?, 30, 10, 40, 'Video completado test', ?)`
    ).run(activeUserId, `adm-rep-vid-${stamp}`, `${today} 10:00:00`);
  });

  after(async () => {
    if (activeUserId) {
      db.prepare('DELETE FROM sesion_actividad WHERE id_usuario = ?').run(activeUserId);
      db.prepare('DELETE FROM puntaje WHERE id_usuario = ?').run(activeUserId);
      db.prepare('DELETE FROM movimiento_puntos WHERE id_usuario = ?').run(activeUserId);
      db.prepare('DELETE FROM usuario WHERE id_usuario = ?').run(activeUserId);
    }
    if (dormantUserId) {
      db.prepare('DELETE FROM usuario WHERE id_usuario = ?').run(dormantUserId);
    }
    if (adminUserId) {
      db.prepare('DELETE FROM administrador WHERE id_usuario = ?').run(adminUserId);
      db.prepare('DELETE FROM usuario WHERE id_usuario = ?').run(adminUserId);
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('bloquea acceso sin autenticación (401) y a roles no administradores (403)', async () => {
    const unauth = await requestJson('/api/admin/reportes-actividad');
    assert.equal(unauth.status, 401);

    const asStudent = await requestJson('/api/admin/reportes-actividad', {
      bearerToken: tokenStudent,
    });
    assert.equal(asStudent.status, 403);
  });

  it('calcula métricas de adopción, funcionalidades, Pareto, patrones temporales y cuentas inactivas', async () => {
    const res = await requestJson('/api/admin/reportes-actividad?periodo=30d&granularidad=semanal&id_grado=2', {
      bearerToken: tokenAdmin,
    });
    assert.equal(res.status, 200);
    const report = res.body as unknown as AdminActivityReportPayload;

    assert.equal(report.parametros.periodo, '30d');
    assert.equal(report.parametros.granularidad, 'semanal');
    assert.equal(report.parametros.id_grado, 2);

    // En grado 2 están Mateo (activo + valor), Laura (inactiva) + usuarios base
    assert.ok(report.resumen_adopcion.usuarios_registrados >= 2);
    assert.ok(report.resumen_adopcion.usuarios_activos_periodo >= 1);
    assert.ok(report.resumen_adopcion.usuarios_con_valor >= 1);
    assert.ok(report.resumen_adopcion.usuarios_inactivos >= 1);
    assert.ok(report.resumen_adopcion.tiempo_activo_total_min >= 25);
    assert.ok(report.resumen_adopcion.total_eventos_funcionales >= 2);

    // Módulos deben reflejar evaluaciones y videos con adopcion real
    const evalMod = report.uso_funcionalidades.find((m) => m.clave_modulo === 'evaluaciones');
    const videoMod = report.uso_funcionalidades.find((m) => m.clave_modulo === 'videos');
    assert.ok(evalMod && evalMod.eventos_totales >= 1);
    assert.ok(videoMod && videoMod.eventos_totales >= 1);

    // Serie semanal debe contener al menos 1 corte con datos
    assert.ok(report.serie_temporal.length >= 1);

    // Patrones temporales completos (7 días y 4 franjas)
    assert.equal(report.patrones_temporales.por_dia_semana.length, 7);
    assert.equal(report.patrones_temporales.por_franja_horaria.length, 4);
    assert.ok(report.patrones_temporales.dia_pico !== null);
    assert.ok(report.patrones_temporales.franja_pico !== null);

    // Concentración y supuestos
    assert.ok(report.concentracion.indice_pareto_top20_tiempo_pct > 0);
    assert.ok(report.criterios_y_errores_comunes.supuestos_plataforma.length >= 3);
    assert.ok(report.criterios_y_errores_comunes.errores_interpretacion.length >= 3);
  });

  it('filtra correctamente cuentas inactivas mediante estado_actividad=inactivo', async () => {
    const res = await requestJson(
      '/api/admin/reportes-actividad?periodo=30d&id_grado=2&estado_actividad=inactivo',
      { bearerToken: tokenAdmin }
    );
    assert.equal(res.status, 200);
    const report = res.body as unknown as AdminActivityReportPayload;
    const dormantFound = report.usuarios_detalle.some((u) => u.id_usuario === dormantUserId);
    const activeFound = report.usuarios_detalle.some((u) => u.id_usuario === activeUserId);
    assert.equal(dormantFound, true);
    assert.equal(activeFound, false);
  });
});
