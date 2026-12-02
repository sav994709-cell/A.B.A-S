import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import express from 'express';
import { attachAuth, issueSessionTokens } from '../server/auth.ts';
import { db, initDatabase } from '../server/db.ts';
import { clearDevOutbox, getDevOutbox } from '../server/mailer.ts';
import { resetErrorReportRateLimitForTest } from '../server/errorReports.ts';
import { apiRouter } from '../server/routes.ts';

let server: http.Server;
let baseUrl = '';

const stamp = Date.now();
const adminEmail = `err.adm.${stamp}@aba.edu.co`;
const estEmail = `err.est.${stamp}@aba.edu.co`;

let adminUserId = 0;
let estUserId = 0;
let tokenAdmin = '';
let tokenEst = '';
const createdReportIds: number[] = [];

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

describe('Sistema de Reportes de Errores y Notificaciones a Administradores', () => {
  before(async () => {
    process.env.NODE_ENV = 'test';
    initDatabase();
    clearDevOutbox();
    resetErrorReportRateLimitForTest();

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

    const regEst = await requestJson('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        nombre: 'Valeria',
        apellido: 'Reportes',
        email: estEmail,
        password: 'Password123!',
        id_grado: 1,
      }),
    });
    assert.equal(regEst.status, 201);
    estUserId = (regEst.body.user as { id_usuario: number }).id_usuario;
    tokenEst = String(regEst.body.token);

    const regAdm = await requestJson('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        nombre: 'Carlos',
        apellido: 'AdminErr',
        email: adminEmail,
        password: 'Password123!',
        id_grado: 1,
      }),
    });
    assert.equal(regAdm.status, 201);
    adminUserId = (regAdm.body.user as { id_usuario: number }).id_usuario;
    db.prepare('DELETE FROM estudiante WHERE id_usuario = ?').run(adminUserId);
    db.prepare('UPDATE usuario SET id_rol = 1 WHERE id_usuario = ?').run(adminUserId);
    db.prepare("INSERT OR IGNORE INTO administrador (id_usuario, nivel_acceso) VALUES (?, 'SuperAdmin')").run(
      adminUserId
    );
    tokenAdmin = issueSessionTokens({
      idUsuario: adminUserId,
      sessionVersion: 1,
      persistent: false,
    }).accessToken;
  });

  after(async () => {
    for (const id of createdReportIds) {
      db.prepare('DELETE FROM error_report WHERE id_reporte = ?').run(id);
    }
    if (estUserId) db.prepare('DELETE FROM usuario WHERE id_usuario = ?').run(estUserId);
    if (adminUserId) db.prepare('DELETE FROM usuario WHERE id_usuario = ?').run(adminUserId);
    clearDevOutbox();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('permite reportes de usuario, sanitiza secretos/PII y notifica a los administradores', async () => {
    clearDevOutbox();
    const res = await requestJson('/api/error-reports', {
      method: 'POST',
      bearerToken: tokenEst,
      body: JSON.stringify({
        origen: 'usuario',
        gravedad: 'alta',
        descripcion_usuario: `No pude abrir el video_${stamp} cuando usaba Bearer secrettoken12345 y password=miclave y correo prueba@dominio.com`,
        pantalla: 'Reproductor de videos',
        accion_en_curso: 'Reproduciendo video 5',
        contexto_tecnico: {
          navegador: 'Chrome 130',
          dispositivo: 'Móvil',
          app_version: '2.4.0',
          password: 'NO_GUARDAR_ESTO',
          token: 'NO_GUARDAR_TAMPOCO',
          url_debug: 'https://aba.edu.co/reset?reset_token=abcdef12345',
        },
      }),
    });

    assert.equal(res.status, 201);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.notified, true);
    const idReporte = Number(res.body.id_reporte);
    createdReportIds.push(idReporte);

    const listRes = await requestJson(`/api/admin/error-reports?q=${encodeURIComponent(`video_${stamp}`)}`, {
      bearerToken: tokenAdmin,
    });
    assert.equal(listRes.status, 200);
    const reports = listRes.body.reports as Array<Record<string, unknown>>;
    assert.equal(reports.length, 1);

    const report = reports[0];
    assert.equal(report.origen, 'usuario');
    assert.equal(report.gravedad, 'alta');
    assert.equal(report.estado, 'nuevo');
    assert.equal(report.ultimo_reportante_nombre, 'Valeria R.');

    // Privacidad: sin contraseñas, tokens ni correos expuestos
    const desc = String(report.descripcion_usuario);
    assert.equal(desc.includes('secrettoken12345'), false);
    assert.equal(desc.includes('miclave'), false);
    assert.equal(desc.includes('prueba@dominio.com'), false);
    assert.ok(desc.includes('[REDACTADO]'));

    const tech = report.contexto_tecnico as Record<string, unknown>;
    assert.equal('password' in tech, false);
    assert.equal('token' in tech, false);
    assert.equal(String(tech.url_debug).includes('abcdef12345'), false);

    // Notificación in-app para el admin
    const notifRes = await requestJson('/api/admin/error-notifications', {
      bearerToken: tokenAdmin,
    });
    assert.equal(notifRes.status, 200);
    const notifs = notifRes.body.notifications as Array<{ id_reporte: number; leida: boolean }>;
    assert.ok(notifs.some((n) => n.id_reporte === idReporte && n.leida === false));

    // Notificación por correo en outbox de desarrollo
    assert.ok(getDevOutbox().some((m) => m.kind === 'error_alert' && m.reportId === idReporte));
  });

  it('agrupa errores repetidos del sistema en un solo registro y evita saturar de notificaciones', async () => {
    const uniqueMsg = `Cannot read properties of undefined (reading 'titulo_${stamp}')`;
    let reportId = 0;

    for (let i = 1; i <= 5; i++) {
      const res = await requestJson('/api/error-reports', {
        method: 'POST',
        bearerToken: tokenEst,
        body: JSON.stringify({
          origen: 'sistema',
          tipo_error: 'runtime_js',
          gravedad: 'alta',
          mensaje_error: uniqueMsg,
          pantalla: 'Saberes de aprendizaje',
          contexto_tecnico: {
            navegador: 'Firefox 132',
            dispositivo: 'Escritorio',
          },
        }),
      });
      if (i === 1) {
        assert.equal(res.status, 201);
        assert.equal(res.body.grouped, false);
        assert.equal(res.body.notified, true);
        reportId = Number(res.body.id_reporte);
        createdReportIds.push(reportId);
      } else {
        assert.equal(res.status, 200);
        assert.equal(res.body.grouped, true);
        assert.equal(res.body.notified, false);
        assert.equal(Number(res.body.id_reporte), reportId);
      }
    }

    const row = db
      .prepare('SELECT ocurrencias_count FROM error_report WHERE id_reporte = ?')
      .get(reportId) as { ocurrencias_count: number };
    assert.equal(row.ocurrencias_count, 5);

    const notifCount = db
      .prepare('SELECT COUNT(*) as total FROM admin_error_notification WHERE id_reporte = ? AND id_admin_usuario = ?')
      .get(reportId, adminUserId) as { total: number };
    assert.equal(notifCount.total, 1);
  });

  it('permite filtrar, cambiar estado (en revisión / resuelto), reabrir si recurre y restringe acceso a estudiantes', async () => {
    const createRes = await requestJson('/api/error-reports', {
      method: 'POST',
      bearerToken: tokenEst,
      body: JSON.stringify({
        origen: 'sistema',
        tipo_error: 'api_5xx',
        gravedad: 'critica',
        mensaje_error: `Timeout en servicio_${stamp}`,
        pantalla: 'Evaluación ABC',
      }),
    });
    const reportId = Number(createRes.body.id_reporte);
    createdReportIds.push(reportId);

    // Estudiante no puede consultar ni modificar el panel admin
    const forbiddenList = await requestJson('/api/admin/error-reports', {
      bearerToken: tokenEst,
    });
    assert.equal(forbiddenList.status, 403);

    const forbiddenPatch = await requestJson(`/api/admin/error-reports/${reportId}/status`, {
      method: 'PATCH',
      bearerToken: tokenEst,
      body: JSON.stringify({ estado: 'resuelto' }),
    });
    assert.equal(forbiddenPatch.status, 403);

    // Admin marca como en_revision y luego resuelto
    const reviewRes = await requestJson(`/api/admin/error-reports/${reportId}/status`, {
      method: 'PATCH',
      bearerToken: tokenAdmin,
      body: JSON.stringify({ estado: 'en_revision', nota_resolucion: 'Revisando timeout' }),
    });
    assert.equal(reviewRes.status, 200);
    assert.equal((reviewRes.body.report as { estado: string }).estado, 'en_revision');

    const resolveRes = await requestJson(`/api/admin/error-reports/${reportId}/status`, {
      method: 'PATCH',
      bearerToken: tokenAdmin,
      body: JSON.stringify({ estado: 'resuelto', nota_resolucion: 'Ajustado límite de espera' }),
    });
    assert.equal(resolveRes.status, 200);
    assert.equal((resolveRes.body.report as { estado: string }).estado, 'resuelto');

    // Filtro por estado=resuelto y gravedad=critica
    const filtered = await requestJson(
      `/api/admin/error-reports?estado=resuelto&gravedad=critica&q=${encodeURIComponent(`servicio_${stamp}`)}`,
      { bearerToken: tokenAdmin }
    );
    assert.equal(filtered.status, 200);
    assert.equal((filtered.body.reports as unknown[]).length, 1);

    // Si vuelve a ocurrir tras resolverse, se reabre a 'nuevo' y genera nueva notificación
    const reopenRes = await requestJson('/api/error-reports', {
      method: 'POST',
      bearerToken: tokenEst,
      body: JSON.stringify({
        origen: 'sistema',
        tipo_error: 'api_5xx',
        gravedad: 'critica',
        mensaje_error: `Timeout en servicio_${stamp}`,
        pantalla: 'Evaluación ABC',
      }),
    });
    assert.equal(reopenRes.status, 200);
    assert.equal(reopenRes.body.grouped, true);
    assert.equal(reopenRes.body.notified, true);
    assert.equal(reopenRes.body.estado, 'nuevo');

    // Marcar notificaciones del admin como leídas
    const readRes = await requestJson('/api/admin/error-notifications/read', {
      method: 'POST',
      bearerToken: tokenAdmin,
      body: JSON.stringify({}),
    });
    assert.equal(readRes.status, 200);

    const afterRead = await requestJson('/api/admin/error-notifications', {
      bearerToken: tokenAdmin,
    });
    assert.equal(afterRead.body.unread_count, 0);
  });
});
