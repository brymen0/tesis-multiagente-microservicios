"""Exporta únicamente metadatos de medición desde OpenCode, con SQLite en modo de solo lectura.

No ejecuta agentes ni comandos de OpenCode, no consulta MongoDB y no copia conversaciones.
La raíz identifica la ejecución; sus descendientes se recorren por parent_id. Los jueces
se identifican por el agente r-validador, los modelos esperados y una ventana explícita.
"""
import argparse
import datetime as dt
import hashlib
import json
import sqlite3
from pathlib import Path

ROOT_SESSION = "ses_df2c39797ffeABdHT5sB7Ukpkv"
HERE = Path(__file__).resolve().parent


def exportar(database, salida):
    con = sqlite3.connect(Path(database).resolve().as_uri() + "?mode=ro", uri=True)
    con.execute("PRAGMA query_only=ON")
    con.row_factory = sqlite3.Row
    root = con.execute("SELECT directory FROM session WHERE id=?", (ROOT_SESSION,)).fetchone()
    if root is None:
        raise ValueError("No existe la sesión raíz de la corrida evaluada")
    ids = [ROOT_SESSION]
    for sid in ids:
        ids.extend(r[0] for r in con.execute("SELECT id FROM session WHERE parent_id=? ORDER BY id", (sid,)))
    if len(ids) != len(set(ids)):
        raise ValueError("Sesiones repetidas en el árbol de ejecución")
    since = int(dt.datetime(2026, 11, 24, 16, tzinfo=dt.timezone.utc).timestamp() * 1000)
    until = int(dt.datetime(2026, 11, 24, 20, 30, tzinfo=dt.timezone.utc).timestamp() * 1000)
    candidates = con.execute("SELECT id FROM session WHERE directory=? AND time_created BETWEEN ? AND ? ORDER BY id",
                             (root["directory"], since, until)).fetchall()
    judges = []
    for row in candidates:
        data = [json.loads(r[0]) for r in con.execute("SELECT data FROM message WHERE session_id=?", (row[0],))]
        if any(d.get("role") == "assistant" and d.get("agent") == "r-validador" for d in data):
            judges.append(row[0])
    if len(judges) != 3:
        raise ValueError(f"Se esperaban tres sesiones de jueces; se encontraron {len(judges)}")
    sessions = []
    fields = ("role", "agent", "mode", "providerID", "modelID", "time", "tokens", "cost")
    for sid in sorted(set(ids + judges)):
        session = dict(con.execute("SELECT id,parent_id,directory FROM session WHERE id=?", (sid,)).fetchone())
        session["actividad"] = "generacion" if sid in ids else "jueces"
        session["messages"] = []
        for row in con.execute("SELECT id,data FROM message WHERE session_id=? ORDER BY time_created,id", (sid,)):
            data = json.loads(row["data"])
            if data.get("role") != "assistant":
                continue
            info = {k: data[k] for k in fields if k in data}
            info.update(id=row["id"], sessionID=sid)
            session["messages"].append({"info": info})
        sessions.append(session)
    con.close()
    doc = {"proyecto": "963b1c1e-ae8d-437b-beb9-60c96f136f02", "raiz_generacion": ROOT_SESSION,
           "procedencia": "OpenCode SQLite; conexión mode=ro y PRAGMA query_only=ON; solo metadatos de medición",
           "sessions": sessions}
    payload = json.dumps(doc, ensure_ascii=False, indent=1) + "\n"
    Path(salida).write_text(payload, encoding="utf-8")
    print(f"{len(ids)} sesiones de generación y {len(judges)} de jueces; SHA-256 {hashlib.sha256(payload.encode()).hexdigest()}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", default=str(Path.home() / ".local/share/opencode/opencode.db"))
    parser.add_argument("--out", default=str(HERE / "sesiones-medicion.json"))
    args = parser.parse_args()
    exportar(args.database, args.out)
