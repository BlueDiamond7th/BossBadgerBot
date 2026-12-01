import test from 'node:test';
import assert from 'node:assert/strict';
import { Repository } from '../src/store/repository.ts';
import { DomainError } from '../src/core/errors.ts';
import { ErrorLog, classify, describe, report, setErrorSink, ERROR_MAX, ERROR_TTL } from '../src/ops/error-log.ts';
import { createHandler } from '../src/discord/handler.ts';

const ctx={guildId:'g',threadId:'t',userId:'u1',isManager:false,eligibleOwnerIds:new Set(['u1'])};
let n=0;
function fake(type,props={}): any {
  return {id:`i${++n}`,user:{id:'u1'},guildId:'g',channel:{id:'t',isThread:()=>true},createdTimestamp:Date.now(),deferred:false,replied:false,outputs:[],
    inGuild:()=>true,isAutocomplete:()=>false,isChatInputCommand:()=>type==='command',isButton:()=>type==='button',isStringSelectMenu:()=>type==='select',isModalSubmit:()=>false,isUserSelectMenu:()=>false,
    message:{flags:{has:()=>false}},memberPermissions:{has:()=>true},
    async deferReply(){this.deferred=true;},async deferUpdate(){this.deferred=true;},async deleteReply(){},
    async editReply(p){this.outputs.push(p);},async reply(p){this.outputs.push(p);},async followUp(p){this.outputs.push(p);},...props};
}
function setup(t,{now=()=>Date.now()}={}) {
  const repo=new Repository(':memory:'),log=new ErrorLog(repo,now);setErrorSink(log);
  t.after(()=>{setErrorSink(null);repo.close();});
  return {repo,log};
}
const quiet=t=>{const warn=console.warn;console.warn=()=>{};t.after(()=>{console.warn=warn;});};

