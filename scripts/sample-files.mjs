// Test files made on the spot, so none is stored in the repository.

// A PDF with one line of text in each page.
export function manyPages(count, text, padding = 0) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${count} /Kids [${Array.from({ length: count }, (_, i) => `${4 + i * 2} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  for (let page = 1; page <= count; page++) {
    const lines = text(page)
      .split("\n")
      .map((line) => `(${line.replace(/[\\()]/g, "\\$&")}) Tj T*`);
    // A comment gives the page the weight that images would have.
    const content = `BT /F1 10 Tf 12 TL 40 780 Td ${lines.join(" ")} ET\n%${"x".repeat(padding)}`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length + 2} 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    );
  }
  const parts = ["%PDF-1.4\n"];
  let at = parts[0].length;
  const offsets = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(at);
    const part = `${index + 1} 0 obj\n${object}\nendobj\n`;
    parts.push(part);
    at += part.length;
  }
  parts.push(
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => String(offset).padStart(10, "0") + " 00000 n \n").join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${at}\n%%EOF\n`,
  );
  return Buffer.concat(parts.map((part) => Buffer.from(part, "latin1")));
}
