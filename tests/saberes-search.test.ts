import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import express from 'express';
import { attachAuth } from '../server/auth.ts';
import { db, initDatabase } from '../server/db.ts';
import { apiRouter } from '../server/routes.ts';
import { searchSaberesCatalog, type SaberSearchHit } from '../src/lib/saberesSearch.ts';
import type { SaberItem } from '../src/types.ts';

let server: http.Server;
let baseUrl = '';

const stamp = Date.now();
const testEmail = `search.est.${stamp}@aba.edu.co`;
let testUserId = 0;
let testEstId = 0;
let tokenStudent = '';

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

const sampleSaberes: SaberItem[] = [
  {
    id_saber: 1,
    titulo: 'Saber Contar 1 al 10',
    descripcion: 'Reconocimiento numérico básico',
    id_grado: 1,
    nombre_grado: 'Primero',
    seccion: 'A',
    videos: [
      {
        id_video: 1,
        titulo: 'Aprendiendo los números del 1 al 10',
        url_video: 'https://aba.edu.co/videos/num1.mp4',
        duracion_segundos: 180,
        id_saber: 1,
      },
    ],
    evaluaciones: [
      {
        id_evaluacion: 1,
        titulo: 'Evaluación de Conteo',
        instrucciones: 'Selecciona la respuesta correcta con la cantidad',
        id_saber: 1,
        ultimo_puntaje: { calificacion: 4.5, fecha_realizacion: '2026-11-10' },
      },
    ],
    preguntas_enunciados: ['¿Cuántas manzanas hay aquí: 🍎🍎🍎?'],
  },
  {
    id_saber: 3,
    titulo: 'Saber Colores Primarios',
    descripcion: 'Identificación de amarillo, azul y rojo',
    id_grado: 2,
    nombre_grado: 'Segundo',
    seccion: 'A',
    videos: [
      {
        id_video: 3,
        titulo: 'Los colores en la naturaleza',
        url_video: 'https://aba.edu.co/videos/colores.mp4',
        duracion_segundos: 150,
        id_saber: 3,
      },
    ],
    evaluaciones: [
      {
        id_evaluacion: 3,
        titulo: 'Evaluación de Colores',
        instrucciones: 'Selecciona el color correcto',
        id_saber: 3,
        ultimo_puntaje: null,
      },
    ],
    preguntas_enunciados: ['¿De qué color es un banano maduro?'],
  },
  {
    id_saber: 4,
    titulo: 'Saber Figuras Geométricas',
    descripcion: 'Círculo, cuadrado y triángulo',
    id_grado: 2,
    nombre_grado: 'Segundo',
    seccion: 'A',
    videos: [
      {
        id_video: 4,
        titulo: 'Conociendo el círculo y cuadrado',
        url_video: 'https://aba.edu.co/videos/figuras.mp4',
        duracion_segundos: 200,
        id_saber: 4,
      },
    ],
    evaluaciones: [
      {
        id_evaluacion: 4,
        titulo: 'Evaluación de Figuras',
        instrucciones: 'Identifica la figura geométrica',
        id_saber: 4,
        ultimo_puntaje: null,
      },
    ],
    preguntas_enunciados: ['¿Qué figura no tiene esquinas?'],
  },
  {
    id_saber: 5,
    titulo: 'Saber Sumas Básicas',
    descripcion: 'Sumas sencillas de un solo dígito',
    id_grado: 3,
    nombre_grado: 'Tercero',
    seccion: 'A',
    videos: [
      {
        id_video: 5,
        titulo: 'Cómo sumar usando manzanas',
        url_video: 'https://aba.edu.co/videos/sumas.mp4',
        duracion_segundos: 300,
        id_saber: 5,
      },
    ],
    evaluaciones: [
      {
        id_evaluacion: 5,
        titulo: 'Evaluación de Sumas',
        instrucciones: 'Resuelve las sumas simples',
        id_saber: 5,
        ultimo_puntaje: null,
      },
    ],
    preguntas_enunciados: ['¿Cuánto es 2 + 2?'],
  },
  {
    id_saber: 6,
    titulo: 'Saber El Abecedario',
    descripcion: 'Reconocimiento de consonantes',
    id_grado: 3,
    nombre_grado: 'Tercero',
    seccion: 'A',
    videos: [
      {
        id_video: 6,
        titulo: 'El abecedario divertido',
        url_video: 'https://aba.edu.co/videos/abc.mp4',
        duracion_segundos: 240,
        id_saber: 6,
      },
    ],
    evaluaciones: [
      {
        id_evaluacion: 6,
        titulo: 'Evaluación de Abecedario',
        instrucciones: 'Encuentra la letra que falta',
        id_saber: 6,
        ultimo_puntaje: null,
      },
    ],
    preguntas_enunciados: ['¿Qué letra sigue después de la A?'],
  },
  {
    id_saber: 8,
    titulo: 'Saber Silabas',
    descripcion: 'Formación de sílabas directas',
    id_grado: 4,
    nombre_grado: 'Cuarto',
    seccion: 'A',
    videos: [
      {
        id_video: 8,
        titulo: 'Combinando Ma-Me-Mi-Mo-Mu',
        url_video: 'https://aba.edu.co/videos/silabas.mp4',
        duracion_segundos: 190,
        id_saber: 8,
      },
    ],
    evaluaciones: [
      {
        id_evaluacion: 8,
        titulo: 'Evaluación de Sílabas',
        instrucciones: 'Completa la palabra con la sílaba correcta',
        id_saber: 8,
        ultimo_puntaje: null,
      },
    ],
    preguntas_enunciados: ['Completa: ___sa (para decir Mesa)'],
  },
  {
    id_saber: 9,
    titulo: 'Saber Animales',
    descripcion: 'Clasificación de animales domésticos',
    id_grado: 5,
    nombre_grado: 'Quinto',
    seccion: 'A',
    videos: [
      {
        id_video: 9,
        titulo: 'Mundo animal interactivo',
        url_video: 'https://aba.edu.co/videos/animales.mp4',
        duracion_segundos: 260,
        id_saber: 9,
      },
    ],
    evaluaciones: [
      {
        id_evaluacion: 9,
        titulo: 'Evaluación de Animales',
        instrucciones: 'Selecciona el animal correcto',
        id_saber: 9,
        ultimo_puntaje: null,
      },
    ],
    preguntas_enunciados: ['¿Cuál de estos es un animal doméstico?'],
  },
];

