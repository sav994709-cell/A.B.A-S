export interface PasswordResetEmailPayload {
  to: string;
  nombre: string;
  resetUrl: string;
  expiresMinutes: number;
}

export interface AdminErrorEmailPayload {
  to: string;
  adminNombre: string;
  reportId: number;
  tipoAviso: 'nuevo_reporte' | 'reapertura' | 'umbral_repeticion';
  titulo: string;
  resumen: string;
  gravedad: string;
  origen: 'usuario' | 'sistema';
  reportante: string;
  pantalla: string;
  ocurridoEnUtc: string;
  ocurrenciasCount: number;
}

export interface SentEmailRecord {
  to: string;
  subject: string;
  resetUrl: string;
  kind?: 'password_reset' | 'error_alert';
  reportId?: number;
  summary?: string;
  sentAt: string;
  provider: 'resend' | 'dev-preview';
}

const devOutbox: SentEmailRecord[] = [];

export function getDevOutbox(): SentEmailRecord[] {
  return devOutbox;
}

export function clearDevOutbox(): void {
  devOutbox.length = 0;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function sendPasswordResetEmail(payload: PasswordResetEmailPayload): Promise<void> {
  const subject = 'Restablece tu contraseña en A.B.A.';
  const safeNombre = escapeHtml(payload.nombre);
  const safeResetUrl = escapeHtml(payload.resetUrl);
  const html = `
    <div style="font-family: 'Plus Jakarta Sans', Arial, sans-serif; color: #191c1e; max-width: 520px; margin: 0 auto;">
      <h2 style="color: #1e40af;">Recuperación de contraseña — A.B.A.</h2>
      <p>Hola ${safeNombre},</p>
      <p>Recibimos una solicitud para restablecer la contraseña de tu cuenta en la Plataforma Educativa A.B.A.</p>
      <p>Este enlace es de <strong>un solo uso</strong> y caduca en <strong>${payload.expiresMinutes} minutos</strong>:</p>
      <p style="margin: 24px 0;">
        <a href="${safeResetUrl}" style="background:#4f46e5;color:#ffffff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:600;">
          Definir nueva contraseña
        </a>
      </p>
      <p style="font-size: 13px; color: #444653;">Si no solicitaste este cambio, puedes ignorar este mensaje. Tu contraseña actual seguirá funcionando.</p>
    </div>
  `;

  const resendApiKey = process.env.RESEND_API_KEY;
  const mailFrom = process.env.MAIL_FROM || 'A.B.A. Plataforma Educativa <no-reply@aba.edu.co>';

  if (resendApiKey) {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: mailFrom,
        to: [payload.to],
        subject,
        html,
      }),
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => 'Error desconocido');
      console.error('Error enviando correo con Resend:', errorText);
    }
    return;
  }

  // Modo desarrollo / sandbox sin proveedor SMTP configurado
  devOutbox.unshift({
    to: payload.to,
    subject,
    resetUrl: payload.resetUrl,
    kind: 'password_reset',
    sentAt: new Date().toISOString(),
    provider: 'dev-preview',
  });
  if (devOutbox.length > 20) {
    devOutbox.length = 20;
  }

  if (process.env.NODE_ENV !== 'test') {
    console.info(`[A.B.A. Mail Preview] Para: ${payload.to} | Enlace de restablecimiento: ${payload.resetUrl}`);
  }
}

export async function sendAdminErrorNotificationEmail(payload: AdminErrorEmailPayload): Promise<void> {
  const tipoLabel =
    payload.tipoAviso === 'reapertura'
      ? 'Reapertura de error'
      : payload.tipoAviso === 'umbral_repeticion'
        ? `Alerta de repetición (${payload.ocurrenciasCount}x)`
        : 'Nuevo reporte de error';
  const gravedadUpper = payload.gravedad.toUpperCase();
  const subject = `[A.B.A. · ${gravedadUpper}] ${tipoLabel}: ${payload.titulo.slice(0, 72)}`;

  const html = `
    <div style="font-family: 'Plus Jakarta Sans', Arial, sans-serif; color: #191c1e; max-width: 560px; margin: 0 auto;">
      <h2 style="color: #ba1a1a;">${escapeHtml(tipoLabel)} — Gravedad: ${escapeHtml(gravedadUpper)}</h2>
      <p>Hola ${escapeHtml(payload.adminNombre)},</p>
      <p>Se ha registrado un incidente en la plataforma que requiere atención:</p>
      <table style="width:100%; border-collapse: collapse; font-size: 13px; margin: 16px 0;">
        <tr><td style="padding:6px 8px; border:1px solid #e2e8f0; font-weight:600;">Qué ocurrió</td><td style="padding:6px 8px; border:1px solid #e2e8f0;">${escapeHtml(payload.resumen)}</td></tr>
        <tr><td style="padding:6px 8px; border:1px solid #e2e8f0; font-weight:600;">Origen / Reportante</td><td style="padding:6px 8px; border:1px solid #e2e8f0;">${escapeHtml(payload.origen === 'usuario' ? `Usuario (${payload.reportante})` : 'Automático del sistema')}</td></tr>
        <tr><td style="padding:6px 8px; border:1px solid #e2e8f0; font-weight:600;">Pantalla / Contexto</td><td style="padding:6px 8px; border:1px solid #e2e8f0;">${escapeHtml(payload.pantalla || 'No especificada')}</td></tr>
        <tr><td style="padding:6px 8px; border:1px solid #e2e8f0; font-weight:600;">Fecha (UTC)</td><td style="padding:6px 8px; border:1px solid #e2e8f0;">${escapeHtml(payload.ocurridoEnUtc)}</td></tr>
        <tr><td style="padding:6px 8px; border:1px solid #e2e8f0; font-weight:600;">Ocurrencias agrupadas</td><td style="padding:6px 8px; border:1px solid #e2e8f0;">${payload.ocurrenciasCount}</td></tr>
      </table>
      <p style="font-size: 12px; color: #444653;">Ingresa al Panel de Administración → Errores y Fallos (Reporte #${payload.reportId}) para revisarlo y actualizar su estado.</p>
    </div>
  `;

  const resendApiKey = process.env.RESEND_API_KEY;
  const mailFrom = process.env.MAIL_FROM || 'A.B.A. Plataforma Educativa <no-reply@aba.edu.co>';

  if (resendApiKey) {
    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: mailFrom,
          to: [payload.to],
          subject,
          html,
        }),
      });
      if (!response.ok) {
        const errorText = await response.text().catch(() => 'Error desconocido');
        console.error('Error enviando alerta de error con Resend:', errorText);
      }
    } catch (err) {
      console.error('Error de red enviando alerta con Resend:', err);
    }
    return;
  }

  devOutbox.unshift({
    to: payload.to,
    subject,
    resetUrl: '',
    kind: 'error_alert',
    reportId: payload.reportId,
    summary: payload.resumen,
    sentAt: new Date().toISOString(),
    provider: 'dev-preview',
  });
  if (devOutbox.length > 20) {
    devOutbox.length = 20;
  }
}
