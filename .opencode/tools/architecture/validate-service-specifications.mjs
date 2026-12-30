#!/usr/bin/env node
// Catálogo completo, referencias canónicas y fronteras. Solo lectura; no juzga exhaustividad semántica.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { arr, alias, deriveBoundaryPlan, loadBoundaryInput, mongo } from './boundary-plan.mjs';
import { messagesOf, messagesInContext } from './sequence-steps.mjs';
export const methodLabel = op => `${op.name}(${arr(op.parameters).map(p => `${p.name}: ${p.type}`).join(", ")}): ${op.return_type}`;
export const signature = op => ({name:op.name,parameters:arr(op.parameters),return_type:op.return_type});
const sameSet=(a,b)=>isDeepStrictEqual([...new Set(a)].sort(),[...new Set(b)].sort());
export function validateServiceSpecifications(data, stage='catalog') {
  const plan=deriveBoundaryPlan(data), errors=[...plan.errors];
  if(Object.hasOwn(data,"architecture") && !isDeepStrictEqual(data.architecture?.boundary_plan,plan)) errors.push('boundary_plan de arquitectura ausente u obsoleto.');
  if(stage==='plan') return {ok:!errors.length,errors,plan};
  const catalogs=arr(data.catalogs), contracts=arr(data.contracts), contractSpecs=arr(data.contractSpecs), operations=new Map();
  const allTypes=new Map();
  for(const s of plan.services) {
    const docs=catalogs.filter(c=>c.group_id===s.group_id), c=docs[0];
    if(docs.length!==1 || c?.service_name!==s.service_name) {errors.push(`${s.group_id}: catálogo ausente, duplicado o nombre inválido.`);continue;}
    const types=new Map();allTypes.set(s.group_id,types);
    for(const t of [...arr(c.dtos),...arr(c.enums)]) {
      if(!t.name||types.has(t.name)) errors.push(`${s.group_id}: tipo ausente/duplicado.`);
      types.set(t.name,t);
    }
    const primitive=new Set(['String','Integer','Long','Boolean','Date','Decimal','Float','Double','Number','Object','void','string','boolean','number']);
    const checkType=t=>{const name=String(t || '').replace(/\[\]$/,'').replace(/^(?:List|Set|Array)<(.+)>$/,'$1');if(!primitive.has(name)&&!types.has(name)) errors.push(`${s.group_id}: tipo no definido ${t}.`);};
    const checkOp=op=>{
      if(!op.operation_id || !/^[a-z][a-zA-Z0-9]*$/.test(op.name||'') || !op.return_type || !Array.isArray(op.parameters)) errors.push(`${s.group_id}: operación/firma inválida.`);
      if(operations.has(op.operation_id)) errors.push(`${op.operation_id}: operación duplicada.`);
      operations.set(op.operation_id,{...op,group_id:s.group_id});
      checkType(op.return_type);for(const p of arr(op.parameters)) {if(!p.name) errors.push(`${op.operation_id}: parámetro sin nombre.`);checkType(p.type);}
    };
    for(const op of arr(c.operations)) {
      checkOp(op);
      const uc=arr(data.model?.use_cases).find(u=>u.id_uc===op.use_case_id);
      if(!s.use_case_ids.includes(op.use_case_id)||op.operation_id!==`EXEC:${op.use_case_id}`||!sameSet(arr(op.requirements),arr(uc?.req_ids))) errors.push(`${op.operation_id}: ejecución/requisitos fuera de su servicio o caso.`);
    }
    for(const id of s.use_case_ids) if(arr(c.operations).filter(op=>op.use_case_id===id).length!==1) errors.push(`${id}: requiere exactamente una operación de ejecución.`);
    const expected=plan.links.filter(l=>l.group_id===s.group_id);
    if(!sameSet(arr(c.external_ports).map(p=>p.port_id),expected.map(p=>p.port_id)) || arr(c.external_ports).length!==expected.length) errors.push(`${s.group_id}: puertos ausentes, duplicados u obsoletos.`);
    for(const p of arr(c.external_ports)) {
      const link=expected.find(l=>l.port_id===p.port_id), system=plan.external_systems.find(e=>e.external_system_id===link?.external_system_id);
      if(!link||p.direction!==link.direction||p.external_system_id!==link.external_system_id||p.external_system_name!==system?.name||!sameSet(arr(p.interaction_ids),arr(link?.interaction_ids))) {errors.push(`${p.port_id}: frontera no coincide con el plan.`);continue;}
      const seen=new Set();
      for(const m of arr(p.methods)) {
        if(!arr(m.interaction_ids).length) errors.push(`${p.port_id}: método sin interacción.`);
        for(const id of arr(m.interaction_ids)) {
          const x=plan.interactions.find(x=>x.interaction_id===id&&x.port_id===p.port_id);
          if(!x||seen.has(id)||m.use_case_id!==x.use_case_id) errors.push(`${id}: interacción ajena, repetida o caso incorrecto.`);
          seen.add(id);
          if(p.direction==='outbound') {
            if(m.operation_id!==`OUT:${id}`||arr(m.interaction_ids).length!==1||!sameSet(arr(m.requirements),[x?.req_id])) errors.push(`${id}: operación de salida sin traza exacta.`);
          } else {
            const op=operations.get(`EXEC:${x?.use_case_id}`);
            if(m.operation_id!==op?.operation_id||!isDeepStrictEqual(signature(m),op&&signature(op))||!sameSet(arr(m.requirements),arr(op?.requirements))) errors.push(`${id}: entrada no reutiliza ejecución canónica.`);
          }
        }
        if(p.direction==='outbound') checkOp(m);
      }
      if(!sameSet([...seen],link.interaction_ids)) errors.push(`${p.port_id}: interacciones sin método.`);
    }
    for(const dto of arr(c.dtos)) for(const f of arr(dto.fields)) checkType(f.type);
    const named=new Map();
    for(const op of [...arr(c.operations),...arr(c.external_ports).filter(p=>p.direction==='outbound').flatMap(p=>arr(p.methods))]) {
      if(named.has(op.name)) errors.push(`${s.group_id}: nombre de operación duplicado ${op.name}.`);named.set(op.name,op);
    }
  }
  for(const c of catalogs) if(!plan.services.some(s=>s.group_id===c.group_id)) errors.push(`${c.group_id}: catálogo obsoleto.`);
  const byName=new Map(plan.services.map(s=>[s.service_name,s]));
  for(const c of contracts) {
    if(!byName.has(c.provider_interface?.service_name)||!(byName.has(c.consumer_interface?.service_name)||c.consumer_interface?.service_name==='Gateway')) errors.push(`${c.contract_name}: participante ajeno a microservicios/Gateway.`);
  }
  for(const sp of contractSpecs) for(const i of arr(sp.interfaces)) for(const m of arr(i.methods)) {
    if(!m.traceability?.use_case_id) {if(m.operation_id!=null) errors.push(`${sp.contract_name}: consulta con identidad de ejecución.`);continue;}
    const op=operations.get(`EXEC:${m.traceability.use_case_id}`), s=byName.get(i.service_name);
    if(i.role!=='provider'||!op||op.group_id!==s?.group_id||m.operation_id!==op.operation_id||!isDeepStrictEqual(signature(m),signature(op))) errors.push(`${sp.contract_name}: método no coincide con ejecución canónica del proveedor.`);
    const declared=new Set([...arr(sp.dtos),...arr(sp.enums)].map(t=>t.name));
    const available=t=>{const n=String(t||'').replace(/\[\]$/,'').replace(/^(?:List|Set|Array)<(.+)>$/,'$1');return ['String','Integer','Long','Boolean','Date','Decimal','Float','Double','Number','Object','void','string','boolean','number'].includes(n)||declared.has(n);};
    for(const type of [m.return_type,...arr(m.parameters).map(p=>p.type)]) if(!available(type)) errors.push(`${sp.contract_name}: tipo de operación no definido en contrato: ${type}.`);
    for(const type of [...arr(sp.dtos),...arr(sp.enums)]) {
      const canonical=allTypes.get(s?.group_id)?.get(type.name);
      if(canonical && !isDeepStrictEqual({...canonical,dto_id:undefined,enum_id:undefined},{...type,dto_id:undefined,enum_id:undefined})) errors.push(`${sp.contract_name}: definición distinta del tipo canónico ${type.name}.`);
    }
  }
  // Toda entrada humana explícita usa Gateway, nunca los disparos externos/temporales por sí solos.
  for(const uc of arr(data.model?.use_cases)) {
    const humans=plan.triggers.some(t=>t.use_case_id===uc.id_uc&&t.kind==='human');
    const publics=contracts.filter(c=>c.consumer_interface?.service_name==='Gateway'&&arr(c.provider_interface?.use_case_ids).includes(uc.id_uc));
    if(humans ? publics.length!==1 : publics.length!==0) errors.push(`${uc.id_uc}: exposición pública no coincide con disparadores humanos.`);
  }
  if(stage==='sequences') errors.push(...checkOperationCalls(data.sequence,plan,operations),...checkRelationshipCalls(data.sequence,plan,operations,data.model));
  return {ok:!errors.length,errors,services:plan.services.length,execution_operations:arr(data.model?.use_cases).length,external_ports:plan.links.length,plan};
}
export function checkOperationCalls(sequence,plan,operations) {
  const errors=[], calls=arr(sequence?.operation_calls), seqs=arr(sequence?.sequences);
  const seqOf=id=>seqs.filter(s=>s?.use_case_id===id);
  const sourceAlias=t=>t.kind==='human'?'Gateway':t.kind==='temporal'?plan.activations.find(a=>a.trigger_id===t.trigger_id)?.alias:plan.external_systems.find(e=>e.external_system_id===t.external_system_id)?.alias;
  const forUc=id=>calls.filter(c=>c.use_case_id===id), serviceAlias=id=>plan.services.find(s=>s.group_id===id)?.alias;
  for(const service of plan.services) for(const id of service.use_case_ids) {
    const matching=seqOf(id);
    if(matching.length!==1) errors.push(`${id}: requiere una secuencia inequívoca.`);
    else if(matching[0].service_name!==service.service_name) errors.push(`${id}: la secuencia declara el servicio ${matching[0].service_name}, no ${service.service_name}.`);
    if(!forUc(id).some(c=>c.operation_id===`EXEC:${id}`&&c.to===service.alias)) errors.push(`${id}: secuencia sin ejecución canónica.`);
  }
  for(const t of plan.triggers) if(!calls.some(c=>c.use_case_id===t.use_case_id&&c.trigger_id===t.trigger_id&&c.operation_id===`EXEC:${t.use_case_id}`&&c.from===sourceAlias(t)&&c.to===serviceAlias(t.group_id))) errors.push(`${t.trigger_id}: disparador sin llamada representada.`);
  for(const x of plan.interactions) {
    const s=serviceAlias(x.group_id), e=plan.external_systems.find(e=>e.external_system_id===x.external_system_id)?.alias;
    if(!calls.some(c=>c.interaction_id===x.interaction_id&&c.use_case_id===x.use_case_id&&c.flow===x.flow&&c.step===x.step&&c.from===(x.direction==='inbound'?e:s)&&c.to===(x.direction==='inbound'?s:e)&&c.operation_id===(x.direction==='inbound'?`EXEC:${x.use_case_id}`:`OUT:${x.interaction_id}`))) errors.push(`${x.interaction_id}: interacción sin llamada en su paso/dirección.`);
  }
  const participants=new Map([...plan.services.map(s=>[s.alias,s.service_name]),...plan.external_systems.map(e=>[e.alias,e.name]),...plan.activations.map(t=>[t.alias,t.name]),['Gateway','Gateway']]);
  for(const c of calls) {
    const op=operations.get(c.operation_id), seq=seqOf(c.use_case_id)[0];
    const x=plan.interactions.find(x=>x.interaction_id===c.interaction_id), t=plan.triggers.find(t=>t.trigger_id===c.trigger_id);
    if(!op||!seq||!participants.has(c.from)||!participants.has(c.to)||(c.interaction_id&&!x)||(c.trigger_id&&!t)) {errors.push(`${c.operation_id}: referencia de secuencia inválida.`);continue;}
    const msg=messagesOf(seq).find(m=>m.from===c.from&&m.to===c.to&&m.kind!=='reply'&&m.label===methodLabel(op));
    if(!msg) errors.push(`${c.operation_id}: manifiesto sin mensaje con firma canónica en la secuencia.`);
    for(const a of [c.from,c.to]) if(!arr(seq.participants).some(p=>p.alias===a&&p.name===participants.get(a))) errors.push(`${a}: línea de vida sin identidad de catálogo.`);
    if(x && (x.use_case_id!==c.use_case_id || c.flow!==x.flow || c.step!==x.step || c.operation_id!==(x.direction==='inbound'?`EXEC:${x.use_case_id}`:`OUT:${x.interaction_id}`))) errors.push(`${c.operation_id}: interacción/operación/paso no corresponden.`);
    if(t && (t.use_case_id!==c.use_case_id || c.from!==sourceAlias(t))) errors.push(`${c.operation_id}: disparador no corresponde a la llamada.`);
    if(!c.interaction_id && (c.from.startsWith('E_')||c.to.startsWith('E_'))) errors.push(`${c.operation_id}: cruce externo sin interacción.`);
    if(c.operation_id.startsWith('OUT:')&&!x) errors.push(`${c.operation_id}: salida sin evidencia.`);
    if(c.operation_id.startsWith('EXEC:')&&c.to!==serviceAlias(op.group_id)) errors.push(`${c.operation_id}: ejecución fuera del servicio responsable.`);
  }
  for(const seq of seqs) {
    const uc=seq?.use_case_id;
    for(const m of messagesOf(seq)) {
      if(m.kind==='reply' || !String(m.label||'').includes('(')) continue;
      const relevant=String(m.from).startsWith('E_')||String(m.to).startsWith('E_')||[...operations.values()].some(op=>m.label.startsWith(`${op.name}(`));
      if(relevant && !calls.some(c=>c.use_case_id===uc&&c.from===m.from&&c.to===m.to&&operations.has(c.operation_id)&&methodLabel(operations.get(c.operation_id))===m.label)) errors.push(`${uc}: mensaje canónico/externo sin referencia válida: ${m.from} -> ${m.to} : ${m.label}`);
    }
  }
  return errors;
}
/**
 * Cada include/extend del modelo se ve como llamada en la secuencia del caso base (A2, BIT-220): un mensaje (no
 * retorno) con la firma canónica de la operación del caso ejecutado, también cuando es interno (llamada del servicio
 * a sí mismo), y su registro en operation_calls. Un extend va dentro de un fragmento opt/alt/break (se ejecuta solo
 * si se cumple la condición). Una nota no reemplaza la llamada.
 * UML: include va del base (source) al incluido (target); extend va del extensor (source) al base (target).
 */
