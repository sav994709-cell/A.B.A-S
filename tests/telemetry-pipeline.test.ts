import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import express from 'express';
import { attachAuth, issueSessionTokens } from '../server/auth.ts';
import { db, initDatabase } from '../server/db.ts';
import { apiRouter } from '../server/routes.ts';
import {
  CURRENT_TELEMETRY_SCHEMA_VERSION,
  enqueueTelemetryEvent,
  flushTelemetryQueue,
  getTelemetryControlReport,
  ingestTelemetryBatchSync,
  normalizeAndValidateTelemetryEvent,
  pseudonymizeActorId,
  resetTelemetryCountersForTest,
} from '../server/telemetry.ts';

let server: http.Server;
let baseUrl = '';

const stamp = Date.now();
const adminEmail = `tel.adm.${stamp}@aba.edu.co`;
const estEmail = `tel.est.${stamp}@aba.edu.co`;

let adminUserId = 0;
let estUserId = 0;
let tokenAdmin = '';
let tokenEst = '';
const createdEventIds: string[] = [];

async function requestJson(
  path: string,
  options: RequestInit & { bearerToken?: string } = {}
): Promise<{ status: number; body: Record<string, unknown>; headers: Headers }> {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (options.bearerToken) {
    headers.set('Authorization', `Bearer ${options.bearerToken}`);
  }
  const res = await fetch(`${baseUrl}${path}`, { ...options, headers });
  const body = (await res.json()) as Record<string, unknown>;
  return { status: res.status, body, headers: res.headers };
}

