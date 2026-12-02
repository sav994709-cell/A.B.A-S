import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import express from 'express';
import { attachAuth, issueSessionTokens } from '../server/auth.ts';
import { db, initDatabase } from '../server/db.ts';
import { apiRouter } from '../server/routes.ts';
import {
  advanceActiveTime,
  createActiveTimeState,
  registerUserInteraction,
} from '../src/lib/activeTimeEngine.ts';

let server: http.Server;
let baseUrl = '';

const stamp = Date.now();
const studentEmailA = `tiempo.est.a.${stamp}@aba.edu.co`;
const studentEmailB = `tiempo.est.b.${stamp}@aba.edu.co`;
const adminEmail = `tiempo.admin.${stamp}@aba.edu.co`;

let studentAId = 0;
let studentBId = 0;
let adminId = 0;
let tokenA = '';
let tokenB = '';
let tokenAdmin = '';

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

describe('Módulo de tiempo activo, auto-pausa, historial y estadísticas', () => {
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

    const regA = await requestJson('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        nombre: 'Mateo',
        apellido: 'TiempoA',
        email: studentEmailA,
        password: 'Password123!',
        id_grado: 1,
      }),
    });
    assert.equal(regA.status, 201);
    studentAId = (regA.body.user as { id_usuario: number }).id_usuario;
    tokenA = String(regA.body.token);

    const regB = await requestJson('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        nombre: 'Camila',
        apellido: 'TiempoB',
        email: studentEmailB,
        password: 'Password123!',
        id_grado: 1,
      }),
    });
    assert.equal(regB.status, 201);
    studentBId = (regB.body.user as { id_usuario: number }).id_usuario;
    tokenB = String(regB.body.token);

    const admRes = db
      .prepare('INSERT INTO usuario (nombre, apellido, email, password_hash, id_rol) VALUES (?, ?, ?, ?, ?)')
      .run('Admin', 'TiempoTest', adminEmail, 'hash_placeholder', 1);
    adminId = Number(admRes.lastInsertRowid);
    db.prepare('INSERT INTO administrador (id_usuario, nivel_acceso) VALUES (?, ?)').run(
      adminId,
      'SuperAdmin'
    );
    tokenAdmin = issueSessionTokens({
      idUsuario: adminId,
      sessionVersion: 1,
      persistent: false,
    }).accessToken;
  });

  after(async () => {
    for (const uid of [studentAId, studentBId, adminId]) {
      if (uid > 0) {
        db.prepare('DELETE FROM sesion_actividad WHERE id_usuario = ?').run(uid);
        db.prepare('DELETE FROM usuario WHERE id_usuario = ?').run(uid);
      }
    }
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  it('pausa el cronómetro al ocultarse la pantalla, suspenderse el equipo o superarse el tiempo de inactividad', () => {
    let st = createActiveTimeState(1_000_000);

    // 1. 10 segundos de uso activo normal en ticks regulares de 2 s (< sleepGapMs de 5 s)
    for (let t = 1_002_000; t <= 1_010_000; t += 2_000) {
      st = advanceActiveTime(st, {
        nowMs: t,
        isVisible: true,
        hasFocus: true,
        idleTimeoutMs: 60_000,
        sleepGapMs: 5_000,
      });
    }
    assert.equal(st.activeMs, 10_000);
    assert.equal(st.pausedMs, 0);
    assert.equal(st.isPaused, false);

    // 2. Pantalla oculta/apagada por 30s -> todo suma a pausedMs, activeMs no sube
    // Avanzando en pasos o un salto: al estar oculta no se acredita como activo
    st = advanceActiveTime(st, {
      nowMs: 1_040_000,
      isVisible: false,
      hasFocus: false,
    });
    assert.equal(st.activeMs, 10_000);
    assert.equal(st.pausedMs, 30_000);
    assert.equal(st.isPaused, true);
    assert.equal(st.pauseReason, 'hidden');

    // 3. Usuario regresa e interactúa
    st = registerUserInteraction(st, 1_041_000, { isVisible: true, hasFocus: true });
    assert.equal(st.isPaused, false);
    assert.equal(st.pauseReason, null);

    // 4. Salto largo por suspensión del sistema operativo (20s > sleepGapMs 5s)
    st = advanceActiveTime(st, {
      nowMs: 1_061_000,
      isVisible: true,
      hasFocus: true,
      sleepGapMs: 5_000,
    });
    assert.equal(st.activeMs, 10_000);
    assert.equal(st.isPaused, true);
    assert.equal(st.pauseReason, 'suspended');

    // 5. Reanuda por interacción y luego pasa inactivo >= 60s
    st = registerUserInteraction(st, 1_062_000, { isVisible: true, hasFocus: true });
    assert.equal(st.isPaused, false);
    st = advanceActiveTime(st, {
      nowMs: 1_066_000,
      isVisible: true,
      hasFocus: true,
      idleTimeoutMs: 10_000,
      sleepGapMs: 5_000,
    });
    assert.equal(st.activeMs, 14_000);
    assert.equal(st.isPaused, false);

    // A los +6s más (exactamente 10s desde última interacción 1_062_000) -> completa 20_000ms activos y entra en idle
    st = advanceActiveTime(st, {
      nowMs: 1_072_000,
      isVisible: true,
      hasFocus: true,
      idleTimeoutMs: 10_000,
      sleepGapMs: 20_000,
    });
    assert.equal(st.activeMs, 20_000);
    assert.equal(st.isPaused, true);
    assert.equal(st.pauseReason, 'idle');

    // Mientras sigue inactivo (+6s más), activeMs permanece congelado en 20_000
    st = advanceActiveTime(st, {
      nowMs: 1_078_000,
      isVisible: true,
      hasFocus: true,
      idleTimeoutMs: 10_000,
      sleepGapMs: 20_000,
    });
    assert.equal(st.activeMs, 20_000);
    assert.equal(st.isPaused, true);
  });

  it('persiste sesiones por fecha y rango horario, impide secuestro entre usuarios y aísla reportes por rol', async () => {
    const now = Date.now();
    const startA = now - 180_000;
    const keyA = `key-a-${stamp}`;
    const keyB = `key-b-${stamp}`;

    const hbA = await requestJson('/api/tiempo/heartbeat', {
      method: 'POST',
      bearerToken: tokenA,
      body: JSON.stringify({
        session_key: keyA,
        started_at_ms: startA,
        active_ms: 120_000,
        paused_ms: 30_000,
        state: 'activa',
        fecha_dia: '2026-11-15',
      }),
    });
    assert.equal(hbA.status, 200);

    const finA = await requestJson('/api/tiempo/finalizar', {
      method: 'POST',
      bearerToken: tokenA,
      body: JSON.stringify({
        session_key: keyA,
        started_at_ms: startA,
        active_ms: 140_000,
        paused_ms: 40_000,
        fecha_dia: '2026-11-15',
      }),
    });
    assert.equal(finA.status, 200);
    assert.equal((finA.body.session as { estado: string }).estado, 'finalizada');

    // Usuario B no puede sobrescribir la session_key del Usuario A
    const hijack = await requestJson('/api/tiempo/heartbeat', {
      method: 'POST',
      bearerToken: tokenB,
      body: JSON.stringify({
        session_key: keyA,
        started_at_ms: startA,
        active_ms: 999_999,
      }),
    });
    assert.equal(hijack.status, 403);

    // Usuario B registra su propia sesión en otra fecha
    const finB = await requestJson('/api/tiempo/finalizar', {
      method: 'POST',
      bearerToken: tokenB,
      body: JSON.stringify({
        session_key: keyB,
        started_at_ms: now - 90_000,
        active_ms: 60_000,
        paused_ms: 10_000,
        fecha_dia: '2026-11-16',
      }),
    });
    assert.equal(finB.status, 200);

    // Privacidad: A solicita historial con id_usuario=studentBId pero recibe únicamente los propios registros de A
    const repA = await requestJson(`/api/tiempo/historial?id_usuario=${studentBId}`, {
      bearerToken: tokenA,
    });
    assert.equal(repA.status, 200);
    assert.equal(repA.body.es_admin, false);
    const sessionsA = repA.body.sesiones as Array<{ id_usuario: number; fecha_dia: string; duracion_activa_ms: number }>;
    assert.equal(sessionsA.length, 1);
    assert.equal(sessionsA[0].id_usuario, studentAId);
    assert.equal(sessionsA[0].fecha_dia, '2026-11-15');
    assert.equal(sessionsA[0].duracion_activa_ms, 140_000);
    assert.equal(repA.body.usuarios_resumen, undefined);

    // Administrador ve las sesiones globales, estadísticas y puede filtrar por fecha o usuario
    const repAdminAll = await requestJson('/api/tiempo/historial?desde=2026-11-15&hasta=2026-11-16', {
      bearerToken: tokenAdmin,
    });
    assert.equal(repAdminAll.status, 200);
    assert.equal(repAdminAll.body.es_admin, true);
    const adminSessions = repAdminAll.body.sesiones as Array<{ id_usuario: number }>;
    assert.ok(adminSessions.some((s) => s.id_usuario === studentAId));
    assert.ok(adminSessions.some((s) => s.id_usuario === studentBId));
    assert.ok(Array.isArray(repAdminAll.body.usuarios_resumen));

    const repAdminFiltered = await requestJson(
      `/api/tiempo/historial?id_usuario=${studentBId}&desde=2026-11-16&hasta=2026-11-16`,
      { bearerToken: tokenAdmin }
    );
    assert.equal(repAdminFiltered.status, 200);
    const filteredSessions = repAdminFiltered.body.sesiones as Array<{ id_usuario: number; duracion_activa_ms: number }>;
    assert.equal(filteredSessions.length, 1);
    assert.equal(filteredSessions[0].id_usuario, studentBId);
    assert.equal(filteredSessions[0].duracion_activa_ms, 60_000);
  });
});