export function checkRelationshipCalls(sequence,plan,operations,model) {
  const errors=[], calls=arr(sequence?.operation_calls), seqs=arr(sequence?.sequences);
  const serviceOf=id=>plan.services.find(s=>s.use_case_ids.includes(id));
  for(const r of arr(model?.relationships)) {
    const type=String(r?.type||'').toUpperCase();
    if(type!=='INCLUDE'&&type!=='EXTEND') continue;
    const base=type==='INCLUDE'?r.source_id:r.target_id, executed=type==='INCLUDE'?r.target_id:r.source_id;
    const op=operations.get(`EXEC:${executed}`), from=serviceOf(base)?.alias, to=serviceOf(executed)?.alias, seq=seqs.find(s=>s?.use_case_id===base);
    if(!op||!from||!to||!seq) continue; // la ausencia de operación, servicio o secuencia ya la informan otras comprobaciones
    const rel=`${type.toLowerCase()} ${base} → ${executed}`, label=methodLabel(op);
    const msgs=messagesInContext(seq.steps).filter(m=>m.from===from&&m.to===to&&m.kind!=='reply'&&m.label===label);
    if(!msgs.length) errors.push(`${base}: ${rel} sin mensaje ${from===to?'interno (llamada del servicio a sí mismo) ':''}con la firma canónica ${label}; una nota no reemplaza la llamada.`);
    else if(type==='EXTEND'&&!msgs.some(m=>m.operators.some(o=>['opt','alt','break'].includes(o)))) errors.push(`${base}: ${rel} fuera de un fragmento opt/alt/break con su condición.`);
    if(!calls.some(c=>c.use_case_id===base&&c.operation_id===`EXEC:${executed}`&&c.from===from&&c.to===to)) errors.push(`${base}: ${rel} sin registro en operation_calls.`);
  }
  return errors;
}
export function loadCatalogInput(project) {
  const base=loadBoundaryInput(project),q=JSON.stringify(project), filter=`{project_id:${q},module:"architecture"}`;
  return {...base,catalogs:mongo(`db.service_specifications.find(${filter}).toArray()`),contracts:mongo(`db.service_contracts.find(${filter}).toArray()`),contractSpecs:mongo(`db.service_contract_specifications.find(${filter}).toArray()`),architecture:mongo(`db.service_architecture.findOne(${filter})`),sequence:mongo(`db.sequence_diagrams.findOne(${filter})`)};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  const arg=n=>{const i=process.argv.indexOf(n);return i<0?null:process.argv[i+1]};
  const data=arg('--input')?JSON.parse(readFileSync(arg('--input'),'utf8')):arg('--project')?loadCatalogInput(arg('--project')):null;
  if(!data){console.error('Uso: --project ID | --input fixture.json [--stage plan|catalog|sequences]');process.exit(2)}
  const stage=arg('--stage')||'catalog';
  if(!['plan','catalog','sequences'].includes(stage)){console.error('stage inválido');process.exit(2)}
  const report=validateServiceSpecifications(data,stage);
  console.log(JSON.stringify(report,null,2));
  process.exitCode=report.ok?0:1;
}
