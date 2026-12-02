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
let tempVideoId = 0;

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
       VALUES ('FavA', 'Test', ?, 'hash', 3, 1)`
    )
    .run(`fav.a.${suffix}@aba.edu.co`);
  userAId = Number(uA.lastInsertRowid);

  const uB = db
    .prepare(
      `INSERT INTO usuario (nombre, apellido, email, password_hash, id_rol, session_version)
       VALUES ('FavB', 'Test', ?, 'hash', 3, 1)`
    )
    .run(`fav.b.${suffix}@aba.edu.co`);
  userBId = Number(uB.lastInsertRowid);

  tokenA = issueSessionTokens({ idUsuario: userAId, sessionVersion: 1, persistent: false }).accessToken;
  tokenB = issueSessionTokens({ idUsuario: userBId, sessionVersion: 1, persistent: false }).accessToken;

  const vRes = db
    .prepare(
      `INSERT INTO video (titulo, url_video, duracion_segundos, id_saber)
       VALUES ('Video temporal favoritos test', 'https://aba.edu.co/videos/temp-fav.mp4', 90, 1)`
    )
    .run();
  tempVideoId = Number(vRes.lastInsertRowid);

  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      const addr = server.address() as { port: number };
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(async () => {
  db.prepare('DELETE FROM video_favorito WHERE id_usuario IN (?, ?)').run(userAId, userBId);
  db.prepare('DELETE FROM video WHERE id_video = ?').run(tempVideoId);
  db.prepare('DELETE FROM usuario WHERE id_usuario IN (?, ?)').run(userAId, userBId);
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('Favoritos de videos educativos por estudiante', () => {
  it('exige autenticación para consultar o modificar favoritos', async () => {
    const res = await reqJson('/api/videos/favoritos');
    assert.equal(res.status, 401);
  });

  it('permite añadir y quitar un video de favoritos y refleja el estado al consultar', async () => {
    const addRes = await reqJson('/api/videos/1/favorito', {
      method: 'POST',
      token: tokenA,
    });
    assert.equal(addRes.status, 201);
    assert.equal(addRes.body.es_favorito, true);

    const listRes = await reqJson('/api/videos/favoritos', { token: tokenA });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body.favoritos.length, 1);
    assert.equal(listRes.body.favoritos[0].id_video, 1);

    const detailRes = await reqJson('/api/videos/1', { token: tokenA });
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.body.es_favorito, true);

    const delRes = await reqJson('/api/videos/1/favorito', {
      method: 'DELETE',
      token: tokenA,
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.body.es_favorito, false);

    const listAfter = await reqJson('/api/videos/favoritos', { token: tokenA });
    assert.equal(listAfter.status, 200);
    assert.equal(listAfter.body.favoritos.length, 0);
  });

  it('evita duplicados aunque se marque el mismo video varias veces seguidas o en paralelo', async () => {
    const [r1, r2, r3] = await Promise.all([
      reqJson('/api/videos/2/favorito', { method: 'POST', token: tokenA }),
      reqJson('/api/videos/2/favorito', { method: 'POST', token: tokenA }),
      reqJson('/api/videos/2/favorito', { method: 'POST', token: tokenA }),
    ]);

    assert.ok([200, 201].includes(r1.status));
    assert.ok([200, 201].includes(r2.status));
    assert.ok([200, 201].includes(r3.status));

    const listRes = await reqJson('/api/videos/favoritos', { token: tokenA });
    const countForVideo2 = listRes.body.favoritos.filter((v: { id_video: number }) => v.id_video === 2).length;
    assert.equal(countForVideo2, 1);
  });

  it('aísla completamente los favoritos entre distintos usuarios', async () => {
    const listB = await reqJson('/api/videos/favoritos', { token: tokenB });
    assert.equal(listB.status, 200);
    assert.equal(listB.body.favoritos.length, 0);

    // Usuario B intenta quitar el favorito que pertenece a Usuario A
    const delByB = await reqJson('/api/videos/2/favorito', { method: 'DELETE', token: tokenB });
    assert.equal(delByB.status, 200);

    // El favorito del Usuario A sigue intacto
    const listA = await reqJson('/api/videos/favoritos', { token: tokenA });
    assert.ok(listA.body.favoritos.some((v: { id_video: number }) => v.id_video === 2));
  });

  it('maneja correctamente videos inexistentes o eliminados sin romper la lista de favoritos', async () => {
    // 1. Intentar marcar un video que no existe devuelve 404
    const missingAdd = await reqJson('/api/videos/999999/favorito', {
      method: 'POST',
      token: tokenA,
    });
    assert.equal(missingAdd.status, 404);

    // 2. Marcar el video temporal, eliminarlo de la plataforma y verificar que la lista no se rompe
    const addTemp = await reqJson(`/api/videos/${tempVideoId}/favorito`, {
      method: 'POST',
      token: tokenA,
    });
    assert.equal(addTemp.status, 201);

    db.prepare('DELETE FROM video WHERE id_video = ?').run(tempVideoId);

    const listAfterDelete = await reqJson('/api/videos/favoritos', { token: tokenA });
    assert.equal(listAfterDelete.status, 200);
    assert.ok(!listAfterDelete.body.favoritos.some((v: { id_video: number }) => v.id_video === tempVideoId));
    assert.ok(listAfterDelete.body.favoritos.some((v: { id_video: number }) => v.id_video === 2));

    // Quitar un video ya eliminado también responde limpiamente sin errores
    const delDeleted = await reqJson(`/api/videos/${tempVideoId}/favorito`, {
      method: 'DELETE',
      token: tokenA,
    });
    assert.equal(delDeleted.status, 200);
    assert.equal(delDeleted.body.es_favorito, false);
  });
});
