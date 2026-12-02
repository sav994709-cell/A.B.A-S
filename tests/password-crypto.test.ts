import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import bcrypt from 'bcryptjs';
import express from 'express';
import { attachAuth } from '../server/auth.ts';
import { db, initDatabase, migrateLegacyPasswords } from '../server/db.ts';
import {
  decryptSensitiveData,
  encryptSensitiveData,
  getPasswordCryptoConfig,
  hashPassword,
  verifyDummyPassword,
  verifyPassword,
} from '../server/passwordCrypto.ts';
import { apiRouter } from '../server/routes.ts';

let server: http.Server;
let baseUrl = '';
const createdUserIds: number[] = [];
const createdEmails: string[] = [];

async function postJson(
  path: string,
  body: Record<string, unknown>,
  bearerToken?: string
): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (bearerToken) {
    headers.Authorization = `Bearer ${bearerToken}`;
  }
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as Record<string, unknown>;
  return { status: res.status, body: data };
}

async function putJson(
  path: string,
  body: Record<string, unknown>,
  bearerToken: string
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${bearerToken}`,
    },
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as Record<string, unknown>;
  return { status: res.status, body: data };
}

describe('Seguridad criptográfica de contraseñas y migración', () => {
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
  });

  after(async () => {
    for (const email of createdEmails) {
      db.prepare('DELETE FROM login_bloqueo WHERE clave LIKE ?').run(`%${email}%`);
    }
    for (const id of createdUserIds) {
      db.prepare('DELETE FROM usuario WHERE id_usuario = ?').run(id);
    }
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  it('genera hashes scrypt no reversibles con sal aleatoria única por usuario y respeta parámetros configurables', () => {
    const secret = 'MiClaveEducativa2026!';
    const hash1 = hashPassword(secret);
    const hash2 = hashPassword(secret);

    assert.ok(hash1.startsWith('$scrypt$N=16384,r=8,p=1$'));
    assert.ok(hash2.startsWith('$scrypt$N=16384,r=8,p=1$'));
    assert.notEqual(hash1, hash2); // Sales distintas para la misma contraseña
    assert.equal(hash1.includes(secret), false);

    const ok = verifyPassword(secret, hash1);
    assert.equal(ok.valid, true);
    assert.equal(ok.needsUpgrade, false);

    const bad = verifyPassword('ClaveErronea123', hash1);
    assert.equal(bad.valid, false);
    assert.equal(bad.needsUpgrade, false);

    // Parametrización por variables de entorno sin modificar código
    const prevN = process.env.PASSWORD_SCRYPT_N;
    try {
      process.env.PASSWORD_SCRYPT_N = '32768';
      const cfg = getPasswordCryptoConfig();
      assert.equal(cfg.scryptN, 32768);
      const strongerHash = hashPassword(secret);
      assert.ok(strongerHash.startsWith('$scrypt$N=32768,r=8,p=1$'));
      assert.equal(verifyPassword(secret, strongerHash).valid, true);

      // Un hash antiguo con N=16384 se marca automáticamente para rehash al subir costo a N=32768
      const rehashCheck = verifyPassword(secret, hash1);
      assert.equal(rehashCheck.valid, true);
      assert.equal(rehashCheck.needsUpgrade, true);
      assert.ok(rehashCheck.upgradedHash?.startsWith('$scrypt$N=32768,r=8,p=1$'));
    } finally {
      if (prevN === undefined) delete process.env.PASSWORD_SCRYPT_N;
      else process.env.PASSWORD_SCRYPT_N = prevN;
    }

    verifyDummyPassword('cualquier-clave');
  });

  it('almacena hashes scrypt en registro y cambio de contraseña, y rechaza claves incorrectas sin filtrar datos', async () => {
    const email = `crypto.reg.${Date.now()}@aba.edu.co`;
    createdEmails.push(email);
    const initialPw = 'ClaveRegistro2026!';
    const nextPw = 'NuevaClaveFuerte2026!';

    const reg = await postJson('/api/auth/register', {
      nombre: 'Mateo',
      apellido: 'Cripto',
      email,
      password: initialPw,
      id_grado: 1,
    });
    assert.equal(reg.status, 201);
    const userId = (reg.body.user as { id_usuario: number }).id_usuario;
    createdUserIds.push(userId);
    const token = String(reg.body.token);

    const rowAfterReg = db
      .prepare('SELECT password_hash FROM usuario WHERE id_usuario = ?')
      .get(userId) as { password_hash: string };
    assert.ok(rowAfterReg.password_hash.startsWith('$scrypt$'));
    assert.notEqual(rowAfterReg.password_hash, initialPw);

    // Contraseña incorrecta -> error genérico 401
    const wrongLogin = await postJson('/api/auth/login', {
      email,
      password: 'ClaveIncorrecta999',
    });
    assert.equal(wrongLogin.status, 401);

    const unknownLogin = await postJson('/api/auth/login', {
      email: `inexistente.${Date.now()}@aba.edu.co`,
      password: 'ClaveIncorrecta999',
    });
    assert.equal(unknownLogin.status, 401);
    assert.equal(wrongLogin.body.error, unknownLogin.body.error);

    // Cambio de contraseña desde Mi Cuenta -> nuevo hash scrypt con sal distinta
    const pwdChange = await putJson(
      '/api/account/password',
      {
        current_password: initialPw,
        new_password: nextPw,
        confirm_password: nextPw,
      },
      token
    );
    assert.equal(pwdChange.status, 200);

    const rowAfterChange = db
      .prepare('SELECT password_hash FROM usuario WHERE id_usuario = ?')
      .get(userId) as { password_hash: string };
    assert.ok(rowAfterChange.password_hash.startsWith('$scrypt$'));
    assert.notEqual(rowAfterChange.password_hash, rowAfterReg.password_hash);

    const loginNew = await postJson('/api/auth/login', {
      email,
      password: nextPw,
    });
    assert.equal(loginNew.status, 200);
  });

  it('migra contraseñas en texto plano, hashes débiles (MD5/SHA-256) y bcrypt legado a scrypt sin romper el acceso', async () => {
    const stamp = Date.now();
    const plainPw = 'ClaveLegada2026!';

    const emailPlain = `legacy.plain.${stamp}@aba.edu.co`;
    const emailMd5 = `legacy.md5.${stamp}@aba.edu.co`;
    const emailSha256 = `legacy.sha256.${stamp}@aba.edu.co`;
    const emailBcrypt = `legacy.bcrypt.${stamp}@aba.edu.co`;
    createdEmails.push(emailPlain, emailMd5, emailSha256, emailBcrypt);

    const md5Hex = crypto.createHash('md5').update(plainPw, 'utf8').digest('hex');
    const sha256Hex = crypto.createHash('sha256').update(plainPw, 'utf8').digest('hex');
    const phpBcrypt = bcrypt.hashSync(plainPw, 10).replace(/^\$2[ab]\$/, '$2y$');

    const insertStmt = db.prepare(
      'INSERT INTO usuario (nombre, apellido, email, password_hash, id_rol) VALUES (?, ?, ?, ?, ?)'
    );
    const idPlain = Number(insertStmt.run('Legado', 'Plano', emailPlain, plainPw, 3).lastInsertRowid);
    const idMd5 = Number(insertStmt.run('Legado', 'Md5', emailMd5, md5Hex, 3).lastInsertRowid);
    const idSha256 = Number(
      insertStmt.run('Legado', 'Sha256', emailSha256, sha256Hex, 3).lastInsertRowid
    );
    const idBcrypt = Number(
      insertStmt.run('Legado', 'Bcrypt', emailBcrypt, phpBcrypt, 3).lastInsertRowid
    );
    createdUserIds.push(idPlain, idMd5, idSha256, idBcrypt);

    // Ejecutar migración de contraseñas almacenadas
    const migration = migrateLegacyPasswords();
    assert.ok(migration.migratedCount >= 3);

    const getHash = (id: number) =>
      (db.prepare('SELECT password_hash FROM usuario WHERE id_usuario = ?').get(id) as {
        password_hash: string;
      }).password_hash;

    // El texto plano ya desapareció de la BD y pasó directamente a $scrypt$
    assert.ok(getHash(idPlain).startsWith('$scrypt$'));
    assert.notEqual(getHash(idPlain), plainPw);

    // Los digests MD5 y SHA-256 quedaron envueltos en reposo (ya no existen en crudo)
    assert.ok(getHash(idMd5).startsWith('$scrypt-legacy-md5$'));
    assert.ok(getHash(idSha256).startsWith('$scrypt-legacy-sha256$'));

    // Todos pueden iniciar sesión sin romperse, y los legados se rehashean transparentemente a $scrypt$ puro
    for (const [email, id] of [
      [emailPlain, idPlain],
      [emailMd5, idMd5],
      [emailSha256, idSha256],
      [emailBcrypt, idBcrypt],
    ] as const) {
      const wrong = await postJson('/api/auth/login', { email, password: 'Incorrecta!' });
      assert.equal(wrong.status, 401);

      const ok = await postJson('/api/auth/login', { email, password: plainPw });
      assert.equal(ok.status, 200);
      assert.ok(getHash(id).startsWith('$scrypt$N='));
    }
  });

  it('cifra y descifra datos personales recuperables con AES-256-GCM usando clave externa al código', () => {
    const prevKey = process.env.DATA_ENCRYPTION_KEY;
    try {
      delete process.env.DATA_ENCRYPTION_KEY;
      assert.throws(() => encryptSensitiveData('dato-sensible'));

      process.env.DATA_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
      const sensitive = 'CC 1020304050 · Tel +57 300 000 0000';
      const c1 = encryptSensitiveData(sensitive);
      const c2 = encryptSensitiveData(sensitive);

      assert.ok(c1.startsWith('enc:v1:'));
      assert.notEqual(c1, c2); // IV aleatorio distinto cada vez
      assert.equal(decryptSensitiveData(c1), sensitive);
      assert.equal(decryptSensitiveData(c2), sensitive);

      // Alteración detectada por etiqueta de autenticación GCM
      const tampered = c1.slice(0, -2) + (c1.endsWith('AA') ? 'BB' : 'AA');
      assert.throws(() => decryptSensitiveData(tampered));
    } finally {
      if (prevKey === undefined) delete process.env.DATA_ENCRYPTION_KEY;
      else process.env.DATA_ENCRYPTION_KEY = prevKey;
    }
  });
});