describe('Buscador inteligente de Saberes (taxonomía, sinónimos, preguntas y tolerancia a errores)', () => {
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
        nombre: 'Sofía',
        apellido: 'BuscadorTest',
        email: testEmail,
        password: 'Password123!',
        id_grado: 1,
      }),
    });
    assert.equal(reg.status, 201);
    const user = reg.body.user as { id_usuario: number; id_estudiante: number };
    testUserId = user.id_usuario;
    testEstId = user.id_estudiante;
    tokenStudent = String(reg.body.token);

    // Registrar una evaluación completada (id_evaluacion = 1) para probar filtro por estado
    db.prepare(
      'INSERT INTO puntaje (id_usuario, id_estudiante, id_evaluacion, calificacion, fecha_realizacion) VALUES (?, ?, ?, ?, ?)'
    ).run(testUserId, testEstId, 1, 4.75, '2026-11-15');
  });

  after(async () => {
    if (testUserId) {
      db.prepare('DELETE FROM puntaje WHERE id_usuario = ?').run(testUserId);
      db.prepare('DELETE FROM usuario WHERE id_usuario = ?').run(testUserId);
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('normaliza tildes y mayúsculas en consultas directas', () => {
    const res = searchSaberesCatalog({ saberes: sampleSaberes, query: 'sílabas' });
    assert.equal(res.usedFuzzyFallback, false);
    assert.ok(res.hits.length >= 1);
    assert.equal(res.hits[0].saber.id_saber, 8);
  });

  it('expande sinónimos educativos del dominio (ej. "alfabeto" -> "Saber El Abecedario")', () => {
    const res = searchSaberesCatalog({ saberes: sampleSaberes, query: 'alfabeto' });
    assert.ok(res.hits.length >= 1);
    assert.equal(res.hits[0].saber.id_saber, 6);
    assert.equal(res.hits[0].matchType, 'sinonimo');
  });

  it('responde consultas en lenguaje natural y prioriza coincidencia múltiple en recursos', () => {
    const res = searchSaberesCatalog({
      saberes: sampleSaberes,
      query: '¿Cómo sumar con manzanas?',
    });
    assert.ok(res.hits.length >= 1);
    assert.equal(res.hits[0].saber.id_saber, 5);
    assert.equal(res.hits[0].matchedVideoId, 5);
  });

  it('encuentra saberes por enunciados de preguntas asociadas (ej. "banano")', () => {
    const res = searchSaberesCatalog({ saberes: sampleSaberes, query: 'banano' });
    assert.ok(res.hits.length >= 1);
    assert.equal(res.hits[0].saber.id_saber, 3);
    assert.equal(res.hits[0].matchType, 'recurso');
    assert.ok(res.hits[0].matchContext?.includes('banano'));
  });

  it('corrige errores tipográficos con Damerau-Levenshtein y genera sugerencia "didYouMean"', () => {
    const res = searchSaberesCatalog({ saberes: sampleSaberes, query: 'animles' });
    assert.equal(res.usedFuzzyFallback, true);
    assert.equal(res.didYouMean, 'animales');
    assert.ok(res.hits.length >= 1);
    assert.equal(res.hits[0].saber.id_saber, 9);
    assert.equal(res.hits[0].matchType, 'aproximado');
  });

  it('aplica filtros facetados por categoría, grado y estado de evaluación', () => {
    const onlyCompleted = searchSaberesCatalog({
      saberes: sampleSaberes,
      query: '',
      estado: 'completados',
    });
    assert.equal(onlyCompleted.hits.length, 1);
    assert.equal(onlyCompleted.hits[0].saber.id_saber, 1);

    const mathGrade3 = searchSaberesCatalog({
      saberes: sampleSaberes,
      query: '',
      idGrado: 3,
      categoria: 'Matemáticas y Lógica',
    });
    assert.equal(mathGrade3.hits.length, 1);
    assert.equal(mathGrade3.hits[0].saber.id_saber, 5);
  });

  it('GET /api/saberes/buscar exige autenticación', async () => {
    const res = await requestJson('/api/saberes/buscar?q=vocales');
    assert.equal(res.status, 401);
  });

  it('GET /api/saberes/buscar devuelve resultados ordenados, sugerencias y sin exponer respuestas correctas', async () => {
    const synRes = await requestJson('/api/saberes/buscar?q=alfabeto', {
      bearerToken: tokenStudent,
    });
    assert.equal(synRes.status, 200);
    const hitsSyn = synRes.body.resultados as SaberSearchHit[];
    assert.ok(hitsSyn.length >= 1);
    assert.equal(hitsSyn[0].saber.id_saber, 6);

    const typoRes = await requestJson('/api/saberes/buscar?q=triagulo', {
      bearerToken: tokenStudent,
    });
    assert.equal(typoRes.status, 200);
    assert.equal(typoRes.body.used_fuzzy_fallback, true);
    assert.equal(typoRes.body.did_you_mean, 'triangulo');
    const hitsTypo = typoRes.body.resultados as SaberSearchHit[];
    assert.equal(hitsTypo[0].saber.id_saber, 4);

    const completedRes = await requestJson('/api/saberes/buscar?estado=completados', {
      bearerToken: tokenStudent,
    });
    assert.equal(completedRes.status, 200);
    const hitsCompleted = completedRes.body.resultados as SaberSearchHit[];
    assert.equal(hitsCompleted.length, 1);
    assert.equal(hitsCompleted[0].saber.id_saber, 1);

    // Seguridad: nunca filtrar opcion_correcta ni explicacion de respuesta_correcta
    const serialized = JSON.stringify(synRes.body);
    assert.equal(serialized.includes('opcion_correcta'), false);
  });
});
