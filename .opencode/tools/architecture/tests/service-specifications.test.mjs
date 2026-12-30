import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {deriveBoundaryPlan} from '../boundary-plan.mjs';
import {validateServiceSpecifications,methodLabel,checkRelationshipCalls} from '../validate-service-specifications.mjs';
import {validate as validateContracts} from '../validate-contracts.mjs';
import {computeLcomAndWsic,computeCbm,dependencyCycles} from '../../metrics/modularity.mjs';
function fixture(){
 const requirements=[1,2,3,4].map(n=>({id:`R${n}`,texto:`Acción explícita ${n}`,clasificacion:'funcional',estado_consolidacion:'unico'}));
 const model={actors:[{id_actor:'H',nombre:'Usuario',tipo:'humano'},{id_actor:'E',nombre:'Sistema académico',tipo:'sistema_externo'},{id_actor:'T',nombre:'Temporizador',tipo:'disparador_interno'}],use_cases:[1,2,3,4].map(n=>({id_uc:`U${n}`,nombre:`Caso ${n}`,req_ids:[`R${n}`]})),relationships:[{type:'INCLUDE',source_id:'U1',target_id:'U4'},{type:'INCLUDE',source_id:'U1',target_id:'U2'}]};
 const phase3={phase3_grouping:[{group_id:'G1',service_name:'Inscripciones',use_case_ids:['U1','U3','U4']},{group_id:'G2',service_name:'Catálogos',use_case_ids:['U2']}]};
 const ucSpecs=[1,2,3,4].map(n=>({id_uc:`U${n}`,req_ids:[`R${n}`],triggers:n===4?[]:[{trigger_id:'TR',kind:({1:'human',2:'external',3:'temporal'})[n],actor_id:({1:'H',2:'E',3:'T'})[n],description:`Inicio ${n}`,req_id:`R${n}`,text:`Acción explícita ${n}`}],external_interactions:n===2||n===3?[{interaction_id:'I',external_system:n===2?'Sistema académico':'Correo',direction:n===2?'inbound':'outbound',flow:'main',step:1,req_id:`R${n}`,text:`Paso ${n}`}]:[],main_flow:[{step:1,description:`Paso ${n}`,req_id:`R${n}`}]}));
 const data={project_id:'P',model,phase3,ucSpecs,requirements};
 const plan=deriveBoundaryPlan(data);assert.equal(plan.ok,true,plan.errors.join('\n'));
 data.architecture={boundary_plan:plan,service_architecture:[]};
 data.catalogs=plan.services.map(s=>({project_id:'P',module:'architecture',group_id:s.group_id,service_name:s.service_name,operations:s.use_case_ids.map(id=>({operation_id:`EXEC:${id}`,name:`hacer${id}`,parameters:[{name:'dato',type:'String'}],return_type:'void',use_case_id:id,requirements:[`R${id.slice(1)}`]})),external_ports:[],dtos:[],enums:[]}));
 for(const l of plan.links){const c=data.catalogs.find(c=>c.group_id===l.group_id);c.external_ports.push({port_id:l.port_id,direction:l.direction,external_system_id:l.external_system_id,external_system_name:plan.external_systems.find(e=>e.external_system_id===l.external_system_id).name,interaction_ids:l.interaction_ids,methods:l.interaction_ids.map(id=>{const x=plan.interactions.find(x=>x.interaction_id===id),op=c.operations.find(op=>op.use_case_id===x.use_case_id);return {...op,...(l.direction==='outbound'?{operation_id:`OUT:${id}`,name:`enviar${x.use_case_id}`,requirements:[x.req_id]}:{}),interaction_ids:[id]};})});}
 const c={id:'00000000-0000-4000-8000-0000000000c1',contract_name:'GatewayToInscripciones',data_dependency_ids:[],provider_interface:{service_name:'Inscripciones',interface_name:'Entrada',use_case_ids:['U1'],requirements:['R1']},consumer_interface:{service_name:'Gateway',interface_name:'Gateway',use_case_ids:[],requirements:[]}};
 const c2={id:'00000000-0000-4000-8000-0000000000c2',contract_name:'InscripcionesToCatalogos',data_dependency_ids:[],provider_interface:{service_name:'Catálogos',interface_name:'Catalogos',use_case_ids:['U2'],requirements:['R2']},consumer_interface:{service_name:'Inscripciones',interface_name:'Consulta',use_case_ids:[],requirements:[]}};
 data.contracts=[c,c2];
 data.contractSpecs=data.contracts.map(c=>{const op=data.catalogs.find(cat=>cat.service_name===c.provider_interface.service_name).operations.find(op=>op.use_case_id===c.provider_interface.use_case_ids[0]);return {service_contract_id:c.id,contract_name:c.contract_name,dtos:[],enums:[],interfaces:[{role:'provider',service_name:c.provider_interface.service_name,methods:[{...op,traceability:{use_case_id:op.use_case_id,requirements:op.requirements,data_dependency_ids:[]}}]}]};});
 const calls=[];
 for(const s of plan.services) for(const id of s.use_case_ids){const t=plan.triggers.find(t=>t.use_case_id===id),x=plan.interactions.find(x=>x.use_case_id===id&&x.direction==='inbound');calls.push({use_case_id:id,operation_id:`EXEC:${id}`,from:t?.kind==='human'?'Gateway':t?.kind==='temporal'?plan.activations.find(a=>a.trigger_id===t.trigger_id).alias:t?.kind==='external'?plan.external_systems.find(e=>e.external_system_id===t.external_system_id).alias:s.alias,to:s.alias,trigger_id:t?.trigger_id||null,interaction_id:x?.interaction_id||null,flow:x?.flow||null,step:x?.step||null});}
 for(const x of plan.interactions.filter(x=>x.direction==='outbound'))calls.push({use_case_id:x.use_case_id,operation_id:`OUT:${x.interaction_id}`,from:plan.services.find(s=>s.group_id===x.group_id).alias,to:plan.external_systems.find(e=>e.external_system_id===x.external_system_id).alias,interaction_id:x.interaction_id,trigger_id:null,flow:x.flow,step:x.step});
 // A2: cada include se ve como llamada en la secuencia del caso base (U1 → U4 interno; U1 → U2 entre servicios).
 const svcOf=id=>plan.services.find(s=>s.use_case_ids.includes(id));
 for(const r of model.relationships.filter(r=>r.type==='INCLUDE'))calls.push({use_case_id:r.source_id,operation_id:`EXEC:${r.target_id}`,from:svcOf(r.source_id).alias,to:svcOf(r.target_id).alias,interaction_id:null,trigger_id:null,flow:'main',step:1});
 const participants=new Map([...plan.services.map(s=>[s.alias,s.service_name]),...plan.external_systems.map(e=>[e.alias,e.name]),...plan.activations.map(t=>[t.alias,t.name]),['Gateway','Gateway']]);
 const operations=data.catalogs.flatMap(c=>[...c.operations,...c.external_ports.filter(p=>p.direction==='outbound').flatMap(p=>p.methods)]);
 data.sequence={operation_calls:calls,sequences:model.use_cases.map(u=>{const list=calls.filter(c=>c.use_case_id===u.id_uc),svc=plan.services.find(s=>s.use_case_ids.includes(u.id_uc));return {use_case_id:u.id_uc,title:'Caso',service_name:svc.service_name,contracts:[],participants:[...new Set(list.flatMap(c=>[c.from,c.to]))].map(a=>({alias:a,name:participants.get(a)})),steps:list.map(c=>({type:'message',from:c.from,to:c.to,kind:'sync',label:methodLabel(operations.find(o=>o.operation_id===c.operation_id))}))};})};
 return data;
}
test('cuatro caminos completos: humano, externo inbound, temporal outbound e include interno',()=>{
 const d=fixture();for(const stage of ['plan','catalog','sequences']){const r=validateServiceSpecifications(d,stage);assert.equal(r.ok,true,`${stage}: ${r.errors.join('\n')}`)}
 assert.equal(validateContracts({...d,specs:d.contractSpecs}).ok,true);
 assert.equal(d.catalogs.flatMap(c=>c.operations).length,4);
});
test('rechaza operaciones ausentes, duplicadas, firmas divergentes y catálogo obsoleto',()=>{
 for(const mutate of [d=>d.catalogs[0].operations.pop(),d=>d.catalogs[0].operations.push(d.catalogs[0].operations[0]),d=>d.contractSpecs[0].interfaces[0].methods[0].name='inventado',d=>d.catalogs.push({...d.catalogs[0],group_id:'antiguo'})]){const d=fixture();mutate(d);assert.equal(validateServiceSpecifications(d).ok,false);}
});
test('rechaza frontera invertida, sistema inventado, evidencia inválida y root sin disparador',()=>{
 for(const mutate of [d=>d.catalogs[0].external_ports[0].direction='inbound',d=>d.catalogs[0].external_ports[0].external_system_name='Inventado',d=>d.ucSpecs[2].external_interactions[0].text='No es el paso',d=>d.ucSpecs[2].triggers=[],d=>d.ucSpecs[1].external_interactions=[]]){const d=fixture();mutate(d);assert.equal(validateServiceSpecifications(d).ok,false);}
});
test('consultas con requisito no sustituyen ejecución y temporales no entran por Gateway',()=>{
 const d=fixture();d.catalogs[0].operations=d.catalogs[0].operations.filter(o=>o.use_case_id!=='U3');d.contractSpecs[0].interfaces[0].methods.push({name:'consulta',parameters:[],return_type:'String',traceability:{use_case_id:null,requirements:['R3'],data_dependency_ids:['DATA']}});assert.equal(validateServiceSpecifications(d).ok,false);
 const e=fixture();e.contracts[0].provider_interface.use_case_ids.push('U3');assert.equal(validateServiceSpecifications(e).ok,false);
});
test('secuencia/manifiesto: no admite firmas inventadas, línea de vida o servicio ajenos, secuencia repetida, firmas inventadas, dirección invertida ni pérdida de paso',()=>{
 for(const mutate of [d=>{for(const q of d.sequence.sequences) for(const m of q.steps) if(m.label==='hacerU3(dato: String): void') m.label='inventada()';},d=>d.sequence.sequences.find(q=>q.use_case_id==='U3').participants[0].name='Otro',d=>d.sequence.sequences.find(q=>q.use_case_id==='U3').service_name='Otro',d=>d.sequence.sequences.push(d.sequence.sequences[0]),d=>d.sequence.operation_calls=d.sequence.operation_calls.filter(c=>!c.operation_id.startsWith('OUT:')),d=>d.sequence.operation_calls.find(c=>c.operation_id.startsWith('OUT:')).step=99,d=>d.sequence.operation_calls.find(c=>c.operation_id.startsWith('OUT:')).to='Gateway']){const d=fixture();mutate(d);const r=validateServiceSpecifications(d,'sequences');assert.equal(r.ok,false);}
});
test('tipos canónicos se reutilizan sin definiciones incompatibles',()=>{
 const d=fixture();d.catalogs[0].dtos=[{name:'Dato',kind:'DTO',fields:[{name:'id',type:'String'}]}];d.catalogs[0].operations.find(o=>o.use_case_id==='U1').parameters=[{name:'dato',type:'Dato'}];d.contractSpecs[0].interfaces[0].methods[0].parameters=[{name:'dato',type:'Dato'}];d.contractSpecs[0].dtos=[{dto_id:'DTO1',name:'Dato',kind:'DTO',fields:[{name:'id',type:'String'}]}];assert.equal(validateServiceSpecifications(d).ok,true);d.contractSpecs[0].dtos[0].fields[0].type='Integer';assert.equal(validateServiceSpecifications(d).ok,false);
});
test('servicio sin contratos conserva operación temporal',()=>{
 const d=fixture();d.ucSpecs[0].triggers=[];d.model.relationships.push({type:'INCLUDE',source_id:'U4',target_id:'U1'});d.contracts=d.contracts.filter(c=>c.consumer_interface.service_name!=='Gateway');d.contractSpecs=d.contractSpecs.filter(c=>c.service_contract_id!=='00000000-0000-4000-8000-0000000000c1');d.architecture.boundary_plan=deriveBoundaryPlan(d);assert.equal(validateServiceSpecifications(d,'plan').ok,true);
});
test('métricas no cuentan externos/Temporizador ni internas, y deduplican operación expuesta',()=>{
 const d=fixture(), metrics=computeLcomAndWsic(d.contractSpecs,d.catalogs);assert.deepEqual(metrics.wsic,{'Inscripciones':1,'Catálogos':1});
 const arch={service_architecture:[{contract_service:{kind:'external',participants:[{name:'Inscripciones',role:'consumer'},{name:'Correo',role:'provider'}]}},{contract_service:{kind:'activation',participants:[{name:'Temporizador',role:'consumer'},{name:'Inscripciones',role:'provider'}]}}]};assert.equal(dependencyCycles(arch).cycles,0);assert.deepEqual(computeCbm(arch),{cbm:{},names:[]});
});
test('CLI offline valida catálogo sin escribir Mongo',()=>{
 const dir=mkdtempSync(join(tmpdir(),'ag09-')),path=join(dir,'fixture.json');writeFileSync(path,JSON.stringify(fixture()));
 const script=new URL('../validate-service-specifications.mjs',import.meta.url).pathname;
 const r=spawnSync(process.execPath,[script,'--input',path,'--stage','sequences'],{encoding:'utf8'});assert.ifError(r.error);assert.equal(r.status,0,r.stdout+r.stderr);
});


