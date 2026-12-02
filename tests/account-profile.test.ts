import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import bcrypt from 'bcryptjs';
import express from 'express';
import { attachAuth, issueSessionTokens } from '../server/auth.ts';
import { db, initDatabase } from '../server/db.ts';
import { apiRouter } from '../server/routes.ts';
import { AccountSummaryPanel, AccountView } from '../src/components/AccountView.tsx';
import {
  validateAccountProfileDraft,
  validatePasswordChangeDraft,
} from '../src/lib/accountValidation.ts';
import type { AuthUser } from '../src/types.ts';

let server: http.Server;
let baseUrl = '';

const stamp = Date.now();
const studentEmailInitial = `cuenta.est.${stamp}@aba.edu.co`;
const studentEmailUpdated = `cuenta.est.nuevo.${stamp}@aba.edu.co`;
const otherStudentEmail = `cuenta.otro.${stamp}@aba.edu.co`;
const profEmail = `cuenta.prof.${stamp}@aba.edu.co`;

const initialPassword = 'ClaveInicial2026!';
const updatedPassword = 'ClaveActualizada2026!';

let studentUserId = 0;
let studentToken = '';
let otherUserId = 0;
let profUserId = 0;
let profToken = '';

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

describe('Visualización y edición de cuenta de usuario', () => {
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

    // Registrar estudiante principal
    const reg1 = await requestJson('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        nombre: 'Lucía',
        apellido: 'Vargas',
        email: studentEmailInitial,
        password: initialPassword,
        id_grado: 1,
      }),
    });
    assert.equal(reg1.status, 201);
    studentUserId = (reg1.body.user as AuthUser).id_usuario;
    studentToken = String(reg1.body.token);

    // Registrar otro estudiante para probar colisión de correo único
    const reg2 = await requestJson('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        nombre: 'Sofía',
        apellido: 'Rojas',
        email: otherStudentEmail,
        password: initialPassword,
        id_grado: 1,
      }),
    });
    assert.equal(reg2.status, 201);
    otherUserId = (reg2.body.user as AuthUser).id_usuario;

    // Crear profesor de prueba en DB para validar campos docentes
    const hash = bcrypt.hashSync(initialPassword, 10);
    const pUserRes = db
      .prepare('INSERT INTO usuario (nombre, apellido, email, password_hash, id_rol) VALUES (?, ?, ?, ?, ?)')
      .run('Julián', 'Paredes', profEmail, hash, 2);
    profUserId = Number(pUserRes.lastInsertRowid);
    db.prepare('INSERT INTO profesor (id_usuario, id_grado, especialidad) VALUES (?, ?, ?)').run(
      profUserId,
      1,
      'Ciencias Naturales'
    );
    profToken = issueSessionTokens({
      idUsuario: profUserId,
      sessionVersion: 1,
      persistent: false,
    }).accessToken;
  });

  after(async () => {
    db.prepare('DELETE FROM login_bloqueo WHERE clave LIKE ? OR clave LIKE ? OR clave LIKE ?').run(
      `%${studentEmailInitial}%`,
      `%${studentEmailUpdated}%`,
      `%${profEmail}%`
    );
    for (const uid of [studentUserId, otherUserId, profUserId]) {
      if (uid > 0) {
        db.prepare('DELETE FROM usuario WHERE id_usuario = ?').run(uid);
      }
    }
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  it('renderiza la vista de cuenta en estado de carga y el panel de datos almacenados con todos los campos del perfil', () => {
    const sampleStudent: AuthUser = {
      id_usuario: 42,
      nombre: 'Lucía',
      apellido: 'Vargas',
      email: studentEmailInitial,
      id_rol: 3,
      nombre_rol: 'Estudiante',
      id_estudiante: 10,
      id_profesor: null,
      id_administrador: null,
      id_grado: 1,
      nombre_grado: 'Primero (Mañana)',
      codigo_estudiantil: 'EST-2026-042',
      especialidad: null,
      nivel_acceso: null,
      puntos_saldo: 120,
      fondo_activo: 'fondo_papel_cuadricula',
      estilo_activo: null,
    };

    const loadingHtml = renderToStaticMarkup(
      React.createElement(AccountView, {
        user: sampleStudent,
        onUserUpdated: () => {},
      })
    );
    assert.match(loadingHtml, /Cargando datos de tu cuenta/i);

    const summaryHtml = renderToStaticMarkup(
      React.createElement(AccountSummaryPanel, { profile: sampleStudent })
    );
    assert.match(summaryHtml, /Lucía Vargas/);
    assert.match(summaryHtml, new RegExp(studentEmailInitial.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(summaryHtml, /Estudiante/);
    assert.match(summaryHtml, /EST-2026-042/);
    assert.match(summaryHtml, /Primero \(Mañana\)/);
    assert.match(summaryHtml, /120 pts/);
  });

  it('valida en el cliente los campos editables, la confirmación de contraseña al cambiar correo y el cambio de clave', () => {
    const invalidDraft = validateAccountProfileDraft(
      {
        nombre: 'L',
        apellido: '',
        email: 'correo-invalido',
        id_grado: null,
        especialidad: '',
        current_password: '',
      },
      { originalEmail: studentEmailInitial, role: 'Estudiante' }
    );
    assert.ok(invalidDraft.nombre);
    assert.ok(invalidDraft.apellido);
    assert.ok(invalidDraft.email);
    assert.ok(invalidDraft.id_grado);
    assert.ok(invalidDraft.current_password);

    const validWithoutEmailChange = validateAccountProfileDraft(
      {
        nombre: 'Lucía Andrea',
        apellido: 'Vargas Gómez',
        email: studentEmailInitial,
        id_grado: 2,
        especialidad: '',
        current_password: '',
      },
      { originalEmail: studentEmailInitial, role: 'Estudiante' }
    );
    assert.deepEqual(validWithoutEmailChange, {});

    const invalidPwd = validatePasswordChangeDraft({
      current_password: '',
      new_password: '123',
      confirm_password: '456',
    });
    assert.ok(invalidPwd.current_password);
    assert.ok(invalidPwd.new_password);
    assert.ok(invalidPwd.confirm_password);
  });

  it('impide ver o modificar cuentas sin autenticación y devuelve los datos reales del usuario autenticado', async () => {
    const unauthGet = await requestJson('/api/account');
    assert.equal(unauthGet.status, 401);

    const unauthPut = await requestJson('/api/account', {
      method: 'PUT',
      body: JSON.stringify({ nombre: 'Intruso', apellido: 'Test', email: 'x@y.com' }),
    });
    assert.equal(unauthPut.status, 401);

    const unauthPwd = await requestJson('/api/account/password', {
      method: 'PUT',
      body: JSON.stringify({
        current_password: initialPassword,
        new_password: updatedPassword,
        confirm_password: updatedPassword,
      }),
    });
    assert.equal(unauthPwd.status, 401);

    const meRes = await requestJson('/api/account', { bearerToken: studentToken });
    assert.equal(meRes.status, 200);
    const u = meRes.body.user as AuthUser;
    assert.equal(u.id_usuario, studentUserId);
    assert.equal(u.nombre, 'Lucía');
    assert.equal(u.email, studentEmailInitial);
    assert.equal(u.nombre_rol, 'Estudiante');
    assert.ok(Array.isArray(meRes.body.grados) && (meRes.body.grados as unknown[]).length > 0);
  });

  it('permite editar datos permitidos e ignora intentos de alterar rol o puntos', async () => {
    const updateRes = await requestJson('/api/account', {
      method: 'PUT',
      bearerToken: studentToken,
      body: JSON.stringify({
        nombre: 'Lucía Fernanda',
        apellido: 'Vargas Silva',
        email: studentEmailInitial,
        id_grado: 2,
        id_rol: 1, // Intento malicioso de auto-escalar rol a Administrador
        puntos_saldo: 99999, // Intento malicioso de alterar puntos
      }),
    });
    assert.equal(updateRes.status, 200);
    const updated = updateRes.body.user as AuthUser;
    assert.equal(updated.nombre, 'Lucía Fernanda');
    assert.equal(updated.apellido, 'Vargas Silva');
    assert.equal(updated.id_grado, 2);
    assert.equal(updated.nombre_rol, 'Estudiante');
    assert.equal(updated.id_rol, 3);
    assert.equal(updated.puntos_saldo, 0);

    // También verifica edición de especialidad para rol Profesor
    const profRes = await requestJson('/api/account', {
      method: 'PUT',
      bearerToken: profToken,
      body: JSON.stringify({
        nombre: 'Julián',
        apellido: 'Paredes',
        email: profEmail,
        id_grado: 3,
        especialidad: 'Física y Lógica',
      }),
    });
    assert.equal(profRes.status, 200);
    const updatedProf = profRes.body.user as AuthUser;
    assert.equal(updatedProf.id_grado, 3);
    assert.equal(updatedProf.especialidad, 'Física y Lógica');
  });

  it('rechaza datos inválidos en el servidor antes de persistir cambios', async () => {
    const shortName = await requestJson('/api/account', {
      method: 'PUT',
      bearerToken: studentToken,
      body: JSON.stringify({
        nombre: 'A',
        apellido: 'Vargas',
        email: studentEmailInitial,
        id_grado: 2,
      }),
    });
    assert.equal(shortName.status, 400);

    const invalidEmail = await requestJson('/api/account', {
      method: 'PUT',
      bearerToken: studentToken,
      body: JSON.stringify({
        nombre: 'Lucía Fernanda',
        apellido: 'Vargas Silva',
        email: 'no-es-correo',
        id_grado: 2,
      }),
    });
    assert.equal(invalidEmail.status, 400);

    const badGrado = await requestJson('/api/account', {
      method: 'PUT',
      bearerToken: studentToken,
      body: JSON.stringify({
        nombre: 'Lucía Fernanda',
        apellido: 'Vargas Silva',
        email: studentEmailInitial,
        id_grado: 999999,
      }),
    });
    assert.equal(badGrado.status, 400);

    const emptyEsp = await requestJson('/api/account', {
      method: 'PUT',
      bearerToken: profToken,
      body: JSON.stringify({
        nombre: 'Julián',
        apellido: 'Paredes',
        email: profEmail,
        id_grado: 3,
        especialidad: ' ',
      }),
    });
    assert.equal(emptyEsp.status, 400);
  });

  it('exige confirmar la contraseña actual para cambiar el correo electrónico y valida unicidad', async () => {
    // 1. Sin contraseña actual -> 400
    const missingPwd = await requestJson('/api/account', {
      method: 'PUT',
      bearerToken: studentToken,
      body: JSON.stringify({
        nombre: 'Lucía Fernanda',
        apellido: 'Vargas Silva',
        email: studentEmailUpdated,
        id_grado: 2,
      }),
    });
    assert.equal(missingPwd.status, 400);
    assert.equal(missingPwd.body.code, 'PASSWORD_REQUIRED_FOR_EMAIL');

    // 2. Contraseña incorrecta -> 403 y el correo no cambia
    const wrongPwd = await requestJson('/api/account', {
      method: 'PUT',
      bearerToken: studentToken,
      body: JSON.stringify({
        nombre: 'Lucía Fernanda',
        apellido: 'Vargas Silva',
        email: studentEmailUpdated,
        id_grado: 2,
        current_password: 'ClaveIncorrecta123',
      }),
    });
    assert.equal(wrongPwd.status, 403);
    assert.equal(wrongPwd.body.code, 'INVALID_CURRENT_PASSWORD');

    // 3. Correo duplicado de otra cuenta -> 409
    const dupEmail = await requestJson('/api/account', {
      method: 'PUT',
      bearerToken: studentToken,
      body: JSON.stringify({
        nombre: 'Lucía Fernanda',
        apellido: 'Vargas Silva',
        email: otherStudentEmail,
        id_grado: 2,
        current_password: initialPassword,
      }),
    });
    assert.equal(dupEmail.status, 409);
    assert.equal(dupEmail.body.code, 'EMAIL_TAKEN');

    // 4. Contraseña correcta y correo disponible -> 200 y persiste en minúsculas
    const okEmail = await requestJson('/api/account', {
      method: 'PUT',
      bearerToken: studentToken,
      body: JSON.stringify({
        nombre: 'Lucía Fernanda',
        apellido: 'Vargas Silva',
        email: `  ${studentEmailUpdated.toUpperCase()}  `,
        id_grado: 2,
        current_password: initialPassword,
      }),
    });
    assert.equal(okEmail.status, 200);
    assert.equal((okEmail.body.user as AuthUser).email, studentEmailUpdated);

    // Verificar login con el nuevo correo
    const loginNewEmail = await requestJson('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: studentEmailUpdated, password: initialPassword }),
    });
    assert.equal(loginNewEmail.status, 200);
  });

  it('permite cambiar la contraseña validando la clave actual, invalida sesiones previas y acepta la nueva clave', async () => {
    const oldToken = studentToken;

    const wrongCurrent = await requestJson('/api/account/password', {
      method: 'PUT',
      bearerToken: oldToken,
      body: JSON.stringify({
        current_password: 'NoEsLaClave',
        new_password: updatedPassword,
        confirm_password: updatedPassword,
      }),
    });
    assert.equal(wrongCurrent.status, 403);

    const mismatch = await requestJson('/api/account/password', {
      method: 'PUT',
      bearerToken: oldToken,
      body: JSON.stringify({
        current_password: initialPassword,
        new_password: updatedPassword,
        confirm_password: 'OtraClaveDiferente',
      }),
    });
    assert.equal(mismatch.status, 400);

    const okPwd = await requestJson('/api/account/password', {
      method: 'PUT',
      bearerToken: oldToken,
      body: JSON.stringify({
        current_password: initialPassword,
        new_password: updatedPassword,
        confirm_password: updatedPassword,
      }),
    });
    assert.equal(okPwd.status, 200);
    assert.ok(typeof okPwd.body.token === 'string');
    const freshToken = String(okPwd.body.token);

    // El token previo queda invalidado tras incrementar session_version
    const staleRes = await requestJson('/api/account', { bearerToken: oldToken });
    assert.equal(staleRes.status, 401);

    // El token nuevo sigue operando normalmente
    const freshRes = await requestJson('/api/account', { bearerToken: freshToken });
    assert.equal(freshRes.status, 200);

    // La contraseña anterior falla y la nueva funciona al iniciar sesión
    const loginOld = await requestJson('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: studentEmailUpdated, password: initialPassword }),
    });
    assert.equal(loginOld.status, 401);

    const loginNew = await requestJson('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: studentEmailUpdated, password: updatedPassword }),
    });
    assert.equal(loginNew.status, 200);
  });
});
