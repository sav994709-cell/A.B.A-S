import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import bcrypt from 'bcryptjs';
import express from 'express';
import { attachAuth, signSessionToken } from '../server/auth.ts';
import { db, initDatabase } from '../server/db.ts';
import { apiRouter } from '../server/routes.ts';

let server: http.Server;
let baseUrl = '';

let testUserId = 0;
let testUserToken = '';
let adminUserId = 0;
let adminToken = '';

const testEmail = `tienda.test.${Date.now()}@aba.edu.co`;
const testPassword = 'tiendaPassword2026';

let origEvalRule: { puntos_base: number; puntos_adicionales: number } | undefined;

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

describe('Tienda de Recompensas y Sistema de Puntos', () => {
  before(async () => {
    process.env.NODE_ENV = 'test';
    initDatabase();

    origEvalRule = db
      .prepare('SELECT puntos_base, puntos_adicionales FROM regla_puntos WHERE clave = ?')
      .get('evaluacion_completada') as { puntos_base: number; puntos_adicionales: number } | undefined;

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

    // Registrar usuario estudiante de prueba (saldo inicial 0)
    const reg = await requestJson('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        nombre: 'Valeria',
        apellido: 'Tienda',
        email: testEmail,
        password: testPassword,
        id_grado: 1,
      }),
    });
    assert.equal(reg.status, 201);
    const u = reg.body.user as { id_usuario: number; puntos_saldo: number };
    testUserId = u.id_usuario;
    assert.equal(u.puntos_saldo, 0);
    testUserToken = String(reg.body.token);

    // Crear usuario admin temporal para probar parametrización
    const adminHash = bcrypt.hashSync('admin2026', 10);
    const adminRes = db
      .prepare('INSERT INTO usuario (nombre, apellido, email, password_hash, id_rol) VALUES (?, ?, ?, ?, ?)')
      .run('Admin', 'Reglas', `admin.reglas.${Date.now()}@aba.edu.co`, adminHash, 1);
    adminUserId = Number(adminRes.lastInsertRowid);
    adminToken = signSessionToken(adminUserId, 1);
  });

  after(async () => {
    if (origEvalRule) {
      db.prepare('UPDATE regla_puntos SET puntos_base = ?, puntos_adicionales = ? WHERE clave = ?').run(
        origEvalRule.puntos_base,
        origEvalRule.puntos_adicionales,
        'evaluacion_completada'
      );
    }
    delete process.env.POINTS_EVAL_BONUS;
    if (testUserId > 0) {
      db.prepare('DELETE FROM usuario WHERE id_usuario = ?').run(testUserId);
    }
    if (adminUserId > 0) {
      db.prepare('DELETE FROM usuario WHERE id_usuario = ?').run(adminUserId);
    }
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  it('otorga puntos base + adicionales una sola vez por evaluación y por video sin duplicar al repetir', async () => {
    // 1. Completar evaluación #1 por primera vez (50 base + 20 extra = 70)
    const eval1 = await requestJson('/api/evaluaciones/1/responder', {
      method: 'POST',
      bearerToken: testUserToken,
      body: JSON.stringify({ respuestas: { 1: 'B' } }),
    });
    assert.equal(eval1.status, 200);
    const pEval1 = eval1.body.puntos_otorgados as {
      otorgado: boolean;
      ya_otorgado: boolean;
      puntos_base: number;
      puntos_adicionales: number;
      total_puntos: number;
      saldo_actual: number;
    };
    assert.equal(pEval1.otorgado, true);
    assert.equal(pEval1.ya_otorgado, false);
    assert.equal(pEval1.puntos_base, 50);
    assert.equal(pEval1.puntos_adicionales, 20);
    assert.equal(pEval1.total_puntos, 70);
    assert.equal(pEval1.saldo_actual, 70);

    // 2. Repetir la misma evaluación #1 -> NO debe duplicar puntos
    const eval1Repeat = await requestJson('/api/evaluaciones/1/responder', {
      method: 'POST',
      bearerToken: testUserToken,
      body: JSON.stringify({ respuestas: { 1: 'B' } }),
    });
    assert.equal(eval1Repeat.status, 200);
    const pEval1Repeat = eval1Repeat.body.puntos_otorgados as typeof pEval1;
    assert.equal(pEval1Repeat.otorgado, false);
    assert.equal(pEval1Repeat.ya_otorgado, true);
    assert.equal(pEval1Repeat.saldo_actual, 70);

    // 3. Finalizar video #1 por primera vez (30 base + 10 extra = 40 -> saldo 110)
    const vid1 = await requestJson('/api/videos/1/completar', {
      method: 'POST',
      bearerToken: testUserToken,
    });
    assert.equal(vid1.status, 200);
    assert.equal(vid1.body.otorgado, true);
    assert.equal(vid1.body.puntos_base, 30);
    assert.equal(vid1.body.puntos_adicionales, 10);
    assert.equal(vid1.body.total_puntos, 40);
    assert.equal(vid1.body.saldo_actual, 110);

    // 4. Recargar / repetir video #1 en paralelo -> NO debe duplicar puntos
    const [vidRepeat1, vidRepeat2] = await Promise.all([
      requestJson('/api/videos/1/completar', { method: 'POST', bearerToken: testUserToken }),
      requestJson('/api/videos/1/completar', { method: 'POST', bearerToken: testUserToken }),
    ]);
    assert.equal(vidRepeat1.body.otorgado, false);
    assert.equal(vidRepeat2.body.otorgado, false);
    assert.equal(vidRepeat2.body.saldo_actual, 110);

    // Verificar estado completado al consultar el video
    const videoMeta = await requestJson('/api/videos/1', { bearerToken: testUserToken });
    assert.equal(videoMeta.status, 200);
    assert.equal(videoMeta.body.completado_por_usuario, true);
  });

  it('permite parametrizar los puntos adicionales sin modificar código', async () => {
    // Actualizar regla desde API de administración (50 base + 35 adicionales = 85)
    const updateRule = await requestJson('/api/tienda/reglas/evaluacion_completada', {
      method: 'PUT',
      bearerToken: adminToken,
      body: JSON.stringify({ puntos_base: 50, puntos_adicionales: 35 }),
    });
    assert.equal(updateRule.status, 200);

    // Completar evaluación #2 -> debe sumar 85 pts (110 + 85 = 195)
    const eval2 = await requestJson('/api/evaluaciones/2/responder', {
      method: 'POST',
      bearerToken: testUserToken,
      body: JSON.stringify({ respuestas: { 2: 'A' } }),
    });
    assert.equal(eval2.status, 200);
    const pEval2 = eval2.body.puntos_otorgados as {
      otorgado: boolean;
      puntos_base: number;
      puntos_adicionales: number;
      total_puntos: number;
      saldo_actual: number;
    };
    assert.equal(pEval2.otorgado, true);
    assert.equal(pEval2.puntos_base, 50);
    assert.equal(pEval2.puntos_adicionales, 35);
    assert.equal(pEval2.total_puntos, 85);
    assert.equal(pEval2.saldo_actual, 195);
  });

  it('garantiza consistencia de saldo ante canjes simultáneos sin dejar saldo negativo', async () => {
    // Saldo actual: 195 pts. Intentar canjear simultáneamente dos recompensas que suman > 195:
    // "fondo_brisa_botanica" (120 pts) y "estilo_oceano" (140 pts)
    const storeBefore = await requestJson('/api/tienda', { bearerToken: testUserToken });
    assert.equal(storeBefore.status, 200);
    const catalog = storeBefore.body.recompensas as Array<{
      id_recompensa: number;
      codigo: string;
      costo_puntos: number;
    }>;

    const fondoBrisa = catalog.find((r) => r.codigo === 'fondo_brisa_botanica')!;
    const estiloOceano = catalog.find((r) => r.codigo === 'estilo_oceano')!;

    const [resA, resB] = await Promise.all([
      requestJson('/api/tienda/canjear', {
        method: 'POST',
        bearerToken: testUserToken,
        body: JSON.stringify({ id_recompensa: fondoBrisa.id_recompensa }),
      }),
      requestJson('/api/tienda/canjear', {
        method: 'POST',
        bearerToken: testUserToken,
        body: JSON.stringify({ id_recompensa: estiloOceano.id_recompensa }),
      }),
    ]);

    const statuses = [resA.status, resB.status].sort();
    assert.deepEqual(statuses, [200, 409]);

    const storeAfter = await requestJson('/api/tienda', { bearerToken: testUserToken });
    const finalSaldo = Number(storeAfter.body.saldo);
    assert.ok(finalSaldo >= 0, `El saldo nunca debe ser negativo, fue ${finalSaldo}`);
    assert.ok(finalSaldo === 75 || finalSaldo === 55);
  });

  it('impide equipar recompensas no adquiridas y persiste las recompensas aplicadas al volver a iniciar sesión', async () => {
    // Intentar equipar una recompensa cara no adquirida ("estilo_indigo_real" = 180 pts)
    const equipUnauthorized = await requestJson('/api/tienda/equipar', {
      method: 'POST',
      bearerToken: testUserToken,
      body: JSON.stringify({ categoria: 'estilo', codigo: 'estilo_indigo_real' }),
    });
    assert.equal(equipUnauthorized.status, 403);

    // Consultar qué recompensa se adquirió en la prueba anterior y verificar persistencia tras nuevo login
    const loginAgain = await requestJson('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: testEmail, password: testPassword }),
    });
    assert.equal(loginAgain.status, 200);
    const loggedUser = loginAgain.body.user as {
      puntos_saldo: number;
      fondo_activo: string | null;
      estilo_activo: string | null;
    };
    assert.ok(
      loggedUser.fondo_activo === 'fondo_brisa_botanica' || loggedUser.estilo_activo === 'estilo_oceano'
    );
    assert.ok(loggedUser.puntos_saldo >= 0 && loggedUser.puntos_saldo < 195);
  });

  it('mantiene un historial de movimientos consistente con el saldo actual', async () => {
    const store = await requestJson('/api/tienda', { bearerToken: testUserToken });
    assert.equal(store.status, 200);

    const saldo = Number(store.body.saldo);
    const historial = store.body.historial as Array<{
      tipo: 'ganado' | 'canjeado';
      fuente: string;
      total_puntos: number;
    }>;

    assert.ok(historial.length >= 4); // eval1 + vid1 + eval2 + 1 canje
    assert.ok(historial.some((m) => m.tipo === 'ganado' && m.fuente === 'evaluacion'));
    assert.ok(historial.some((m) => m.tipo === 'ganado' && m.fuente === 'video'));
    assert.ok(historial.some((m) => m.tipo === 'canjeado' && m.fuente === 'canje'));

    const sumMovements = historial.reduce((acc, m) => acc + Number(m.total_puntos), 0);
    assert.equal(sumMovements, saldo);
  });
});
