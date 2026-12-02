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
let userAId = 0;
let userBId = 0;
let tokenA = '';
let tokenB = '';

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
  const uA = db
    .prepare(
      `INSERT INTO usuario (nombre, apellido, email, password_hash, id_rol, session_version)
       VALUES ('VisA', 'Test', ?, 'hash', 3, 1)`
    )
    .run(`vis.a.${suffix}@aba.edu.co`);
  userAId = Number(uA.lastInsertRowid);

  const uB = db
    .prepare(
      `INSERT INTO usuario (nombre, apellido, email, password_hash, id_rol, session_version)
       VALUES ('VisB', 'Test', ?, 'hash', 3, 1)`
    )
    .run(`vis.b.${suffix}@aba.edu.co`);
  userBId = Number(uB.lastInsertRowid);

  tokenA = issueSessionTokens({ idUsuario: userAId, sessionVersion: 1, persistent: false }).accessToken;
  tokenB = issueSessionTokens({ idUsuario: userBId, sessionVersion: 1, persistent: false }).accessToken;

  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      const addr = server.address() as { port: number };
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(async () => {
  db.prepare('DELETE FROM video_visualizacion WHERE id_usuario IN (?, ?)').run(userAId, userBId);
  db.prepare('DELETE FROM movimiento_puntos WHERE id_usuario IN (?, ?)').run(userAId, userBId);
  db.prepare('DELETE FROM usuario WHERE id_usuario IN (?, ?)').run(userAId, userBId);
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('Registro fiable de videos vistos y estadísticas de aprendizaje', () => {
  it('valida autenticación, video existente y formato de fecha/tiempos al capturar visualización', async () => {
    const noAuth = await reqJson('/api/videos/1/visualizacion', { method: 'POST', body: {} });
    assert.equal(noAuth.status, 401);

    const missingVideo = await reqJson('/api/videos/999999/visualizacion', {
      method: 'POST',
      token: tokenA,
      body: { duracion_vista_segundos: 30 },
    });
    assert.equal(missingVideo.status, 404);

    const badDate = await reqJson('/api/videos/1/visualizacion', {
      method: 'POST',
      token: tokenA,
      body: { fecha_visualizacion_utc: '2026-11-19 10:00:00' },
    });
    assert.equal(badDate.status, 400);

    const negativeTime = await reqJson('/api/videos/1/visualizacion', {
      method: 'POST',
      token: tokenA,
      body: { duracion_vista_segundos: -10 },
    });
    assert.equal(negativeTime.status, 400);
  });

  it('evita duplicados al recargar o reenviar la misma sesión de reproducción y conserva el progreso máximo', async () => {
    const sid = `vw-reload-${Date.now()}`;
    const first = await reqJson('/api/videos/1/visualizacion', {
      method: 'POST',
      token: tokenA,
      body: {
        session_view_id: sid,
        duracion_vista_segundos: 45,
        posicion_max_segundos: 45,
        fecha_visualizacion_utc: '2026-11-18T14:00:00Z',
      },
    });
    assert.equal(first.status, 201);
    assert.equal(first.body.deduplicado, false);

    // Recarga o reintento con el mismo session_view_id y mayor avance
    const reload = await reqJson('/api/videos/1/visualizacion', {
      method: 'POST',
      token: tokenA,
      body: {
        session_view_id: sid,
        duracion_vista_segundos: 120,
        posicion_max_segundos: 165, // >= 90% de 180s -> completa automáticamente
        fecha_visualizacion_utc: '2026-11-18T14:00:00Z',
      },
    });
    assert.equal(reload.status, 200);
    assert.equal(reload.body.deduplicado, true);
    assert.equal(reload.body.visualizacion.duracion_vista_segundos, 120);
    assert.equal(reload.body.visualizacion.completado, true);

    // Petición repetida accidental sin session_view_id dentro de la ventana de 60s tampoco duplica
    const doubleTap = await reqJson('/api/videos/1/visualizacion', {
      method: 'POST',
      token: tokenA,
      body: {
        duracion_vista_segundos: 120,
        posicion_max_segundos: 165,
      },
    });
    assert.equal(doubleTap.status, 200);
    assert.equal(doubleTap.body.deduplicado, true);

    const rows = db
      .prepare('SELECT COUNT(*) as c FROM video_visualizacion WHERE id_usuario = ? AND id_video = 1')
      .get(userAId) as { c: number };
    assert.equal(rows.c, 1);
  });

  it('agrega correctamente videos vistos, tiempo acumulado, progreso por tema y frecuencia por fecha', async () => {
    // Registrar visualización de un segundo video en otro día y tema (Video #3 -> Saber #3 Colores, 150s)
    const v3 = await reqJson('/api/videos/3/visualizacion', {
      method: 'POST',
      token: tokenA,
      body: {
        session_view_id: `vw-day2-${Date.now()}`,
        duracion_vista_segundos: 60,
        posicion_max_segundos: 60,
        completado: false,
        fecha_visualizacion_utc: '2026-11-19T16:30:00Z',
      },
    });
    assert.equal(v3.status, 201);
    assert.equal(v3.body.visualizacion.completado, false);

    // Repetir el video 1 en una segunda sesión genuinamente distinta el 2026-11-19
    const v1Second = await reqJson('/api/videos/1/visualizacion', {
      method: 'POST',
      token: tokenA,
      body: {
        session_view_id: `vw-rewatch-${Date.now()}`,
        duracion_vista_segundos: 90,
        posicion_max_segundos: 90,
        fecha_visualizacion_utc: '2026-11-19T18:00:00Z',
      },
    });
    assert.equal(v1Second.status, 201);

    const stats = await reqJson('/api/videos/estadisticas/mias', { token: tokenA });
    assert.equal(stats.status, 200);

    // 2 videos únicos (id 1 y id 3), 1 completado (id 1), 3 sesiones totales, 120 + 60 + 90 = 270s, 2 días activos
    assert.equal(stats.body.resumen.videos_unicos_vistos, 2);
    assert.equal(stats.body.resumen.videos_completados, 1);
    assert.equal(stats.body.resumen.total_sesiones_visualizacion, 3);
    assert.equal(stats.body.resumen.tiempo_acumulado_segundos, 270);
    assert.equal(stats.body.resumen.tiempo_acumulado_minutos, 4.5);
    assert.equal(stats.body.resumen.dias_activos, 2);

    const temaConteo = stats.body.progreso_por_tema.find((t: { id_saber: number }) => t.id_saber === 1);
    assert.ok(temaConteo);
    assert.equal(temaConteo.videos_vistos_tema, 1);
    assert.equal(temaConteo.videos_completados_tema, 1);
    assert.equal(temaConteo.progreso_pct, 100);
    assert.equal(temaConteo.tiempo_acumulado_segundos, 210);

    const temaColores = stats.body.progreso_por_tema.find((t: { id_saber: number }) => t.id_saber === 3);
    assert.ok(temaColores);
    assert.equal(temaColores.videos_vistos_tema, 1);
    assert.equal(temaColores.videos_completados_tema, 0);
    assert.equal(temaColores.progreso_pct, 0);

    // Frecuencia diaria: 2026-11-19 debe tener 2 sesiones y 150s; 2026-11-18 debe tener 1 sesión y 120s
    const day19 = stats.body.frecuencia_actividad.find((d: { utc_date: string }) => d.utc_date === '2026-11-19');
    const day18 = stats.body.frecuencia_actividad.find((d: { utc_date: string }) => d.utc_date === '2026-11-18');
    assert.equal(day19.sesiones_visualizacion, 2);
    assert.equal(day19.videos_unicos_dia, 2);
    assert.equal(day19.tiempo_acumulado_segundos, 150);
    assert.equal(day18.sesiones_visualizacion, 1);
    assert.equal(day18.tiempo_acumulado_segundos, 120);

    // Filtro por rango de fechas
    const filtered = await reqJson('/api/videos/estadisticas/mias?desde=2026-11-19&hasta=2026-11-19', {
      token: tokenA,
    });
    assert.equal(filtered.status, 200);
    assert.equal(filtered.body.resumen.total_sesiones_visualizacion, 2);
    assert.equal(filtered.body.resumen.tiempo_acumulado_segundos, 150);
  });

  it('aísla estadísticas por usuario e integra finalización desde /completar', async () => {
    const emptyB = await reqJson('/api/videos/estadisticas/mias', { token: tokenB });
    assert.equal(emptyB.status, 200);
    assert.equal(emptyB.body.resumen.videos_unicos_vistos, 0);
    assert.equal(emptyB.body.resumen.tiempo_acumulado_segundos, 0);

    const completeB = await reqJson('/api/videos/5/completar', {
      method: 'POST',
      token: tokenB,
      body: {
        session_view_id: `vw-complete-${Date.now()}`,
        duracion_vista_segundos: 300,
        posicion_max_segundos: 300,
      },
    });
    assert.equal(completeB.status, 200);

    const statsB = await reqJson('/api/videos/estadisticas/mias', { token: tokenB });
    assert.equal(statsB.body.resumen.videos_unicos_vistos, 1);
    assert.equal(statsB.body.resumen.videos_completados, 1);
    assert.equal(statsB.body.resumen.tiempo_acumulado_segundos, 300);
  });
});
