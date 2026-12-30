#!/usr/bin/env node
/**
 * build-pdf.mjs
 *
 * Convierte ARQUITECTURA.md en ARQUITECTURA.pdf con los diagramas Mermaid y
 * PlantUML renderizados a SVG.
 *
 * Pipeline:
 *   1. Lee el Markdown.
 *   2. Extrae cada bloque ```mermaid``` y ```plantuml``` y lo renderiza a SVG
 *      vía Kroki.io (POST texto plano).
 *   3. Convierte el Markdown restante a HTML (renderer mínimo, sin dependencias).
 *   4. Arma un HTML con portada, índice y estilos de impresión.
 *   5. Imprime a PDF con Google Chrome headless (--print-to-pdf).
 *
 * Uso:
 *   node .opencode/tools/docs/build-pdf.mjs [--in ARQUITECTURA.md] [--out ARQUITECTURA.pdf]
 *
 * Requiere: conexión a internet (Kroki) y `google-chrome` en el PATH.
 */

import { readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../../..");

const KROKI = "https://kroki.io";
const TMP_DIR = join(REPO_ROOT, ".opencode/tools/docs/.build");

function parseArgs(argv) {
  const args = { in: "ARQUITECTURA.md", out: "ARQUITECTURA.pdf" };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--in") args.in = argv[++i];
    else if (argv[i] === "--out") args.out = argv[++i];
  }
  return args;
}

function esc(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function inline(s) {
  let t = esc(s);
  t = t.replace(/`([^`]+)`/g, "<code>$1</code>");
  t = t.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  t = t.replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>");
  t = t.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');
  return t;
}

async function renderKroki(type, source) {
  const url = `${KROKI}/${type}/svg`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: source,
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Kroki ${type} ${res.status}: ${body.slice(0, 200)}`);
  }
  let svg = await res.text();
  // Asegura escalado responsivo dentro del PDF.
  svg = svg.replace(/<svg([^>]*?)\swidth="[^"]*"/, "<svg$1");
  svg = svg.replace(/<svg([^>]*?)\sheight="[^"]*"/, "<svg$1");
  if (!/style="/.test(svg.slice(0, 400))) {
    svg = svg.replace(/<svg/, '<svg style="max-width:100%;height:auto;"');
  }
  return svg;
}

