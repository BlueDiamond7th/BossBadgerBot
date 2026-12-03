import test from 'node:test';
import assert from 'node:assert/strict';
import { Repository } from '../src/store/repository.ts';
import { PartyService, createPartyWith } from '../src/store/party-service.ts';
import { createHandler } from '../src/discord/handler.ts';
import { parseBossList, parseCharacterList, pickRepresentatives, bossOptionGroups, memberMentions } from '../src/core/party-input.ts';
import * as views from '../src/discord/views/index.ts';

const ctx=(userId='u1')=>({guildId:'g',threadId:'t',userId,isManager:false,eligibleOwnerIds:new Set(['u1','u2','u3','u4'])});
function setup(t) {
  const repository=new Repository(':memory:');t.after(()=>repository.close());
  const service=new PartyService(repository);service.start(ctx(),'start');
  const add=(owner,name,world='크로아')=>service.register(ctx(owner),{name,world,job:'히어로'},`r-${name}`);
  const chars={a1:add('u1','도토리'),a2:add('u1','도토리부캐'),b1:add('u2','모찌빵'),c1:add('u3','감자','루나'),d1:add('u4','콩떡')};
  return {repository,service,chars};
}

test('boss text accepts 노멀/익스 aliases, short names and either word order',()=>{
  const r=parseBossList('노멀 찬란한 흉성, 하드 대적자, 칼로스 카오스, 익스 스우, 이지 진힐라, 노말 없는보스');
  assert.deepEqual(r.bosses,[{bossId:'star',difficulty:'노말'},{bossId:'adversary',difficulty:'하드'},{bossId:'kalos',difficulty:'카오스'},{bossId:'lotus',difficulty:'익스트림'}]);
  assert.deepEqual(r.errors.map(e=>e.split(':')[0]),['이지 진힐라','노말 없는보스']);
  assert.match(r.errors[0],/이지 난이도가 없어요/);
});
test('boss dropdowns split the 49 boss/difficulty pairs into 24 + 25 options',()=>{
  const [classic,grandis]=bossOptionGroups();
  assert.equal(classic.length,24);assert.equal(grandis.length,25);
  assert.ok(classic.some(o=>o.value==='seren:익스트림'));assert.ok(grandis.some(o=>o.value==='kalos:카오스'));
  assert.equal(new Set([...classic,...grandis].map(o=>o.value)).size,49);
});
test('character names and @ picks resolve to one strongest character per person in one world',t=>{
  const {service,chars}=setup(t),s=service.snapshot(ctx());
  const named=parseCharacterList(s,'도토리, 모찌빵 ,없는캐릭');
  assert.deepEqual(named.ids,[chars.a1.id,chars.b1.id]);assert.match(named.errors[0],/등록된 캐릭터가 아니에요/);
  const stats=new Map([[chars.a1.id,{power:'100'}],[chars.a2.id,{power:'900'}]]);
  const picks=pickRepresentatives(s,['u1','u2','u3','u9'],stats as any);
  assert.deepEqual(picks.ids,[chars.a2.id,chars.b1.id],'u1 brings the stronger 도토리부캐');
  assert.deepEqual(picks.errors.map(e=>e.split(':')[0]),['<@u3>','<@u9>']);assert.match(picks.errors[0],/크로아 월드에/);
});
test('creation adds what passes and reports the rest instead of failing the whole form',t=>{
  const {service,chars}=setup(t);
  const many=parseBossList('하드 스우, 익스 스우, 하드 데미안, 카오스 가엔슬, 하드 루시드, 하드 윌, 카오스 더스크, 하드 진힐라, 하드 듄켈, 하드 세렌, 이지 칼로스, 이지 카링, 노말 림보').bosses;
  const r=createPartyWith(service,ctx(),{name:'목요일팟',characterIds:[chars.a1.id,chars.a2.id,chars.b1.id,chars.c1.id],bosses:many},'req');
  assert.deepEqual(r.party.characterIds,[chars.a1.id,chars.b1.id]);
  assert.equal(r.party.bosses.length,11,'12 requested within limit minus the duplicate 스우');
  assert.deepEqual(r.skipped.map(x=>x.split(':')[0]),['도토리부캐','감자','익스트림 스우','노말 림보']);
  assert.match(r.skipped.at(-1),/최대 12개/);
  // A retried Discord request does not create a second party.
  createPartyWith(service,ctx(),{name:'목요일팟',characterIds:[chars.a1.id],bosses:[]},'req');
  assert.equal(service.snapshot(ctx()).parties.length,1);
  const empty=createPartyWith(service,ctx(),{name:'이름만'},'req2');
  assert.deepEqual([empty.party.characterIds.length,empty.party.bosses.length,empty.skipped.length],[0,0,0]);
  assert.deepEqual(memberMentions(r.added,'목요일팟','u1'),{users:['u2'],content:'<@u2> **모찌빵**이(가) **목요일팟** 파티에 편성됐어요.'});
  assert.equal(memberMentions([chars.a1],'x','u1'),null);
});

