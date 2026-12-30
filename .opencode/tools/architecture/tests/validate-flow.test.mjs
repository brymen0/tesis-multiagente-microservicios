import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveFlows, validateFlows } from '../validate-flow.mjs';
function fixture() {
 return {useCaseModel:{use_cases:[{id_uc:'C'},{id_uc:'R'}]}, domainModel:{clases:[{nombre:'Equipo'}]},
 phase2:{phase2_global_consolidation:[{object_id:'D',type:'dato',name:'Equipo'}]},
 phase3:{phase3_grouping:[{group_id:'A',use_case_ids:['C'],object_ids:[]},{group_id:'B',use_case_ids:['R'],object_ids:[]},{group_id:'OWNER',use_case_ids:[],object_ids:['D']}],data_consumption:[{object_id:'D',owner_group:'OWNER',consumer_groups:['A'],use_case_ids:['C']}]},
 specs:[{id_uc:'C',req_ids:['Q'],main_flow:[{step:1,description:'consulta Equipo',req_id:'Q'},{step:2,description:'consulta Equipo',req_id:'Q'}],data_dependencies:[{related_uc_id:'R',entity:'Equipo',flow:'main',step:1,text:'consulta Equipo'}]}]};
}
test('dueño independiente del caso relacionado, evidencia y requisito conservados',()=>{const f=fixture(),r=deriveFlows(f);assert.deepEqual(r.errors,[]);assert.equal(r.dependencies[0].owner_group,'OWNER');assert.equal(r.dependencies[0].related_uc,'R');assert.equal(r.dependencies[0].evidence.req_id,'Q');f.phase4={phase4_associations:[],phase4_data_dependencies:r.dependencies};assert.equal(validateFlows(f).ok,true);});
test('interno respecto del dueño aunque el caso relacionado esté fuera',()=>{const f=fixture();f.phase3.phase3_grouping[2].object_ids=[];f.phase3.phase3_grouping[0].object_ids=['D'];f.phase3.data_consumption=[];const r=deriveFlows(f);assert.deepEqual(r.errors,[]);assert.equal(r.dependencies[0].scope,'internal');});
test('pasos distintos conservan dependencias distintas; duplicados se rechazan',()=>{const f=fixture();f.specs[0].data_dependencies.push({...f.specs[0].data_dependencies[0],step:2});const r=deriveFlows(f);assert.equal(r.dependencies.length,2);assert.notEqual(r.dependencies[0].dependency_id,r.dependencies[1].dependency_id);f.specs[0].data_dependencies.push(f.specs[0].data_dependencies[0]);assert.match(deriveFlows(f).errors.join(),/duplicada/);});
test('fallan dato ausente, ambiguo y dueño múltiple',()=>{for(const mutate of [f=>f.phase2.phase2_global_consolidation=[],f=>f.phase2.phase2_global_consolidation.push({object_id:'D2',type:'dato',name:'Equipo'}),f=>f.phase3.phase3_grouping[0].object_ids.push('D')]){const f=fixture();mutate(f);assert.equal(deriveFlows(f).ok,false);}});
test('fallan cita falsa, dominio ausente, requisito extraño y resumen perdido/obsoleto',()=>{for(const mutate of [f=>f.specs[0].data_dependencies[0].text='inventado',f=>f.domainModel=null,f=>f.specs[0].main_flow[0].req_id='OTHER',f=>delete f.phase3.data_consumption,f=>f.phase3.data_consumption[0].owner_group='B']){const f=fixture();mutate(f);assert.equal(deriveFlows(f).ok,false);}});
test('validador detecta omisión, alteración, duplicación y flow legado',()=>{for(const mutate of [f=>f.phase4.phase4_data_dependencies=[],f=>f.phase4.phase4_data_dependencies[0].owner_group='B',f=>f.phase4.phase4_data_dependencies.push(f.phase4.phase4_data_dependencies[0]),f=>f.phase4.phase4_associations.push({type:'flow'})]){const f=fixture();f.phase4={phase4_associations:[],phase4_data_dependencies:deriveFlows(f).dependencies};mutate(f);assert.equal(validateFlows(f).ok,false);}});
test('rol explícito se conserva; falta req_id se reporta sin inventarlo',()=>{const f=fixture();f.domainModel.clases[0].categoria='rol';delete f.specs[0].main_flow[0].req_id;const r=deriveFlows(f);assert.equal(r.dependencies.length,1);assert.equal(r.dependencies[0].evidence.req_id,null);assert.equal(r.warnings.length,1);});

test('CLI derive y validate leen Fase 2 y rechazan resumen perdido', async()=>{
 const {mkdtempSync,writeFileSync}=await import('node:fs');
 const {tmpdir}=await import('node:os');
 const {join}=await import('node:path');
 const {fileURLToPath}=await import('node:url');
 const {spawnSync}=await import('node:child_process');
 const f=fixture(), path=join(mkdtempSync(join(tmpdir(),'data-flow-')),'fixture.json');
 const payload={use_case_model:f.useCaseModel,domain_model:f.domainModel,specs:f.specs,phase2:f.phase2,phase3:f.phase3};
 const run=(mode)=>spawnSync(process.execPath,[fileURLToPath(new URL('../validate-flow.mjs',import.meta.url)),'--input',path,'--mode',mode],{encoding:'utf8'});
 writeFileSync(path,JSON.stringify(payload));
 const derived=run('derive'); assert.equal(derived.status,0,derived.stderr); assert.ifError(derived.error);
 payload.phase4={phase4_associations:[],phase4_data_dependencies:JSON.parse(derived.stdout).dependencies};
 writeFileSync(path,JSON.stringify(payload)); assert.equal(run('validate').status,0);
 delete payload.phase3.data_consumption;writeFileSync(path,JSON.stringify(payload));assert.equal(run('derive').status,1);
});

// Entrega del dato: por invocacion si el servicio dueño ya invoca al consumidor; por consulta si no.
function conLlamada(tipo) {
  const f = fixture();
  f.useCaseModel.use_cases.push({ id_uc: 'X' });
  f.phase3.phase3_grouping[2].use_case_ids = ['X'];
  f.useCaseModel.relationships = tipo ? [tipo === 'EXTEND' ? { type: 'EXTEND', source_id: 'C', target_id: 'X' } : { type: tipo, source_id: 'X', target_id: 'C' }] : [];
  return deriveFlows(f);
}
test('delivery: include del dueño al consumidor entrega el dato en la invocacion', () => {
  const r = conLlamada('INCLUDE');
  assert.deepEqual(r.errors, []);
  assert.equal(r.dependencies[0].delivery, 'invocation');
  assert.equal(r.by_invocation, r.dependencies.length);
});
test('delivery: en extend el llamador es el caso base, no el extensor', () => {
  // extend: source=extensor C, target=base X. El BASE (X, del dueño) llama al extensor (C, consumidor).
  assert.equal(conLlamada('EXTEND').dependencies[0].delivery, 'invocation');
});
test('delivery: sin llamada del dueño al consumidor, el consumidor consulta', () => {
  const r = conLlamada(null);
  assert.equal(r.dependencies[0].delivery, 'query');
  assert.equal(r.by_invocation, 0);
});
test('delivery: una dependencia interna no lleva el campo', () => {
  const f = fixture();
  f.phase3.phase3_grouping[2].object_ids = [];
  f.phase3.phase3_grouping[0].object_ids = ['D'];
  f.phase3.data_consumption = [];
  const r = deriveFlows(f);
  assert.equal(r.dependencies[0].scope, 'internal');
  assert.equal('delivery' in r.dependencies[0], false);
});
