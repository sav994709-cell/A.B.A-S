import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeTimelineSegment,
  getLessonPlanForVideo,
  resolveDidacticTopic,
} from '../src/lib/didacticLessons.ts';

describe('Cápsulas educativas audiovisuales (progresión y causa-efecto)', () => {
  it('resuelve el tema didáctico correcto para los saberes del catálogo', () => {
    assert.equal(
      resolveDidacticTopic({
        id_video: 5,
        titulo: 'Cómo sumar usando manzanas',
        saber_titulo: 'Saber Sumas Básicas',
        url_video: 'https://aba.edu.co/videos/sumas.mp4',
      }),
      'sumas'
    );
    assert.equal(
      resolveDidacticTopic({
        id_video: 7,
        titulo: 'Restando juguetes',
        saber_titulo: 'Saber Restas sencillas',
        url_video: 'https://aba.edu.co/videos/restas.mp4',
      }),
      'restas'
    );
    assert.equal(
      resolveDidacticTopic({
        id_video: 10,
        titulo: '¿Qué hora es en el reloj?',
        saber_titulo: 'Saber Las Horas',
        url_video: 'https://aba.edu.co/videos/reloj.mp4',
      }),
      'reloj'
    );
  });

  it('estructura cada video en 3 actos progresivos (Contexto -> Cómo cambia -> Resultado)', () => {
    const plan = getLessonPlanForVideo({
      id_video: 5,
      titulo: 'Cómo sumar usando manzanas',
      saber_titulo: 'Saber Sumas Básicas',
      url_video: 'https://aba.edu.co/videos/sumas.mp4',
    });

    assert.equal(plan.scenes.length, 3);
    assert.equal(plan.scenes[0].id, 'contexto');
    assert.equal(plan.scenes[1].id, 'mecanismo');
    assert.equal(plan.scenes[2].id, 'aplicacion');
  });

  it('calcula correctamente el acto y progreso normalizado a lo largo de la línea de tiempo', () => {
    const plan = getLessonPlanForVideo({
      id_video: 3,
      titulo: 'Los colores en la naturaleza',
      saber_titulo: 'Saber Colores Primarios',
      url_video: 'https://aba.edu.co/videos/colores.mp4',
    });

    const start = computeTimelineSegment(plan, 0, 150);
    assert.equal(start.sceneIndex, 0);
    assert.equal(start.sceneProgress, 0);

    const middle = computeTimelineSegment(plan, 75, 150);
    assert.equal(middle.sceneIndex, 1);
    assert.ok(middle.sceneProgress > 0.45 && middle.sceneProgress < 0.55);

    const end = computeTimelineSegment(plan, 150, 150);
    assert.equal(end.sceneIndex, 2);
    assert.equal(end.sceneProgress, 1);
    assert.equal(end.overallProgress, 1);
  });
});
