import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  computeSessionLimitStatus,
  parseCustomDurationMs,
  SESSION_LIMIT_WARNING_MS,
} from '../src/lib/sessionLimit.ts';

describe('Cronómetro de tiempo límite de sesión', () => {
  it('define el umbral de aviso exactamente en 1 minuto y 30 segundos (90,000 ms)', () => {
    assert.equal(SESSION_LIMIT_WARNING_MS, 90_000);
  });

  it('no muestra aviso cuando falta más de 1 min y 30 s, activa el aviso al llegar a 1 min y 30 s y expira en 0', () => {
    const endsAt = 1_000_000;

    // Faltan 91 segundos -> activo sin aviso
    const beforeWarn = computeSessionLimitStatus(endsAt, endsAt - 91_000);
    assert.equal(beforeWarn.active, true);
    assert.equal(beforeWarn.remainingMs, 91_000);
    assert.equal(beforeWarn.shouldWarn, false);
    assert.equal(beforeWarn.isExpired, false);

    // Faltan exactamente 1 min y 30 s (90,000 ms) -> activa aviso
    const exactWarn = computeSessionLimitStatus(endsAt, endsAt - 90_000);
    assert.equal(exactWarn.active, true);
    assert.equal(exactWarn.remainingMs, 90_000);
    assert.equal(exactWarn.shouldWarn, true);
    assert.equal(exactWarn.isExpired, false);

    // Falta 1 segundo -> mantiene aviso sin expirar
    const lastSecond = computeSessionLimitStatus(endsAt, endsAt - 1_000);
    assert.equal(lastSecond.shouldWarn, true);
    assert.equal(lastSecond.isExpired, false);

    // Tiempo cumplido -> expira para cerrar sesión automáticamente
    const expired = computeSessionLimitStatus(endsAt, endsAt);
    assert.equal(expired.active, true);
    assert.equal(expired.remainingMs, 0);
    assert.equal(expired.shouldWarn, false);
    assert.equal(expired.isExpired, true);
  });

  it('valida correctamente duraciones personalizadas en minutos y segundos', () => {
    assert.equal(parseCustomDurationMs(2, 30), 150_000);
    assert.equal(parseCustomDurationMs(0, 45), 45_000);
    assert.equal(parseCustomDurationMs(0, 0), null);
    assert.equal(parseCustomDurationMs(-1, 10), null);
    assert.equal(parseCustomDurationMs(1, 60), null);
  });
});
