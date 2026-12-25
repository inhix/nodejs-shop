/** Page sizes in points (1/72 inch), and how many labels go across and down. */
const LAYOUTS = {
  'six to A4': { width: 595, height: 842, across: 2, down: 3 },
  '100 x 100 mm': { width: 283, height: 283, across: 1, down: 1 },
  A4: { width: 595, height: 842, across: 1, down: 1 },
} as const;

/**
 * A small PDF with a framed box of text per label, for the fake Nova Poshta (#440). Latin letters,
 * digits and spaces only. Never imported by the app.
 */
export function testPdf(
  labels: readonly (readonly string[])[],
  layout: keyof typeof LAYOUTS,
): Buffer {
  const { width, height, across, down } = LAYOUTS[layout];
  const perPage = across * down;
  const pages = Array.from({ length: Math.ceil(labels.length / perPage) }, (_, page) =>
    labels.slice(page * perPage, (page + 1) * perPage),
  );
  const [boxWidth, boxHeight] = [width / across, height / down];
  const draw = (lines: readonly string[], place: number) => {
    const x = (place % across) * boxWidth;
    const top = height - Math.floor(place / across) * boxHeight;
    const frame = `${String(x + 8)} ${String(top - boxHeight + 8)} ${String(boxWidth - 16)} ${String(boxHeight - 16)} re S`;
    const text = lines.map((line, row) => {
      return `BT /F1 16 Tf ${String(x + 24)} ${String(top - 48 - row * 28)} Td (${line}) Tj ET`;
    });
    return [frame, ...text].join('\n');
  };
  // Objects 1 to 3 are the catalog, the list of pages and the font; then two for each page.
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${String(pages.length)} /Kids [${pages.map((_, page) => `${String(4 + page * 2)} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...pages.flatMap((page, index) => {
      const content = page.map(draw).join('\n');
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${String(width)} ${String(height)}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${String(5 + index * 2)} 0 R >>`,
        `<< /Length ${String(content.length)} >>\nstream\n${content}\nendstream`,
      ];
    }),
  ];
  let file = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = file.length;
    file += `${String(index + 1)} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const table = offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  const size = String(objects.length + 1);
  file += `xref\n0 ${size}\n0000000000 65535 f \n${table}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${String(file.length)}\n%%EOF\n`;
  return Buffer.from(file, 'latin1');
}
