import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import express from 'express';
import {
  attachAuth,
  PERSISTENT_SESSION_TTL_MS,
  signSessionToken,
  TEMPORARY_SESSION_TTL_MS,
  verifySessionToken,
} from '../server/auth.ts';
import { db, initDatabase } from '../server/db.ts';
import { apiRouter } from '../server/routes.ts';

let server: http.Server;
let baseUrl = '';
let testUserId = 0;

const testEmail = `persistencia.test.${Date.now()}@aba.edu.co`;
const testPassword = 'persistenciaPassword2026';

async function requestJson(
  path: string,
  options: RequestInit & { bearerToken?: string } = {}
): Promise<{ status: number; body: Record<string, unknown>; setCookies: string[] }> {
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

  const setCookies =
    typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  const body = (await res.json()) as Record<string, unknown>;
  return { status: res.status, body, setCookies };
}

describe('Preferencia de sesión persistente vs temporal y rotación de tokens', () => {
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

    const reg = await requestJson('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        nombre: 'Camila',
        apellido: 'Sesiones',
        email: testEmail,
        password: testPassword,
        id_grado: 1,
      }),
    });
    assert.equal(reg.status, 201);
    testUserId = (reg.body.user as { id_usuario: number }).id_usuario;
  });

  after(async () => {
    if (testUserId > 0) {
      db.prepare('DELETE FROM usuario WHERE id_usuario = ?').run(testUserId);
    }
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  it('inicia el login como sesión temporal (cookie de sesión sin Max-Age) y aplica preferencia persistente de 30 días o temporal según elección', async () => {
    const loginRes = await requestJson('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: testEmail, password: testPassword }),
    });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.body.persistent, false);

    // Cookies iniciales de sesión temporal NO deben incluir Max-Age
    assert.ok(loginRes.setCookies.length >= 2);
    for (const c of loginRes.setCookies) {
      assert.equal(c.toLowerCase().includes('max-age='), false);
    }

    const initialToken = String(loginRes.body.token);
    const initialRefresh = String(loginRes.body.refreshToken);

    // Usuario elige "Sí, mantener la sesión iniciada" (persistent: true)
    const persistRes = await requestJson('/api/auth/session-preference', {
      method: 'POST',
      bearerToken: initialToken,
      body: JSON.stringify({ persistent: true, refresh_token: initialRefresh }),
    });
    assert.equal(persistRes.status, 200);
    assert.equal(persistRes.body.persistent, true);

    const persistentRefresh = String(persistRes.body.refreshToken);
    assert.notEqual(persistentRefresh, initialRefresh);

    // Cookies persistentes deben incluir Max-Age
    assert.ok(persistRes.setCookies.some((c) => c.toLowerCase().includes('max-age=')));

    // Verificar hash en BD y duración de 30 días
    const hash = crypto.createHash('sha256').update(persistentRefresh).digest('hex');
    const row = db
      .prepare('SELECT persistente, expires_at, created_at, revoked_at FROM refresh_token WHERE token_hash = ?')
      .get(hash) as { persistente: number; expires_at: number; created_at: number; revoked_at: number | null } | undefined;
    assert.ok(row);
    assert.equal(row.persistente, 1);
    assert.equal(row.revoked_at, null);
    assert.equal(row.expires_at - row.created_at, PERSISTENT_SESSION_TTL_MS);

    // Usuario cambia de opinión a sesión temporal (persistent: false)
    const tempRes = await requestJson('/api/auth/session-preference', {
      method: 'POST',
      bearerToken: String(persistRes.body.token),
      body: JSON.stringify({ persistent: false, refresh_token: persistentRefresh }),
    });
    assert.equal(tempRes.status, 200);
    assert.equal(tempRes.body.persistent, false);
    for (const c of tempRes.setCookies) {
      assert.equal(c.toLowerCase().includes('max-age='), false);
    }

    const tempHash = crypto.createHash('sha256').update(String(tempRes.body.refreshToken)).digest('hex');
    const tempRow = db
      .prepare('SELECT persistente, expires_at, created_at FROM refresh_token WHERE token_hash = ?')
      .get(tempHash) as { persistente: number; expires_at: number; created_at: number };
    assert.equal(tempRow.persistente, 0);
    assert.equal(tempRow.expires_at - tempRow.created_at, TEMPORARY_SESSION_TTL_MS);
  });

  it('rota el token de renovación al refrescar y revoca todas las sesiones si se detecta reutilización de un token ya usado', async () => {
    const loginRes = await requestJson('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: testEmail, password: testPassword }),
    });
    assert.equal(loginRes.status, 200);

    const prefRes = await requestJson('/api/auth/session-preference', {
      method: 'POST',
      bearerToken: String(loginRes.body.token),
      body: JSON.stringify({
        persistent: true,
        refresh_token: String(loginRes.body.refreshToken),
      }),
    });
    assert.equal(prefRes.status, 200);

    const rt1 = String(prefRes.body.refreshToken);

    // Primer refresh legítimo -> emite rt2 e invalida rt1
    const ref1 = await requestJson('/api/auth/refresh', {
      method: 'POST',
      body: JSON.stringify({ refresh_token: rt1 }),
    });
    assert.equal(ref1.status, 200);
    assert.equal(ref1.body.persistent, true);
    const rt2 = String(ref1.body.refreshToken);
    const access2 = String(ref1.body.token);
    assert.notEqual(rt2, rt1);

    // Intento de reutilizar rt1 (simulando secuestro/replay) -> revoca TODAS las sesiones del usuario
    const replayRes = await requestJson('/api/auth/refresh', {
      method: 'POST',
      body: JSON.stringify({ refresh_token: rt1 }),
    });
    assert.equal(replayRes.status, 401);
    assert.equal(replayRes.body.code, 'REUSE_DETECTED');

    // Tanto access2 como rt2 deben quedar inmediatamente invalidados
    const meAfterReuse = await requestJson('/api/auth/me', { bearerToken: access2 });
    assert.equal(meAfterReuse.status, 401);

    const ref2AfterReuse = await requestJson('/api/auth/refresh', {
      method: 'POST',
      body: JSON.stringify({ refresh_token: rt2 }),
    });
    assert.equal(ref2AfterReuse.status, 401);
  });

  it('permite cerrar sesión en todos los dispositivos y rechaza tokens de acceso expirados', async () => {
    const login1 = await requestJson('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: testEmail, password: testPassword }),
    });
    const login2 = await requestJson('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: testEmail, password: testPassword }),
    });

    const token1 = String(login1.body.token);
    const token2 = String(login2.body.token);
    const refresh2 = String(login2.body.refreshToken);

    // Cerrar todas las sesiones desde el dispositivo 1
    const logoutAllRes = await requestJson('/api/auth/logout-all', {
      method: 'POST',
      bearerToken: token1,
    });
    assert.equal(logoutAllRes.status, 200);

    // Dispositivo 2 queda rechazado tanto por access token como por refresh token
    const me2 = await requestJson('/api/auth/me', { bearerToken: token2 });
    assert.equal(me2.status, 401);

    const ref2 = await requestJson('/api/auth/refresh', {
      method: 'POST',
      body: JSON.stringify({ refresh_token: refresh2 }),
    });
    assert.equal(ref2.status, 401);

    // Token de acceso expirado es rechazado por verifySessionToken
    const expiredAccess = signSessionToken(testUserId, 1, -1000);
    assert.equal(verifySessionToken(expiredAccess), null);
  });
});
