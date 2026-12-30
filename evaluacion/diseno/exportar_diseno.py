"""Exporta evidencia del diseño para la tesis, sin modificar la corrida ni MongoDB.

Uso: python evaluacion/diseno/exportar_diseno.py [--snapshot colecciones.json] [--out salida.json]
--snapshot permite reproducir la exportación íntegramente desde una copia local de las colecciones.
Sin esa opción solo se realizan consultas find al proyecto indicado.
"""
import argparse
import json
import os
from collections import Counter
from pathlib import Path

PROJECT = "963b1c1e-ae8d-437b-beb9-60c96f136f02"
COLLECTIONS = ["sources", "elicitations", "consolidations", "human_decisions", "use_case_model",
               "quality_consensus", "components_derivation", "service_specifications",
               "service_architecture", "service_contract_specifications", "use_case_specification",
               "sequence_diagrams"]


def construir(colecciones):
    def docs(nombre, **filtro):
        return [d for d in colecciones[nombre] if d.get("project_id") == PROJECT
                and all(d.get(k) == v for k, v in filtro.items())]

    def unico(nombre, **filtro):
        candidatos = docs(nombre, **filtro)
        if len(candidatos) != 1:
            raise ValueError(f"Se esperaba un documento de {nombre} {filtro}; hay {len(candidatos)}")
        return candidatos[0]

    ultima = {}
    for e in docs("elicitations"):
        if e["fuente_id"] not in ultima or e.get("iteracion", 0) > ultima[e["fuente_id"]].get("iteracion", 0):
            ultima[e["fuente_id"]] = e
    fuentes = [{"id": s["fuente_id"], "tipo": s["tipo"],
                "requisitos_elicitados": len(ultima[s["fuente_id"]]["requisitos"])} for s in docs("sources")]
    fragmentos = {r["id"]: r.get("fragmento_origen") for e in ultima.values() for r in e["requisitos"]}
    # Las preguntas de elicitación pertenecen a las últimas elicitaciones, no a todas las compuertas humanas.
    preguntas = [q for e in ultima.values() for q in e.get("preguntas", [])]
    cons = unico("consolidations")
    decisiones = {(h["kind"], h["subject_ref"].get("key")): (h.get("decision") or {}).get("answer")
                  for h in docs("human_decisions", resolution="RESOLVED")}
    requisitos = [{"id": r["id"], "texto": r["texto"], "clasificacion": r["clasificacion"],
                   "estado": r["estado_consolidacion"], "origen": r["requisitos_origen"]} for r in cons["requisitos"]]
    conflictos = [{"id": c["id"], "descripcion": c["descripcion"], "requisitos": c["requisitos_involucrados"],
                   "decision": decisiones.get(("conflict", c["id"]))} for c in cons["conflictos"]]
    modelo = unico("use_case_model")
    casos = [{"id": u["id_uc"], "nombre": u["nombre"], "area": u.get("area"), "req_ids": u.get("req_ids", [])}
             for u in sorted(modelo["use_cases"], key=lambda u: u["id_uc"])]
    qc = unico("quality_consensus")
    no_validos = sorted({d.get("req_id") or d.get("id") for d in qc["validez"].get("no_validos_detalle", [])} - {None})
    f1 = unico("components_derivation", phase=1)["phase1_local_identification"]
    f2 = unico("components_derivation", phase=2)["phase2_global_consolidation"]
    f3 = unico("components_derivation", phase=3)
    compartidos = {d["object_id"]: d for d in f3.get("data_consumption", [])}
    catalogos = docs("service_specifications")
    por_grupo = {s["group_id"]: s["service_name"] for s in catalogos}
    plan = unico("service_architecture")["boundary_plan"]
    por_caso = {u: s["service_name"] for s in plan["services"] for u in s["use_case_ids"]}
    datos = []
    for o in f2:
        if o["type"] != "dato":
            continue
        if o["object_id"] in compartidos:
            compartido = compartidos[o["object_id"]]
            dueno = por_grupo[compartido["owner_group"]]
            consumidores = [por_grupo[g] for g in compartido["consumer_groups"]]
        else:
            dueno, consumidores = por_caso[o["origin"][0]], []
        datos.append({"entidad": o["name"], "dueno": dueno, "consumidores": consumidores})
    contratos = []
    for c in docs("service_contract_specifications"):
        prov = [i for i in c["interfaces"] if i.get("role") == "provider"]
        cons_ = [i for i in c["interfaces"] if i.get("role") == "consumer"]
        contratos.append({"nombre": c["contract_name"], "proveedor": prov[0]["service_name"] if prov else None,
                          "consumidor": cons_[0]["service_name"] if cons_ else "Gateway",
                          "operaciones": [m["name"] for i in prov for m in i.get("methods", [])]})
    servicios = []
    for s in sorted(catalogos, key=lambda s: s["group_id"]):
        expuestas = {op for c in contratos if c["proveedor"] == s["service_name"] for op in c["operaciones"]}
        servicios.append({
            "nombre": s["service_name"], "grupo": s["group_id"],
            "casos": [u for u, n in por_caso.items() if n == s["service_name"]],
            "operaciones": [{"nombre": o["name"], "caso": o.get("use_case_id"),
                              "parametros": [f"{p['name']}: {p['type']}" for p in o.get("parameters", [])],
                              "retorno": o.get("return_type"), "requisitos": o.get("requirements", []),
                              "expuesta_en_contrato": o["name"] in expuestas} for o in s["operations"]],
            "puertos_externos": [{"sistema": p["external_system_name"], "direccion": p["direction"],
                                  "metodos": [m["name"] for m in p["methods"]]} for p in s["external_ports"]],
            "datos_propios": [d["entidad"] for d in datos if d["dueno"] == s["service_name"]],
        })
    return {"project_id": PROJECT, "fuentes": fuentes, "requisitos": requisitos,
            "fragmento_origen": {k: v for k, v in fragmentos.items() if v}, "conflictos": conflictos,
            "preguntas": {"total": len(preguntas), "bloqueantes": sum(bool(q.get("bloqueante")) for q in preguntas)},
            "casos": casos, "requisitos_no_validos_panel": no_validos,
            "componentes": {"fase1_objetos": sum(len(x["objects"]) for x in f1),
                            "fase2": dict(Counter(o["type"] for o in f2))},
            "datos": datos, "servicios": servicios, "contratos": contratos,
            "sistemas_externos": [e["name"] for e in plan["external_systems"]],
            "actores": modelo["actors"], "relaciones": modelo["relationships"],
            "especificaciones": sorted(docs("use_case_specification"), key=lambda d: d["id_uc"]),
            "secuencias": unico("sequence_diagrams")["sequences"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--snapshot", type=Path, help="Copia local de las colecciones, sin acceso a MongoDB")
    parser.add_argument("--out", type=Path, default=Path(__file__).resolve().with_name("diseno-datos.json"))
    args = parser.parse_args()
    if args.snapshot:
        colecciones = json.loads(args.snapshot.read_text(encoding="utf-8"))
    else:
        import pymongo
        db = pymongo.MongoClient(os.environ.get("MONGO_URI", "mongodb://admin:admin@localhost:27017/?authSource=admin"),
                                 serverSelectionTimeoutMS=5000).tesis
        colecciones = {c: list(db[c].find({"project_id": PROJECT}, {"_id": 0})) for c in COLLECTIONS}
    doc = construir(colecciones)
    args.out.write_text(json.dumps(doc, ensure_ascii=False, indent=1, default=str) + "\n", encoding="utf-8")
    print(f"{len(doc['fuentes'])} fuentes; {sum(f['requisitos_elicitados'] for f in doc['fuentes'])} elicitados; "
          f"{doc['preguntas']['total']} preguntas/{doc['preguntas']['bloqueantes']} bloqueantes; "
          f"{len(doc['casos'])} casos; {len(doc['servicios'])} servicios; {len(doc['contratos'])} contratos")


if __name__ == "__main__":
    main()
