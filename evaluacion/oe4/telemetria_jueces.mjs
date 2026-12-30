#!/usr/bin/env node
/**
 * Refresca metadatos y recalcula OE4 sin ejecutar OpenCode ni consultar MongoDB.
 * exportar_sesiones.py lee SQLite en modo de solo lectura. Se conservan oe4-datos.json y
 * telemetria-jueces.json; se escriben sesiones-medicion.json y oe4-recalculado.json.
 * Uso: node evaluacion/oe4/telemetria_jueces.mjs [--database /ruta/opencode.db]
 * PYTHON_BIN permite elegir el intérprete (solo se usa la biblioteca estándar).
 */
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--database')) throw new Error('Uso: telemetria_jueces.mjs [--database /ruta/opencode.db]');
execFileSync(process.env.PYTHON_BIN || 'python3', [join(here, 'exportar_sesiones.py'), ...args], { stdio: 'inherit' });
execFileSync(process.execPath, [join(here, 'recalcular_oe4.mjs')], { stdio: 'inherit' });