async function buildHtml(md) {
  const lines = md.split("\n");
  const html = [];
  const toc = [];
  let i = 0;
  let inCode = false;
  let diagramCount = 0;

  const flushParagraph = (buf) => {
    if (buf.length) {
      html.push(`<p>${inline(buf.join(" "))}</p>`);
      buf.length = 0;
    }
  };
  const para = [];

  function slug(text, n) {
    const base = text
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    return `${base || "sec"}-${n}`;
  }

  while (i < lines.length) {
    const line = lines[i];

    // Bloques de código / diagramas
    const fence = line.match(/^```(\w+)?\s*$/);
    if (fence) {
      const lang = (fence[1] || "").toLowerCase();
      const body = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        body.push(lines[i]);
        i++;
      }
      i++; // cierra fence
      const src = body.join("\n");
      if (lang === "mermaid" || lang === "plantuml") {
        diagramCount++;
        process.stderr.write(`  - diagrama ${diagramCount} (${lang})... `);
        try {
          const svg = await renderKroki(lang, src);
          html.push(`<figure class="diagram">${svg}</figure>`);
          process.stderr.write("ok\n");
        } catch (e) {
          process.stderr.write(`FALLO: ${e.message}\n`);
          html.push(
            `<figure class="diagram error"><pre>${esc(src)}</pre><figcaption>No se pudo renderizar: ${esc(e.message)}</figcaption></figure>`,
          );
        }
      } else {
        html.push(`<pre class="code">${esc(src)}</pre>`);
      }
      continue;
    }

    // Encabezados
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      flushParagraph(para);
      const level = h[1].length;
      const text = h[2].trim();
      const id = slug(text, toc.length + 1);
      if (level <= 3) toc.push({ level, text, id });
      html.push(`<h${level} id="${id}">${inline(text)}</h${level}>`);
      i++;
      continue;
    }

    // Línea horizontal
    if (/^---+\s*$/.test(line)) {
      flushParagraph(para);
      html.push("<hr/>");
      i++;
      continue;
    }

    // Tablas
    if (/^\|/.test(line) && i + 1 < lines.length && /^\|[\s:|-]+\|/.test(lines[i + 1])) {
      flushParagraph(para);
      const headerCells = line
        .replace(/^\||\|$/g, "")
        .split("|")
        .map((c) => c.trim());
      i += 2;
      const rows = [];
      while (i < lines.length && /^\|/.test(lines[i])) {
        rows.push(
          lines[i]
            .replace(/^\||\|$/g, "")
            .split("|")
            .map((c) => c.trim()),
        );
        i++;
      }
      html.push("<table>");
      html.push(
        `<thead><tr>${headerCells.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead>`,
      );
      html.push("<tbody>");
      for (const r of rows) {
        html.push(`<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`);
      }
      html.push("</tbody></table>");
      continue;
    }

    // Citas
    if (/^>\s?/.test(line)) {
      flushParagraph(para);
      const quote = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        quote.push(lines[i].replace(/^>\s?/, ""));
        i++;
      }
      html.push(`<blockquote>${inline(quote.join(" "))}</blockquote>`);
      continue;
    }

    // Listas
    if (/^\s*-\s+/.test(line)) {
      flushParagraph(para);
      const items = [];
      while (i < lines.length && /^\s*-\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*-\s+/, ""));
        i++;
      }
      html.push(`<ul>${items.map((t) => `<li>${inline(t)}</li>`).join("")}</ul>`);
      continue;
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      flushParagraph(para);
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ""));
        i++;
      }
      html.push(`<ol>${items.map((t) => `<li>${inline(t)}</li>`).join("")}</ol>`);
      continue;
    }

    // Línea vacía
    if (/^\s*$/.test(line)) {
      flushParagraph(para);
      i++;
      continue;
    }

    para.push(line.trim());
    i++;
  }
  flushParagraph(para);

  // Índice
  const tocHtml = toc
    .map(
      (t) =>
        `<li class="lvl-${t.level}"><a href="#${t.id}">${esc(t.text)}</a></li>`,
    )
    .join("");

  const titleMatch = md.match(/^#\s+(.*)$/m);
  const title = titleMatch ? titleMatch[1].trim() : "Arquitectura";

  return { title, tocHtml, body: html.join("\n"), diagramCount };
}

function pageCss() {
  return `
  @page { size: A4; margin: 18mm 15mm 18mm 15mm; }
  * { box-sizing: border-box; }
  body {
    font-family: "Segoe UI", "Helvetica Neue", Arial, sans-serif;
    color: #1c2530; line-height: 1.5; font-size: 11pt; margin: 0;
  }
  h1 { font-size: 22pt; color: #6b5b95; border-bottom: 3px solid #6b5b95; padding-bottom: 6px; }
  h2 { font-size: 16pt; color: #2c3e50; margin-top: 26px; border-bottom: 1px solid #d0d7de; padding-bottom: 4px; page-break-after: avoid; }
  h3 { font-size: 13pt; color: #a35c0f; margin-top: 20px; page-break-after: avoid; }
  h4 { font-size: 11.5pt; color: #444; page-break-after: avoid; }
  p { margin: 8px 0; }
  code { background: #f2f3f5; padding: 1px 5px; border-radius: 4px; font-family: "Consolas", "Menlo", monospace; font-size: 9.5pt; }
  pre.code { background: #f6f8fa; border: 1px solid #d0d7de; border-radius: 6px; padding: 10px; overflow-x: auto; font-size: 9pt; }
  table { border-collapse: collapse; width: 100%; margin: 10px 0; font-size: 9.5pt; page-break-inside: avoid; }
  th, td { border: 1px solid #c9d1d9; padding: 6px 8px; text-align: left; vertical-align: top; }
  th { background: #f0f3f7; }
  tr:nth-child(even) td { background: #fafbfc; }
  blockquote { border-left: 4px solid #e8871e; background: #fff8ef; margin: 10px 0; padding: 8px 14px; color: #5a4a33; }
  ul, ol { margin: 8px 0 8px 4px; padding-left: 22px; }
  li { margin: 3px 0; }
  hr { border: none; border-top: 1px solid #e1e4e8; margin: 22px 0; }
  figure.diagram {
    margin: 12px 0; padding: 10px; text-align: center;
    border: 1px solid #e1e4e8; border-radius: 8px; background: #fff;
    page-break-inside: avoid;
  }
  figure.diagram svg { max-width: 100% !important; max-height: 205mm !important; width: auto !important; height: auto !important; }
  figure.diagram.error { border-color: #c0392b; background: #fff5f5; }
  .cover { text-align: center; padding-top: 70px; page-break-after: always; }
  .cover h1 { border: none; font-size: 30pt; color: #6b5b95; margin-bottom: 4px; }
  .cover .sub { font-size: 13pt; color: #555; margin-top: 0; }
  .cover .meta { margin-top: 60px; color: #777; font-size: 10pt; }
  .toc { page-break-after: always; }
  .toc h2 { color: #6b5b95; }
  .toc ul { list-style: none; padding-left: 0; }
  .toc li { margin: 4px 0; }
  .toc li.lvl-2 { padding-left: 0; font-weight: 600; }
  .toc li.lvl-3 { padding-left: 20px; font-weight: 400; font-size: 10pt; }
  .toc a { text-decoration: none; color: #2c3e50; }
  `;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const inPath = resolve(REPO_ROOT, args.in);
  const outPath = resolve(REPO_ROOT, args.out);

  process.stderr.write(`Leyendo ${inPath}\n`);
  const md = readFileSync(inPath, "utf8");

  process.stderr.write("Renderizando diagramas vía Kroki...\n");
  const { title, tocHtml, body, diagramCount } = await buildHtml(md);

  const date = new Date().toLocaleDateString("es-EC", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });

  const htmlDoc = `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8"/>
<title>${esc(title)}</title>
<style>${pageCss()}</style>
</head>
<body>
<section class="cover">
  <h1>${esc(title)}</h1>
  <p class="sub">Sistema multiagente 4SRS-MSLA + SoaML</p>
  <p class="meta">Documento generado automáticamente<br/>${esc(date)}<br/>${diagramCount} diagramas renderizados</p>
</section>
<section class="toc">
  <h2>Indice</h2>
  <ul>${tocHtml}</ul>
</section>
<main>${body}</main>
</body>
</html>`;

  mkdirSync(TMP_DIR, { recursive: true });
  const htmlPath = join(TMP_DIR, "arquitectura.html");
  writeFileSync(htmlPath, htmlDoc, "utf8");

  process.stderr.write("Imprimiendo PDF con Google Chrome...\n");
  const chrome = process.env.CHROME_BIN || "google-chrome";
  execFileSync(
    chrome,
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--no-pdf-header-footer",
      `--print-to-pdf=${outPath}`,
      `file://${htmlPath}`,
    ],
    { stdio: "inherit" },
  );

  rmSync(TMP_DIR, { recursive: true, force: true });
  process.stderr.write(`PDF generado: ${outPath}\n`);
}

main().catch((e) => {
  console.error(`\nError: ${e.message}`);
  process.exit(1);
});
