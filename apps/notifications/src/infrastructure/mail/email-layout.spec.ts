import { describe, expect, it } from 'vitest';
import { renderEmail } from './email-layout.js';

describe('maqueta del correo', () => {
  it('el botón lleva el enlace y todo valor interpolado queda escapado', () => {
    const rendered = String(
      renderEmail({
        to: 'ana@libros.co',
        subject: 'Prueba',
        heading: 'Hola, <b>Ana</b>',
        paragraphs: ['Texto'],
        action: {
          label: 'Confirmar',
          url: 'https://libreria.example/cuenta?token=abc"><script>x</script>',
        },
      }),
    );
    expect(rendered).toContain('Hola, &lt;b&gt;Ana&lt;/b&gt;');
    expect(rendered).not.toContain('<script>x</script>');
    expect(rendered).toContain('href="https://libreria.example/cuenta?token=abc&quot;');
  });
});