test('proyecto exclusivamente temporal y externo funciona con cero contratos',()=>{
 const d=fixture();d.model.use_cases=d.model.use_cases.filter(u=>u.id_uc==='U3');d.model.relationships=[];
 d.phase3.phase3_grouping=[{group_id:'G1',service_name:'Inscripciones',use_case_ids:['U3']}];
 d.ucSpecs=d.ucSpecs.filter(s=>s.id_uc==='U3');d.catalogs=d.catalogs.filter(c=>c.group_id==='G1');d.catalogs[0].operations=d.catalogs[0].operations.filter(o=>o.use_case_id==='U3');
 d.contracts=[];d.contractSpecs=[];d.architecture.boundary_plan=deriveBoundaryPlan(d);
 d.sequence.operation_calls=d.sequence.operation_calls.filter(c=>c.use_case_id==='U3');d.sequence.sequences=d.sequence.sequences.filter(q=>q.use_case_id==='U3');
 for(const stage of ['catalog','sequences']) assert.equal(validateServiceSpecifications(d,stage).ok,true,stage);
 assert.deepEqual(computeLcomAndWsic([],d.catalogs).wsic,{Inscripciones:0});
});

test('A2: include interno dibujado como nota en vez de llamada es error',()=>{
 const d=fixture();const q=d.sequence.sequences.find(q=>q.use_case_id==='U1');
 const i=q.steps.findIndex(m=>m.from===m.to&&m.label?.startsWith('hacerU4('));assert.ok(i>=0,'el fixture trae la llamada interna');
 q.steps[i]={type:'note',over:[q.steps[i].from],text:'El sistema ejecuta el caso de uso U4.'};
 const r=validateServiceSpecifications(d,'sequences');assert.equal(r.ok,false);
 assert.ok(r.errors.some(e=>e.includes('include U1 → U4')&&e.includes('llamada del servicio a sí mismo')),r.errors.join('\n'));
});
// Datos mínimos para checkRelationshipCalls: A y B en S1, C en S2.
const relPlan={services:[{group_id:'G1',alias:'S1',use_case_ids:['A','B']},{group_id:'G2',alias:'S2',use_case_ids:['C']}]};
const relOps=new Map([['EXEC:B',{name:'hacerB',parameters:[],return_type:'void'}],['EXEC:C',{name:'hacerC',parameters:[{name:'x',type:'String'}],return_type:'String'}]]);
const msg=(from,to,label)=>({type:'message',from,to,kind:'sync',label});
const call=(uc,exec,from,to)=>({use_case_id:uc,operation_id:`EXEC:${exec}`,from,to});
test('A2: include interno como llamada a sí mismo y cross como mensaje entre servicios pasan',()=>{
 const model={relationships:[{type:'INCLUDE',source_id:'A',target_id:'B'},{type:'INCLUDE',source_id:'A',target_id:'C'}]};
 const seq={operation_calls:[call('A','B','S1','S1'),call('A','C','S1','S2')],sequences:[{use_case_id:'A',steps:[msg('S1','S1','hacerB(): void'),msg('S1','S2','hacerC(x: String): String'),{type:'message',from:'S2',to:'S1',kind:'reply',label:'String'}]}]};
 assert.deepEqual(checkRelationshipCalls(seq,relPlan,relOps,model),[]);
});
test('A2: extend exige el mensaje dentro de un fragmento opt/alt/break',()=>{
 const model={relationships:[{type:'EXTEND',source_id:'B',target_id:'A',condition:'si aplica'}]};   // B extiende a A: A llama a B
 const suelto={operation_calls:[call('A','B','S1','S1')],sequences:[{use_case_id:'A',steps:[msg('S1','S1','hacerB(): void')]}]};
 const errs=checkRelationshipCalls(suelto,relPlan,relOps,model);assert.equal(errs.length,1);assert.match(errs[0],/fuera de un fragmento/);
 const enOpt={...suelto,sequences:[{use_case_id:'A',steps:[{type:'fragment',operator:'opt',operands:[{guard:'si aplica',steps:[msg('S1','S1','hacerB(): void')]}]}]}]};
 assert.deepEqual(checkRelationshipCalls(enOpt,relPlan,relOps,model),[]);
 const enLoop={...suelto,sequences:[{use_case_id:'A',steps:[{type:'fragment',operator:'loop',operands:[{guard:'cada uno',steps:[msg('S1','S1','hacerB(): void')]}]}]}]};
 assert.equal(checkRelationshipCalls(enLoop,relPlan,relOps,model).length,1);
});
test('A2: mensaje sin registro en operation_calls, retorno en lugar de llamada y firma distinta son errores',()=>{
 const model={relationships:[{type:'INCLUDE',source_id:'A',target_id:'C'}]};
 const sinRegistro={operation_calls:[],sequences:[{use_case_id:'A',steps:[msg('S1','S2','hacerC(x: String): String')]}]};
 assert.match(checkRelationshipCalls(sinRegistro,relPlan,relOps,model).join(),/sin registro en operation_calls/);
 const soloRetorno={operation_calls:[call('A','C','S1','S2')],sequences:[{use_case_id:'A',steps:[{type:'message',from:'S1',to:'S2',kind:'reply',label:'hacerC(x: String): String'}]}]};
 assert.match(checkRelationshipCalls(soloRetorno,relPlan,relOps,model).join(),/sin mensaje con la firma canónica/);
 const otraFirma={operation_calls:[call('A','C','S1','S2')],sequences:[{use_case_id:'A',steps:[msg('S1','S2','hacerC(): String')]}]};
 assert.equal(checkRelationshipCalls(otraFirma,relPlan,relOps,model).length,1);
});