let n=0;
function fake(type,props={}) {
  return {id:`i${++n}`,user:{id:'u1'},guildId:'g',channel:{id:'t',isThread:()=>true},outputs:[],followUps:[],inGuild:()=>true,
    isAutocomplete:()=>type==='auto',isChatInputCommand:()=>type==='command',isButton:()=>type==='button',isStringSelectMenu:()=>type==='select',isUserSelectMenu:()=>false,isModalSubmit:()=>type==='modal',
    message:{flags:{has:()=>true}},async deferReply(){this.deferred=true;},async deferUpdate(){this.deferred=true;},async deleteReply(){},
    async editReply(p){this.outputs.push(p);},async reply(p){this.outputs.push(p);},async followUp(p){this.followUps.push(p);},async showModal(p){this.outputs.push(p);},async respond(p){this.outputs.push(p);},...props};
}
const handlerFor=service=>createHandler({service,guildId:'g',verifyContext:async i=>({...ctx(i.user.id),eligibleOwnerIds:undefined}),resolveOwners:async(_,ids)=>new Set([...ids].filter(id=>id!=='u4'))});
test('creation form lists only people with characters; bosses are added afterwards in one tiered form',async t=>{
  const {service,chars}=setup(t),handler=handlerFor(service);
  const open=fake('button',{customId:'mp:create'});await handler(open);
  const form=open.outputs[0].toJSON();
  assert.deepEqual(form.components.map(c=>[c.label,c.component.type]),[['파티 이름',4],['참여할 사람 (최대 6명)',3]]);
  // The caller first, then everyone else who registered characters, with their strongest character.
  assert.deepEqual(form.components[1].component.options.map(o=>[o.value,o.label]),[['u1','도토리 외 1개'],['u3','감자'],['u2','모찌빵'],['u4','콩떡']]);
  const fields={getTextInputValue:()=>'목요일팟',getStringSelectValues:id=>id==='members'?['u1','u2','u4']:[]};
  const submit=fake('modal',{customId:'mp:modal:create',fields,message:undefined});await handler(submit);
  const p=service.snapshot(ctx()).parties[0];
  assert.deepEqual(p.characterIds,[chars.a1.id,chars.b1.id]);assert.deepEqual(p.bosses,[]);
  assert.match(submit.outputs[0].content,/^\*\*목요일팟\*\* 파티를 만들었어요\. 캐릭터 2명 · 보스 0개\n건너뛴 항목:\n• <@u4>: 현재 채널\/스레드 참가자가 아니에요\./);
  assert.deepEqual(submit.followUps[0],{content:'<@u2> **모찌빵**이(가) **목요일팟** 파티에 편성됐어요.',allowedMentions:{users:['u2'],parse:[]}});
  // 보스 추가: four tier dropdowns; picks from several tiers are added at once, a second difficulty of the same boss is skipped.
  const add=fake('button',{customId:`mp:addboss:${p.id}:0:${p.version}`});await handler(add);
  const bossForm=add.outputs[0].toJSON();
  assert.deepEqual(bossForm.components.map(c=>c.label),['검밑솔 (검마 포함)','익스 흉성 (~노멀 찬란한 흉성)','하드보스 (~하드 발드릭스)','익스트림 라인']);
  assert.ok(bossForm.components[2].component.options.some(o=>o.label==='익스트림 선택받은 세렌'));
  assert.ok(bossForm.components[3].component.options.some(o=>o.label==='하드 유피테르'));
  const picks={tier0:['blackmage:하드'],tier1:['star:노말'],tier2:['adversary:하드'],tier3:['adversary:익스트림']};
  const sendBosses=fake('modal',{customId:bossForm.custom_id,message:undefined,fields:{getStringSelectValues:id=>picks[id]??[]}});await handler(sendBosses);
  assert.deepEqual(service.getParty(ctx(),p.id).bosses.map(b=>`${b.difficulty} ${b.bossId}`),['하드 blackmage','노말 star','하드 adversary']);
  assert.match(sendBosses.outputs[0].content,/^보스 3개를 추가했어요\.\n건너뛴 항목:\n• 익스트림 최초의 대적자: 이미 등록된 보스예요/);
  // Bosses already in the party are not offered again.
  const again=fake('button',{customId:`mp:addboss:${p.id}:0:${service.getParty(ctx(),p.id).version}`});await handler(again);
  assert.ok(!JSON.stringify(again.outputs[0].toJSON()).includes('adversary:'));
  // Someone without characters cannot open the form.
  const stranger=fake('button',{user:{id:'u9'},customId:'mp:create'});await handler(stranger);
  assert.match(stranger.outputs[0].content,/봇에 캐릭터를 등록한 사람만 파티를 만들 수 있어요/);
  // A form opened before the update (@ picker and two boss menus) still works.
  const legacy=fake('modal',{customId:'mp:modal:create',message:undefined,fields:{getTextInputValue:()=>'옛양식',getSelectedUsers:()=>new Map([['u2',{}]]),getStringSelectValues:id=>id==='bossA'?['seren:하드']:[]}});await handler(legacy);
  assert.match(legacy.outputs[0].content,/캐릭터 1명 · 보스 1개$/);
});
test('/파티 생성 takes comma lists for characters and bosses, and autocompletes the last name',async t=>{
  const {service,chars}=setup(t),handler=handlerFor(service);
  const values={'이름':'금요일팟','캐릭터':'도토리,모찌빵','보스':'노멀 찬란한 흉성, 노멀 발드릭스, 하드 없는보스'};
  const cmd=fake('command',{commandName:'파티',options:{getSubcommand:()=>'생성',getString:k=>values[k]??null,getBoolean:()=>null,getUser:()=>null}});await handler(cmd);
  const p=service.snapshot(ctx()).parties[0];
  assert.deepEqual(p.characterIds,[chars.a1.id,chars.b1.id]);assert.deepEqual(p.bosses.map(b=>b.bossId),['star','baldrix']);
  assert.match(cmd.outputs[0].content,/하드 없는보스: 난이도와 보스 이름을 확인해 주세요/);
  assert.equal(cmd.followUps[0].allowedMentions.users[0],'u2');
  const auto=fake('auto',{commandName:'파티',createdTimestamp:Date.now(),options:{getSubcommand:()=>'생성',getFocused:()=>({name:'캐릭터',value:'도토리, 모'}),getString:()=>null}});await handler(auto);
  assert.deepEqual(auto.outputs[0].map(o=>o.value),['도토리,모찌빵']);
  assert.match(auto.outputs[0][0].name,/^도토리,모찌빵 \(크로아 · 히어로\)$/);
});
test('adding a character from the party screen notifies its registrant',async t=>{
  const {service,chars}=setup(t),handler=handlerFor(service);
  const p=service.createParty(ctx(),'A','p');
  const add=fake('select',{customId:`mp:selectmember:${p.id}:${p.version}`,values:[chars.b1.id]});await handler(add);
  assert.equal(add.followUps[0].content,'<@u2> **모찌빵**이(가) **A** 파티에 편성됐어요.');
  const own=fake('select',{customId:`mp:selectmember:${p.id}:${service.getParty(ctx(),p.id).version}`,values:[chars.a1.id]});await handler(own);
  assert.equal(own.followUps.length,0,'no notice for your own character');
});
test('파티 해체: creator or server manager only, after a confirmation; boss removal shows the difficulty',async t=>{
  const {service,chars}=setup(t);
  const handler=createHandler({service,guildId:'g',verifyContext:async i=>({...ctx(i.user.id),isServerManager:i.user.id==='admin'}),resolveOwners:async(_,ids)=>new Set(ids)});
  const p=service.createParty(ctx(),'해체팟','p');service.addCharacter(ctx(),p.id,chars.a1.id,'c');service.addBoss(ctx(),p.id,'seren','익스트림','b');
  const v=service.getParty(ctx(),p.id).version;
  // Boss removal lists "익스트림 선택받은 세렌".
  const del=fake('button',{customId:`mp:delboss:${p.id}:0:${v}`});await handler(del);
  assert.deepEqual(del.outputs[0].components[0].toJSON().components[0].options.map(o=>o.label),['익스트림 선택받은 세렌']);
  // The red button is on the creator's party screen, not on someone else's.
  const mine=fake('button',{customId:`mp:detail:${p.id}`});await handler(mine);
  const red=mine.outputs[0].components.flatMap(r=>r.toJSON().components).find(c=>c.label==='파티 해체');
  assert.equal(red.style,4);assert.equal(red.custom_id,`mp:disband:${p.id}:${v}`);
  const other=fake('button',{user:{id:'u2'},customId:`mp:detail:${p.id}`});await handler(other);
  assert.ok(!other.outputs[0].components.flatMap(r=>r.toJSON().components).some(c=>c.label==='파티 해체'));
  const sneak=fake('button',{user:{id:'u2'},customId:red.custom_id});await handler(sneak);assert.match(sneak.outputs[0].content,/만든 사람 또는 서버 관리자만/);
  // Confirmation first; then the party is gone.
  const ask=fake('button',{customId:red.custom_id});await handler(ask);
  assert.match(ask.outputs[0].content,/해체할까요\? 되돌릴 수 없어요/);
  const yes=fake('button',{customId:ask.outputs[0].components[0].toJSON().components[0].custom_id});await handler(yes);
  assert.match(yes.outputs[0].content,/\*\*해체팟\*\* 파티를 해체했어요/);
  assert.ok(!service.snapshot(ctx()).parties.some(x=>x.id===p.id));
  // A server manager may disband someone else's party.
  const q=service.createParty(ctx('u2'),'남의팟','q');
  const adminAsk=fake('button',{user:{id:'admin'},customId:`mp:disband:${q.id}:${q.version}`});await handler(adminAsk);
  const adminYes=fake('button',{user:{id:'admin'},customId:adminAsk.outputs[0].components[0].toJSON().components[0].custom_id});await handler(adminYes);
  assert.equal(service.snapshot(ctx()).parties.length,0);
});
test('the party screen offers a jump to the viewer\'s other parties',async t=>{
  const {service,chars}=setup(t),handler=handlerFor(service);
  const a=service.createParty(ctx(),'A팟','a');service.addCharacter(ctx(),a.id,chars.a1.id,'ca');
  const b=service.createParty(ctx('u2'),'B팟','b');service.addCharacter(ctx('u2'),b.id,chars.a2.id,'cb');
  service.createParty(ctx('u2'),'남의팟','c');
  const open=fake('button',{customId:`mp:detail:${a.id}`});await handler(open);
  const menu=open.outputs[0].components.map(r=>r.toJSON().components[0]).find(c=>c.custom_id==='mp:open');
  assert.deepEqual(menu.options.map(o=>[o.label,o.default]),[['A팟',true],['B팟',false]]);
  const jump=fake('select',{customId:'mp:open',values:[b.id]});await handler(jump);
  assert.match(jump.outputs[0].embeds[0].toJSON().title,/B팟/);
});
