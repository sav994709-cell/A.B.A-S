import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import express from 'express';
import { attachAuth } from '../server/auth.ts';
import { db, initDatabase } from '../server/db.ts';
import { clearDevOutbox, getDevOutbox } from '../server/mailer.ts';
import { apiRouter } from '../server/routes.ts';

let server: http.Server;
let baseUrl = '';
let testUserId = 0;
let activeSessionToken = '';

const testEmail = `reset.test.${Date.now()}@aba.edu.co`;
const initialPassword = 'claveInicial2026';
const updatedPassword = 'nuevaClaveSegura2026';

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

describe('Flujo de recuperación y restablecimiento de contraseña', () => {
  before(async () => {
    process.env.NODE_ENV = 'test';
    initDatabase();
    clearDevOutbox();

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

    // Registrar un usuario de prueba y obtener su token de sesión activo
    const reg = await requestJson('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        nombre: 'Prueba',
        apellido: 'Seguridad',
        email: testEmail,
        password: initialPassword,
        id_grado: 1,
      }),
    });
    assert.equal(reg.status, 201);
    const userObj = reg.body.user as { id_usuario: number };
    testUserId = userObj.id_usuario;
    activeSessionToken = String(reg.body.token);
  });

  after(async () => {
    if (testUserId > 0) {
      db.prepare('DELETE FROM usuario WHERE id_usuario = ?').run(testUserId);
    }
    clearDevOutbox();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  it('rechaza correos vacíos o con formato inválido al solicitar recuperación', async () => {
    const emptyRes = await requestJson('/api/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email: '' }),
    });
    assert.equal(emptyRes.status, 400);

    const invalidRes = await requestJson('/api/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email: 'correo-sin-dominio' }),
    });
    assert.equal(invalidRes.status, 400);
  });

  it('devuelve exactamente el mismo mensaje exista o no el correo y no expone el token en la respuesta', async () => {
    clearDevOutbox();

    const nonExistingRes = await requestJson('/api/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email: 'no.existe.cuenta@aba.edu.co' }),
    });
    assert.equal(nonExistingRes.status, 200);
    assert.equal(getDevOutbox().length, 0);

    const existingRes = await requestJson('/api/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email: testEmail }),
    });
    assert.equal(existingRes.status, 200);
    assert.equal(existingRes.body.message, nonExistingRes.body.message);
    assert.equal('token' in existingRes.body, false);
    assert.equal('resetUrl' in existingRes.body, false);
    assert.equal(getDevOutbox().length, 1);
  });

  it('almacena el token únicamente en forma de hash SHA-256 en la base de datos', () => {
    const outbox = getDevOutbox();
    assert.ok(outbox.length >= 1);
    const resetUrl = new URL(outbox[0].resetUrl);
    const rawToken = resetUrl.searchParams.get('reset_token');
    assert.ok(rawToken && rawToken.length >= 32);

    const expectedHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const row = db
      .prepare('SELECT token_hash, used_at FROM password_reset_token WHERE id_usuario = ? ORDER BY id_token DESC LIMIT 1')
      .get(testUserId) as { token_hash: string; used_at: number | null } | undefined;

    assert.ok(row);
    assert.notEqual(row.token_hash, rawToken);
    assert.equal(row.token_hash, expectedHash);
    assert.equal(row.used_at, null);
  });

  it('valida las reglas de la nueva contraseña (longitud mínima y coincidencia)', async () => {
    const rawToken = new URL(getDevOutbox()[0].resetUrl).searchParams.get('reset_token')!;

    const shortRes = await requestJson('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({
        token: rawToken,
        password: '123',
        confirmPassword: '123',
      }),
    });
    assert.equal(shortRes.status, 400);
    assert.equal(shortRes.body.code, 'WEAK_PASSWORD');

    const mismatchRes = await requestJson('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({
        token: rawToken,
        password: updatedPassword,
        confirmPassword: 'otraPassword123',
      }),
    });
    assert.equal(mismatchRes.status, 400);
    assert.equal(mismatchRes.body.code, 'PASSWORD_MISMATCH');
  });

  it('permite usar un token válido una sola vez, actualiza el hash e invalida las sesiones activas previas', async () => {
    // Confirmar que la sesión previa está activa antes del cambio
    const beforeMe = await requestJson('/api/auth/me', {
      bearerToken: activeSessionToken,
    });
    assert.equal(beforeMe.status, 200);

    const rawToken = new URL(getDevOutbox()[0].resetUrl).searchParams.get('reset_token')!;

    const validateRes = await requestJson(`/api/auth/reset-password/validate?token=${encodeURIComponent(rawToken)}`);
    assert.equal(validateRes.status, 200);
    assert.equal(validateRes.body.valid, true);

    const resetRes = await requestJson('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({
        token: rawToken,
        password: updatedPassword,
        confirmPassword: updatedPassword,
      }),
    });
    assert.equal(resetRes.status, 200);

    // La sesión previa debe quedar inmediatamente rechazada
    const afterMe = await requestJson('/api/auth/me', {
      bearerToken: activeSessionToken,
    });
    assert.equal(afterMe.status, 401);

    // La contraseña antigua ya no funciona
    const oldLogin = await requestJson('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: testEmail, password: initialPassword }),
    });
    assert.equal(oldLogin.status, 401);

    // La nueva contraseña funciona y emite una sesión válida
    const newLogin = await requestJson('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: testEmail, password: updatedPassword }),
    });
    assert.equal(newLogin.status, 200);
    const newMe = await requestJson('/api/auth/me', {
      bearerToken: String(newLogin.body.token),
    });
    assert.equal(newMe.status, 200);
  });

  it('rechaza la reutilización de un token ya utilizado', async () => {
    const rawToken = new URL(getDevOutbox()[0].resetUrl).searchParams.get('reset_token')!;

    const validateUsed = await requestJson(`/api/auth/reset-password/validate?token=${encodeURIComponent(rawToken)}`);
    assert.equal(validateUsed.status, 410);
    assert.equal(validateUsed.body.code, 'TOKEN_USED');

    const reuseRes = await requestJson('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({
        token: rawToken,
        password: 'otraPasswordValida',
        confirmPassword: 'otraPasswordValida',
      }),
    });
    assert.equal(reuseRes.status, 410);
    assert.equal(reuseRes.body.code, 'TOKEN_USED');
  });

  it('rechaza tokens caducados e inexistentes sin alterar la contraseña actual', async () => {
    clearDevOutbox();
    await requestJson('/api/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email: testEmail }),
    });

    const rawToken = new URL(getDevOutbox()[0].resetUrl).searchParams.get('reset_token')!;
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');

    // Forzar caducidad en base de datos
    db.prepare('UPDATE password_reset_token SET expires_at = ? WHERE token_hash = ?').run(
      Date.now() - 5000,
      tokenHash
    );

    const validateExpired = await requestJson(
      `/api/auth/reset-password/validate?token=${encodeURIComponent(rawToken)}`
    );
    assert.equal(validateExpired.status, 410);
    assert.equal(validateExpired.body.code, 'TOKEN_EXPIRED');

    const resetExpired = await requestJson('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({
        token: rawToken,
        password: 'claveNoDebeAplicarse',
        confirmPassword: 'claveNoDebeAplicarse',
      }),
    });
    assert.equal(resetExpired.status, 410);
    assert.equal(resetExpired.body.code, 'TOKEN_EXPIRED');

    // Token inexistente
    const unknownRes = await requestJson('/api/auth/reset-password/validate?token=token-inventado-12345');
    assert.equal(unknownRes.status, 404);
    assert.equal(unknownRes.body.code, 'INVALID_TOKEN');

    // La contraseña válida sigue intacta
    const loginCheck = await requestJson('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: testEmail, password: updatedPassword }),
    });
    assert.equal(loginCheck.status, 200);
  });
});
