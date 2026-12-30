#!/usr/bin/env python3
"""Compara las palabras de las fuentes originales con las convertidas (R1-14). Solo lectura; requiere pdftotext.

El audio se contrasta con el guion de la entrevista de forma orientativa: quien habla no lee literalmente.
Uso: python3 comprobar_conversion.py
"""
import difflib
import re
import subprocess
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
BASE = HERE.parents[1] / "gestion-laboratorios-final"
SCRIPT = next(p for p in (HERE / "guion-entrevista-laboratorista.txt", HERE.parents[2] / "dominios/guion-F3-audio.txt") if p.exists())


def words(text):
    return re.findall(r"\w+", text.lower())


def docx(path):
    xml = zipfile.ZipFile(path).read("word/document.xml").decode()
    return " ".join("".join(re.findall(r"<w:t[^>]*>([^<]*)</w:t>", p)) for p in re.findall(r"<w:p[ >].*?</w:p>", xml, re.S))


for src in sorted((BASE / "refs").iterdir()):
    out = words((BASE / "docs" / (src.stem + ".md")).read_text())
    if src.suffix == ".mp4":
        lines = [l for l in SCRIPT.read_text().splitlines() if re.match(r"(Entrevistador|Laboratorista):", l)]
        ref = words(" ".join(l.split(":", 1)[1] for l in lines))
        ratio = difflib.SequenceMatcher(None, ref, out, autojunk=False).ratio()
        print(f"{src.name}: {len(ref)} palabras en el guion, {len(out)} transcritas, similitud {ratio:.2f} (orientativa)")
        continue
    ref = words(docx(src) if src.suffix == ".docx" else subprocess.run(["pdftotext", src, "-"], capture_output=True, text=True, check=True).stdout
                if src.suffix == ".pdf" else src.read_text())
    same = sorted(ref) == sorted(out)
    print(f"{src.name}: {len(ref)} palabras, {'todas conservadas' if same else 'HAY DIFERENCIAS'}")
