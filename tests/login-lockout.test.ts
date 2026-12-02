import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import express from 'express';
import { attachAuth } from '../server/auth.ts';
import { db, initDatabase } from '../server/db.ts';
import {
  checkLoginAllowed,
  LOCKOUT_DURATION_MS,
  MAX_ACCOUNT_IP_ATTEMPTS,
  recordFailedLoginAttempt,
  setLoginGuardClockForTest,
} from '../server/loginGuard.ts';
import { apiRouter } from '../server/routes.ts';

let server: http.Server;
let baseUrl = '';
let testUserId = 0;
let simulatedNow = 1_700_000_000_000;

const testEmail = `bloqueo.test.${Date.now()}@aba.edu.co`;
const nonExistentEmail = `noexiste.bloqueo.${Date.now()}@aba.edu.co`;
const correctPassword = 'PasswordSegura2026!';
const wrongPassword = 'ClaveIncorrecta999';

async function postLogin(email: string, password: string) {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const body = (await res.json()) as Record<string, unknown>;
  return {
    status: res.status,
    body,
    retryAfter: res.headers.get('retry-after'),
  };
}

describe('Bloqueo temporal de inicio de sesión tras 5 intentos fallidos', () => {
  before(async () => {
    process.env.NODE_ENV = 'test';
    initDatabase();
    setLoginGuardClockForTest(() => simulatedNow);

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

    const reg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nombre: 'Elena',
        apellido: 'Seguridad',
        email: testEmail,
        password: correctPassword,
        id_grado: 1,
      }),
    });
    assert.equal(reg.status, 201);
    const regData = (await reg.json()) as { user: { id_usuario: number } };
    testUserId = regData.user.id_usuario;
  });

  after(async () => {
    setLoginGuardClockForTest(null);
    db.prepare('DELETE FROM login_bloqueo WHERE clave LIKE ? OR clave LIKE ?').run(
      `%${testEmail}%`,
      `%${nonExistentEmail}%`
    );
    db.prepare('DELETE FROM login_bloqueo WHERE scope = ?').run('ip');
    if (testUserId > 0) {
      db.prepare('DELETE FROM usuario WHERE id_usuario = ?').run(testUserId);
    }
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  it('bloquea tras el quinto intento fallido, rechaza credenciales válidas durante los 5 minutos, registra auditoría y desbloquea automáticamente al expirar', async () => {
    // Limpiar contadores de prueba antes de iniciar
    db.prepare('DELETE FROM login_bloqueo WHERE clave LIKE ? OR (scope = ? AND clave = ?)').run(
      `%${testEmail}%`,
      'ip',
      '127.0.0.1'
    );

    // Intentos 1 a 4 fallidos -> 401 genérico sin bloquear todavía
    for (let i = 1; i < MAX_ACCOUNT_IP_ATTEMPTS; i++) {
      const res = await postLogin(testEmail, wrongPassword);
      assert.equal(res.status, 401);
      assert.equal(
        res.body.error,
        'Credenciales inválidas. Verifica tu correo y contraseña.'
      );
    }

    // 5to intento fallido -> activa el bloqueo de 5 minutos (429 + Retry-After)
    const fifth = await postLogin(testEmail, wrongPassword);
    assert.equal(fifth.status, 429);
    assert.equal(fifth.retryAfter, '300');
    assert.equal(fifth.body.retryAfterSeconds, 300);
    assert.match(String(fifth.body.error), /5 minutos/i);

    // Verificar persistencia en base de datos (sobrevive reinicios de servidor)
    const lockRow = db
      .prepare('SELECT intentos_fallidos, bloqueado_hasta_ms FROM login_bloqueo WHERE scope = ? AND clave LIKE ?')
      .get('account_ip', `${testEmail}|%`) as { intentos_fallidos: number; bloqueado_hasta_ms: number } | undefined;
    assert.ok(lockRow);
    assert.equal(lockRow.intentos_fallidos, 5);
    assert.equal(lockRow.bloqueado_hasta_ms, simulatedNow + LOCKOUT_DURATION_MS);

    // Avanzar 2 minutos -> sigue bloqueado, incluso con contraseña CORRECTA
    simulatedNow += 2 * 60 * 1000;
    const duringLockCorrect = await postLogin(testEmail, correctPassword);
    assert.equal(duringLockCorrect.status, 429);
    assert.equal(duringLockCorrect.body.retryAfterSeconds, 180);
    assert.equal('token' in duringLockCorrect.body, false);

    // Verificar que los eventos de bloqueo y rechazo quedaron en el log de auditoría
    const auditEvents = db
      .prepare(
        'SELECT tipo_evento, scope, intentos FROM auth_audit_log WHERE ip_origen IS NOT NULL ORDER BY id_evento DESC LIMIT 5'
      )
      .all() as Array<{ tipo_evento: string; scope: string | null; intentos: number }>;
    assert.ok(auditEvents.some((e) => e.tipo_evento === 'LOGIN_LOCKED' && e.intentos === 5));
    assert.ok(auditEvents.some((e) => e.tipo_evento === 'LOGIN_BLOCKED_ATTEMPT'));

    // Avanzar pasando los 5 minutos -> desbloqueo automático sin intervención manual
    simulatedNow += 3 * 60 * 1000 + 1000;
    const afterExpiry = await postLogin(testEmail, correctPassword);
    assert.equal(afterExpiry.status, 200);
    assert.ok(typeof afterExpiry.body.token === 'string');
  });

  it('reinicia el contador de intentos fallidos tras un inicio de sesión exitoso', async () => {
    db.prepare('DELETE FROM login_bloqueo WHERE clave LIKE ? OR (scope = ? AND clave = ?)').run(
      `%${testEmail}%`,
      'ip',
      '127.0.0.1'
    );

    // 3 intentos fallidos
    for (let i = 0; i < 3; i++) {
      const fail = await postLogin(testEmail, wrongPassword);
      assert.equal(fail.status, 401);
    }

    // 1 inicio de sesión exitoso debe restablecer el contador a 0
    const success = await postLogin(testEmail, correctPassword);
    assert.equal(success.status, 200);

    const remainingRow = db
      .prepare('SELECT * FROM login_bloqueo WHERE scope = ? AND clave LIKE ?')
      .get('account_ip', `${testEmail}|%`);
    assert.equal(remainingRow, undefined);

    // Otros 4 intentos fallidos seguidos NO deben bloquear (porque el contador volvió a 0)
    for (let i = 0; i < 4; i++) {
      const failAgain = await postLogin(testEmail, wrongPassword);
      assert.equal(failAgain.status, 401);
    }

    // El 5to consecutivo sí vuelve a bloquear
    const fifthFail = await postLogin(testEmail, wrongPassword);
    assert.equal(fifthFail.status, 429);
  });

  it('no revela si el correo existe y aísla bloqueos por IP frente a cuentas legítimas desde otra IP', async () => {
    db.prepare('DELETE FROM login_bloqueo WHERE clave LIKE ? OR clave LIKE ? OR (scope = ? AND clave = ?)').run(
      `%${testEmail}%`,
      `%${nonExistentEmail}%`,
      'ip',
      '127.0.0.1'
    );

    // Comparar respuesta exacta de bloqueo entre usuario existente y usuario inexistente
    for (let i = 0; i < 4; i++) {
      const r = await postLogin(nonExistentEmail, wrongPassword);
      assert.equal(r.status, 401);
    }
    const fifthNonExistent = await postLogin(nonExistentEmail, wrongPassword);
    assert.equal(fifthNonExistent.status, 429);
    assert.match(String(fifthNonExistent.body.error), /5 minutos/i);

    // Probar aislamiento por IP: bloquear testEmail desde IP_A (10.0.0.1) no bloquea al usuario legítimo en IP_B (10.0.0.2)
    db.prepare('DELETE FROM login_bloqueo WHERE clave LIKE ? OR (scope = ? AND clave IN (?, ?))').run(
      `%${testEmail}%`,
      'ip',
      '10.0.0.1',
      '10.0.0.2'
    );
    for (let i = 0; i < 5; i++) {
      recordFailedLoginAttempt(testEmail, '10.0.0.1');
    }
    assert.equal(checkLoginAllowed(testEmail, '10.0.0.1').allowed, false);
    assert.equal(checkLoginAllowed(testEmail, '10.0.0.2').allowed, true);
  });
});
