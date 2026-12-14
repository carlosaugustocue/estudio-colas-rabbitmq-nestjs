import { html, type SafeHtml } from '@nestjs/mail';
import type { EmailDraft } from '../../domain/ports.js';

/**
 * Maqueta el correo. `html` escapa cada valor interpolado: un nombre como
 * `<script>` llega como texto, nunca como HTML.
 */
export const renderEmail = (email: EmailDraft): SafeHtml =>
  html`<!doctype html>
    <html lang="es">
      <body
        style="margin:0;padding:24px;background:#f4efe6;font-family:Georgia,serif;color:#2b2118"
      >
        <table
          role="presentation"
          width="100%"
          style="max-width:560px;margin:0 auto;background:#fffdf8;border:1px solid #e3d8c3"
        >
          <tr>
            <td
              style="padding:20px 28px;border-bottom:3px solid #8a3b12;font-size:14px;letter-spacing:2px;text-transform:uppercase"
            >
              Librería
            </td>
          </tr>
          <tr>
            <td style="padding:28px">
              <h1 style="margin:0 0 16px;font-size:24px;font-weight:normal">
                ${email.heading}
              </h1>
              ${email.paragraphs.map((p) => html`<p style="margin:0 0 12px;font-size:16px;line-height:1.5">${p}</p>`)}
              ${email.action
                ? html`<p style="margin:24px 0 12px">
                      <a
                        href="${email.action.url}"
                        style="display:inline-block;padding:12px 22px;background:#8a3b12;color:#fffdf8;text-decoration:none;font-size:16px"
                        >${email.action.label}</a
                      >
                    </p>
                    <p style="margin:0;font-size:13px;color:#7a6a55;word-break:break-all">
                      Si el botón no funciona, copia este enlace: ${email.action.url}
                    </p>`
                : ''}
            </td>
          </tr>
          <tr>
            <td style="padding:16px 28px;font-size:12px;color:#7a6a55">
              Este es un correo automático; no respondas a esta dirección.
            </td>
          </tr>
        </table>
      </body>
    </html>`;