test('only unexpected, timeout and external failures are kept; rule messages are not',()=>{
  assert.equal(classify(new DomainError('이미 등록된 캐릭터예요.','DUPLICATE')),null);
  assert.equal(classify(new DomainError('넥슨 오류','NEXON_HTTP')),'external');
  assert.equal(classify(new DomainError('넥슨 지연','NEXON_NETWORK')),'timeout');
  assert.equal(classify(Object.assign(new Error('Unknown interaction'),{code:10062})),'timeout');
  assert.equal(classify(new TypeError('x is undefined')),'error');
});
test('stored text masks token-like strings and shortens paths',()=>{
  const e=new Error(`bad key ${'A'.repeat(40)}`);e.stack=`Error: bad\n    at run (file:///home/user/app/src/views.ts:10:5)\n    at x (/srv/node_modules/discord.js/a.js:1:1)`;
  const d=describe(e);
  assert.ok(!d.message.includes('A'.repeat(40))&&d.message.includes('[masked]'));
  assert.match(d.stack,/^at run src\/views\.ts:10:5/);assert.match(d.stack,/node_modules\/discord\.js/);assert.ok(!d.stack.includes('/home/user'));
});
test('repeats within ten minutes share one row; list filters by kind and server',t=>{
  let now=1_000_000;const {log}=setup(t,{now:()=>now});
  const a=log.record('error','interaction',new Error('boom'),{action:'mp:detail',guildId:'g'});
  now+=60_000;assert.equal(log.record('error','interaction',new Error('boom'),{action:'mp:detail',guildId:'g'}),a);
  now+=11*60_000;assert.notEqual(log.record('error','interaction',new Error('boom'),{action:'mp:detail',guildId:'g'}),a);
  log.record('external','spec-sync',new DomainError('x','NEXON_HTTP'),{guildId:'g'});
  log.record('error','interaction',new Error('other server'),{guildId:'g2'});
  log.record('background','process',new Error('no server'));
  const all=log.list({guildId:'g'});
  assert.equal(all.total,4,'own server rows plus process-level rows');
  assert.equal(all.entries.find(e=>e.id===a).count,2);
  assert.deepEqual(log.list({guildId:'g',kind:'external'}).entries.map(e=>e.code),['NEXON_HTTP']);
  assert.equal(log.get('g2',a),null,'other servers cannot open this server\'s rows');
  assert.equal(log.counts('g',86400_000).error,3);
});
test('old rows expire after 30 days and the table keeps at most 2,000 rows',t=>{
  let now=1_000_000_000;const {log,repo}=setup(t,{now:()=>now});
  log.record('error','old',new Error('old'),{guildId:'g'});
  now+=ERROR_TTL+1;
  for(let k=0;k<ERROR_MAX+5;k++) log.record('error','new',new Error(`e${k}`),{guildId:'g'});
  assert.equal(log.prune(),6);
  assert.equal(repo.db.prepare('SELECT COUNT(*) n FROM error_logs').get().n,ERROR_MAX);
  assert.equal(repo.db.prepare("SELECT COUNT(*) n FROM error_logs WHERE source='old'").get().n,0);
});
test('an unexpected failure shows its log number to the user and stores no user id',async t=>{
  quiet(t);const {log,repo}=setup(t);
  const handler=createHandler({guildId:'g',errorLog:log,service:{snapshot(){throw new Error('database exploded');}} as any,verifyContext:async()=>({...ctx}),resolveOwners:async()=>new Set(['u1'])});
  const i=fake('button',{customId:'mp:roster:all:0'});await handler(i);
  const entry=log.list({guildId:'g'}).entries[0];
  assert.match(i.outputs.at(-1).content,new RegExp(`오류 번호 #${entry.id}`));
  assert.equal(entry.action,'mp:roster');assert.equal(entry.message,'database exploded');assert.equal(entry.threadId,'t');
  assert.ok(!JSON.stringify(repo.db.prepare('SELECT * FROM error_logs').all()).includes('u1'));
  // A normal rule message is shown as before and not logged.
  const rule=createHandler({guildId:'g',errorLog:log,service:{snapshot(){throw new DomainError('먼저 /보스방 시작을 실행해 주세요.','NOT_STARTED');}} as any,verifyContext:async()=>({...ctx}),resolveOwners:async()=>new Set()});
  const r=fake('button',{customId:'mp:roster:all:0'});await rule(r);
  assert.equal(r.outputs.at(-1).content,'먼저 /보스방 시작을 실행해 주세요.');assert.equal(log.list({guildId:'g'}).total,1);
});
test('a late first reply is logged as a delay with its action',async t=>{
  quiet(t);const {log}=setup(t);
  const handler=createHandler({guildId:'g',errorLog:log,service:{snapshot(){return {characters:[],parties:[],version:1,boardMessageId:null};}} as any,verifyContext:async()=>({...ctx}),resolveOwners:async()=>new Set()});
  await handler(fake('button',{customId:'mp:roster:all:0',createdTimestamp:Date.now()-2800}));
  const e=log.list({guildId:'g',kind:'slow'}).entries[0];
  assert.equal(e.source,'interaction-ack');assert.equal(e.action,'mp:roster');assert.ok(e.durationMs>=2800);
});
test('/오류로그 is for server managers, pages and opens one entry',async t=>{
  quiet(t);const {log}=setup(t);
  for(let k=0;k<23;k++) report('interaction',new Error(`boom ${k}`),{action:`mp:x${k}`,guildId:'g'});
  report('spec-sync',new DomainError('넥슨','NEXON_HTTP'),{guildId:'g'});
  const handler=createHandler({guildId:'g',errorLog:log,service:{snapshot(){throw new Error('must not read a boss room');}} as any,verifyContext:async()=>assert.fail('no room check'),resolveOwners:async()=>new Set()});
  const command=(perm,kind=null)=>fake('command',{commandName:'오류로그',memberPermissions:{has:()=>perm},options:{getString:()=>kind,getSubcommand:()=>{throw new Error('none');}}});
  const denied=command(false);await handler(denied);assert.match(denied.outputs.at(-1).content,/서버 관리 권한/);
  const open=command(true);await handler(open);
  const first=open.outputs.at(-1),emb=first.embeds[0].toJSON();
  assert.match(emb.description,/오류 23 · 시간 초과 0 · 외부 API 1/);assert.match(emb.footer.text,/24건 · 1\/3쪽/);
  const ids=first.components.flatMap(r=>r.toJSON().components.map(c=>c.custom_id));
  assert.equal(new Set(ids).size,ids.length);assert.ok(ids.every(id=>id.length<=100));
  const next=fake('button',{customId:ids.find(id=>id.endsWith(':next'))});await handler(next);
  assert.match(next.outputs.at(-1).embeds[0].toJSON().footer.text,/2\/3쪽/);
  const external=fake('select',{customId:'mp:errlogkind',values:['external']});await handler(external);
  assert.match(external.outputs.at(-1).embeds[0].toJSON().description,/NEXON\\_HTTP/);
  const pick=fake('select',{customId:'mp:errlogshow:all:0',values:[String(log.list({guildId:'g'}).entries[0].id)]});await handler(pick);
  const detail=pick.outputs.at(-1).embeds[0].toJSON();
  assert.match(detail.title,/^오류 #\d+/);assert.ok(detail.fields.some(f=>f.name==='스택'));
});