describe('Pipeline de Telemetría Automática (esquema versionado, idempotencia, cola no bloqueante y privacidad)', () => {
  before(async () => {
    process.env.NODE_ENV = 'test';
    initDatabase();
    resetTelemetryCountersForTest();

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
        nombre: 'Camila',
        apellido: 'TelemetriaTest',
        email: estEmail,
        password: 'Password123!',
        id_grado: 1,
      }),
    });
    assert.equal(regEst.status, 201);
    const estUser = regEst.body.user as { id_usuario: number };
    estUserId = estUser.id_usuario;
    tokenEst = String(regEst.body.token);

    const regAdm = await requestJson('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        nombre: 'Admin',
        apellido: 'Telemetria',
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
  });

  after(async () => {
    flushTelemetryQueue();
    for (const id of createdEventIds) {
      db.prepare('DELETE FROM telemetry_event WHERE event_id = ?').run(id);
      db.prepare('DELETE FROM telemetry_pipeline_failure WHERE event_id = ?').run(id);
    }
    if (estUserId) {
      db.prepare('DELETE FROM telemetry_event WHERE actor_id_hash = ?').run(
        pseudonymizeActorId(estUserId)
      );
      db.prepare('DELETE FROM usuario WHERE id_usuario = ?').run(estUserId);
    }
    if (adminUserId) {
      db.prepare('DELETE FROM telemetry_event WHERE actor_id_hash = ?').run(
        pseudonymizeActorId(adminUserId)
      );
      db.prepare('DELETE FROM administrador WHERE id_usuario = ?').run(adminUserId);
      db.prepare('DELETE FROM usuario WHERE id_usuario = ?').run(adminUserId);
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('valida campos obligatorios, rechaza fechas sin zona horaria UTC y normaliza versiones 1.0.0 -> 1.1.0', () => {
    // Fecha ambigua sin zona horaria debe ser rechazada
    const badTs = normalizeAndValidateTelemetryEvent({
      event_id: `evt-bad-ts-${stamp}`,
      schema_version: CURRENT_TELEMETRY_SCHEMA_VERSION,
      event_type: 'saber.viewed',
      occurred_at_utc: '2026-11-19 14:30:00',
      session_or_request_id: 'ses-1',
      origin: 'frontend_ui',
    });
    assert.equal(badTs.ok, false);

    // Offset explícito (-05:00) se normaliza estrictamente a UTC (...Z)
    // Esquema v1.0.0 sin outcome deriva outcome automáticamente desde status_code
    const v1Compat = normalizeAndValidateTelemetryEvent({
      event_id: `evt-v1-${stamp}`,
      schema_version: '1.0.0',
      event_type: 'evaluacion.submitted',
      occurred_at_utc: '2026-11-19T10:00:00-05:00',
      actor_id: estUserId,
      actor_role: 'Estudiante',
      session_or_request_id: 'req-v1',
      origin: 'backend_api',
      status_code: 200,
      duration_ms: 14.25,
    });
    assert.equal(v1Compat.ok, true);
    if (v1Compat.ok) {
      assert.equal(v1Compat.event.occurred_at_utc, '2026-11-19T15:00:00.000Z');
      assert.equal(v1Compat.event.utc_date, '2026-11-19');
      assert.equal(v1Compat.event.outcome, 'success');
    }
  });

  it('protege privacidad: seudonimiza actor con HMAC-SHA256 y elimina PII de metadata', () => {
    const hashA = pseudonymizeActorId(estUserId);
    const hashB = pseudonymizeActorId(estUserId);
    assert.equal(hashA, hashB);
    assert.equal(hashA.includes(String(estUserId)), false);
    assert.equal(hashA.length, 32);

    const sanitized = normalizeAndValidateTelemetryEvent({
      event_id: `evt-pii-${stamp}`,
      schema_version: '1.1.0',
      event_type: 'ui.page_view',
      occurred_at_utc: new Date().toISOString(),
      actor_id: estUserId,
      session_or_request_id: 'ses-pii',
      origin: 'frontend_ui',
      metadata: {
        page: 'saberes',
        email: 'secreto@aba.edu.co',
        password: 'MiPassword123!',
        token: 'jwt-super-secreto',
        detalle: 'Contacto de usuario@ejemplo.com en vista',
      },
    });
    assert.equal(sanitized.ok, true);
    if (sanitized.ok) {
      const json = sanitized.event.metadata_json ?? '';
      assert.equal(json.includes('secreto@aba.edu.co'), false);
      assert.equal(json.includes('MiPassword123!'), false);
      assert.equal(json.includes('jwt-super-secreto'), false);
      assert.equal(json.includes('usuario@ejemplo.com'), false);
      assert.equal(json.includes('[redacted-email]'), true);
      assert.equal(json.includes('saberes'), true);
    }
  });

  it('garantiza idempotencia por event_id sin duplicar filas ante reintentos', () => {
    const dupId = `evt-dup-${stamp}`;
    createdEventIds.push(dupId);

    const payload = {
      event_id: dupId,
      schema_version: '1.1.0',
      event_type: 'ui.page_view',
      occurred_at_utc: new Date().toISOString(),
      actor_id: estUserId,
      actor_role: 'Estudiante',
      session_or_request_id: 'ses-dup',
      origin: 'frontend_ui' as const,
      entity_type: 'vista',
      entity_id: 'saberes',
    };

    const first = ingestTelemetryBatchSync([payload]);
    assert.equal(first.accepted, 1);
    assert.equal(first.deduplicated, 0);

    const retry = ingestTelemetryBatchSync([payload]);
    assert.equal(retry.accepted, 0);
    assert.equal(retry.deduplicated, 1);

    const countRow = db
      .prepare('SELECT COUNT(*) AS total FROM telemetry_event WHERE event_id = ?')
      .get(dupId) as { total: number };
    assert.equal(countRow.total, 1);
  });

  it('reintenta en cola no bloqueante ante fallo transitorio y registra fallo tras agotar reintentos', () => {
    const retryId = `evt-retry-${stamp}`;
    const dropId = `evt-drop-${stamp}`;
    createdEventIds.push(retryId, dropId);

    // 1. Fallo transitorio seguido de recuperación en siguiente flush
    enqueueTelemetryEvent({
      event_id: retryId,
      schema_version: '1.1.0',
      event_type: 'saber.searched',
      occurred_at_utc: new Date().toISOString(),
      actor_id: estUserId,
      session_or_request_id: 'ses-retry',
      origin: 'frontend_ui',
    });

    const failedFlush = flushTelemetryQueue(() => {
      throw new Error('SQLITE_BUSY simulado');
    });
    assert.equal(failedFlush.retried, 1);
    assert.equal(failedFlush.dropped, 0);

    const recoveredFlush = flushTelemetryQueue();
    assert.equal(recoveredFlush.inserted, 1);

    // 2. Agotar los 3 reintentos debe registrar el fallo en telemetry_pipeline_failure
    enqueueTelemetryEvent({
      event_id: dropId,
      schema_version: '1.1.0',
      event_type: 'saber.viewed',
      occurred_at_utc: new Date().toISOString(),
      actor_id: estUserId,
      session_or_request_id: 'ses-drop',
      origin: 'frontend_ui',
    });

    for (let i = 0; i < 3; i++) {
      flushTelemetryQueue(() => {
        throw new Error('Fallo persistente simulado');
      });
    }

    const failLog = db
      .prepare('SELECT event_id, error_message, attempts FROM telemetry_pipeline_failure WHERE event_id = ?')
      .get(dropId) as { event_id: string; error_message: string; attempts: number } | undefined;
    assert.ok(failLog);
    assert.equal(failLog.attempts, 3);
    assert.ok(failLog.error_message.includes('Fallo persistente'));
  });

  it('captura automáticamente llamadas API, latencia y errores HTTP vía middleware sin bloquear y expone control a Admin', async () => {
    const reqId = `trace-auto-${stamp}`;
    createdEventIds.push(`be-${reqId}`);

    const apiRes = await requestJson('/api/saberes/buscar?q=vocales', {
      bearerToken: tokenEst,
      headers: { 'X-Request-Id': reqId },
    });
    assert.equal(apiRes.status, 200);
    assert.equal(apiRes.headers.get('x-request-id'), reqId);

    // Forzar vaciado de cola asíncrona antes de verificar almacenamiento
    flushTelemetryQueue();

    const stored = db
      .prepare(
        'SELECT event_id, event_type, origin, entity_type, status_code, outcome, duration_ms, actor_id_hash FROM telemetry_event WHERE event_id = ?'
      )
      .get(`be-${reqId}`) as
      | {
          event_id: string;
          event_type: string;
          origin: string;
          entity_type: string | null;
          status_code: number;
          outcome: string;
          duration_ms: number;
          actor_id_hash: string;
        }
      | undefined;

    assert.ok(stored);
    assert.equal(stored.event_type, 'saber.searched');
    assert.equal(stored.origin, 'backend_api');
    assert.equal(stored.entity_type, 'saber');
    assert.equal(stored.status_code, 200);
    assert.equal(stored.outcome, 'success');
    assert.ok(stored.duration_ms >= 0);
    assert.equal(stored.actor_id_hash, pseudonymizeActorId(estUserId));

    // Endpoint de control solo para Administrador
    const estControl = await requestJson('/api/admin/telemetria/estado', {
      bearerToken: tokenEst,
    });
    assert.equal(estControl.status, 403);

    const admControl = await requestJson('/api/admin/telemetria/estado', {
      bearerToken: tokenAdmin,
    });
    assert.equal(admControl.status, 200);
    const control = getTelemetryControlReport();
    assert.ok(control.almacenamiento_analitico.total_eventos_bd >= 1);
    assert.ok(control.contadores_control.recibidos >= 1);
  });
});
