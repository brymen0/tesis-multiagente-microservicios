#!/usr/bin/env node
// Topología de frontera desde declaraciones explícitas del especificador. No interpreta texto ni escribe.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { norm, stepsIndex } from './validate-flow.mjs';
export const arr = x => Array.isArray(x) ? x : [];
export const key = (a,b) => `${encodeURIComponent(a)}/${encodeURIComponent(b)}`;
export const alias = (prefix,id) => `${prefix}_${Buffer.from(String(id)).toString('hex')}`;
export function loadBoundaryInput(project) {
  const q=JSON.stringify(project);
  return {
    project_id: project,
    phase3: mongo(`db.components_derivation.findOne({project_id:${q},module:"architecture",phase:3})`),
    model: mongo(`db.use_case_model.findOne({project_id:${q}})`),
    ucSpecs: mongo(`db.use_case_specification.find({project_id:${q}}).toArray()`),
    requirements: mongo(`db.consolidations.findOne({project_id:${q}})`)?.requisitos || [],
  };
}
export function mongo(expr) {
  const out=execFileSync('docker',['exec','-i',process.env.SHARED_MONGO_CONTAINER || 'tesis_mongodb','sh','-c',
    'exec mongosh --quiet -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin "$1" --eval "$2"',
    'boundary', process.env.SHARED_MONGO_DB || 'tesis', `print(EJSON.stringify(${expr}))`],{encoding:'utf8',maxBuffer:64*1024*1024});
  return JSON.parse(out.trim());
}
const canonical = xs => [...new Set(xs)].sort();
export function deriveBoundaryPlan({phase3,model,ucSpecs,requirements}) {
  const errors=[], warnings=[], services=[], systems=new Map(), links=new Map(), activations=[];
  const groups=arr(phase3?.phase3_grouping), cases=arr(model?.use_cases), specs=arr(ucSpecs);
  const actorById=new Map(arr(model?.actors).map(a=>[a.id_actor,a]));
  const reqById=new Map(arr(requirements).filter(r=>r.clasificacion==='funcional' && r.estado_consolidacion!=='descartado').map(r=>[r.id,r]));
  const owner=new Map(), known=new Set(cases.map(u=>u.id_uc));
  if (!groups.length || !cases.length) errors.push('Faltan grupos o casos de uso.');
  for(const g of groups) {
    if(!g.group_id || !g.service_name || services.some(s=>s.group_id===g.group_id || s.service_name===g.service_name)) errors.push('Identidad de servicio ausente o duplicada.');
    services.push({group_id:g.group_id,service_name:g.service_name,alias:alias('S',g.group_id),use_case_ids:canonical(arr(g.use_case_ids))});
    for(const id of arr(g.use_case_ids)) { if(owner.has(id)||!known.has(id)) errors.push(`${id}: grupo duplicado o caso desconocido.`); owner.set(id,g.group_id); }
  }
  const called=new Set(arr(model?.relationships).filter(r=>['INCLUDE','EXTEND'].includes(r.type)).map(r=>r.type==='EXTEND'?r.source_id:r.target_id));
  const interactions=[], triggers=[];
  for(const uc of cases) {
    const matching=specs.filter(s=>s.id_uc===uc.id_uc), sp=matching[0], group=owner.get(uc.id_uc);
    const fail=m=>errors.push(`${uc.id_uc}: ${m}`);
    if(!group) fail('sin servicio responsable.');
    if(matching.length!==1) {fail('requiere exactamente una especificación.');continue;}
    if(!arr(uc.req_ids).length || arr(uc.req_ids).some(id=>!reqById.has(id)||!arr(sp.req_ids).includes(id))) fail('requisitos del modelo ausentes, no vigentes o perdidos en especificación.');
    if(!Array.isArray(sp.triggers)||!Array.isArray(sp.external_interactions)) {fail('faltan declaraciones de triggers/external_interactions; regenerar requisitos.');continue;}
    const ids=new Set(), index=stepsIndex(sp);
    for(const x of sp.external_interactions) {
      const id=key(uc.id_uc,x.interaction_id), systemKey=norm(x.external_system);
      if(!x.interaction_id || ids.has(id)) fail('interacción sin id o duplicada.'); ids.add(id);
      if(!['inbound','outbound'].includes(x.direction)||!systemKey) fail(`${id}: dirección/sistema inválido.`);
      const text=index.get(`${x.flow}|${x.step}`), req=reqById.get(x.req_id);
      const flows=[['main',arr(sp.main_flow)],...arr(sp.optional_flows).map(f=>[f.flow_id,arr(f.steps)]),...arr(sp.exception_flows).map(f=>[f.flow_id,arr(f.steps)]),...arr(sp.alternative_flows).flatMap(f=>arr(f.branches).map((b,i)=>[`${f.flow_id}#b${i+1}`,arr(b.steps)]))];
      const step=flows.find(([f])=>f===x.flow)?.[1].find(st=>st.step===x.step);
      if(!text||!norm(x.text)||!norm(text).includes(norm(x.text))||!req||!arr(uc.req_ids).includes(x.req_id)||step?.req_id!==x.req_id) fail(`${id}: evidencia de paso/requisito inválida.`);
      const systemId=`EXT:${encodeURIComponent(systemKey)}`;
      if(!systems.has(systemId)) systems.set(systemId,{external_system_id:systemId,name:x.external_system,alias:alias('E',systemId)});
      const portId=`PORT:${key(group || '',systemId)}:${x.direction}`;
      const port=links.get(portId)||{port_id:portId,alias:alias('P',portId),group_id:group,external_system_id:systemId,direction:x.direction,interaction_ids:[]};
      port.interaction_ids.push(id);links.set(portId,port);
      interactions.push({interaction_id:id,use_case_id:uc.id_uc,group_id:group,external_system_id:systemId,port_id:portId,direction:x.direction,flow:x.flow,step:x.step,req_id:x.req_id,text:x.text});
    }
    const seenTriggers=new Set();
    for(const t of sp.triggers) {
      const id=key(uc.id_uc,t.trigger_id), actor=actorById.get(t.actor_id), req=reqById.get(t.req_id);
      if(!t.trigger_id||seenTriggers.has(id)) fail('trigger sin id o duplicado.');seenTriggers.add(id);
      if(!['human','external','temporal'].includes(t.kind)||actor?.tipo!==({human:'humano',external:'sistema_externo',temporal:'disparador_interno'})[t.kind]||!t.description ||!req||!arr(uc.req_ids).includes(t.req_id)||!norm(t.text)||!norm(req?.texto).includes(norm(t.text))) fail(`${id}: disparador/actor/evidencia inválidos.`);
      const trigger={trigger_id:id,use_case_id:uc.id_uc,group_id:group,kind:t.kind,actor_id:t.actor_id,req_id:t.req_id,description:t.description};
      if(t.kind==='external') {
        const matching=interactions.filter(x=>x.use_case_id===uc.id_uc&&x.direction==='inbound'&&systems.get(x.external_system_id)?.name && norm(systems.get(x.external_system_id).name)===norm(actor?.nombre));
        if(!matching.length) fail(`${id}: disparador externo sin interacción inbound del mismo sistema.`);
        trigger.external_system_id=matching[0]?.external_system_id;
      }
      triggers.push(trigger);
      if(t.kind==='temporal') activations.push({...trigger,name:actor?.nombre,alias:alias('T',id)});
    }
    if(!sp.triggers.length&&!called.has(uc.id_uc)) fail('sin disparador explícito ni invocación include/extend.');
    for(const x of interactions.filter(x=>x.use_case_id===uc.id_uc&&x.direction==='inbound')) if(!triggers.some(t=>t.use_case_id===uc.id_uc&&t.kind==='external'&&t.external_system_id===x.external_system_id)) fail(`${x.interaction_id}: entrada externa sin trigger correspondiente.`);
  }
  for(const sp of specs) if(!known.has(sp.id_uc)) errors.push(`${sp.id_uc}: especificación obsoleta.`);
  const by=(k)=>(a,b)=>String(a[k]).localeCompare(String(b[k]));
  return {ok:!errors.length,errors,warnings,services:services.sort(by('group_id')),external_systems:[...systems.values()].sort(by('external_system_id')),links:[...links.values()].map(p=>({...p,interaction_ids:canonical(p.interaction_ids)})).sort(by('port_id')),activations:activations.sort(by('trigger_id')),triggers:triggers.sort(by('trigger_id')),interactions:interactions.sort(by('interaction_id'))};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  const arg=n=>{const i=process.argv.indexOf(n);return i<0?null:process.argv[i+1]};
  const data=arg('--input')?JSON.parse(readFileSync(arg('--input'),'utf8')):arg('--project')?loadBoundaryInput(arg('--project')):null;
  if(!data) {console.error('Uso: --project ID | --input fixture.json');process.exit(2)}
  const result=deriveBoundaryPlan(data);console.log(JSON.stringify(result,null,2));process.exitCode=result.ok?0:1;
}
