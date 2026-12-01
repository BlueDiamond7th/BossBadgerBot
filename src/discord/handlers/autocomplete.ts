import type { Kit } from '../kit.ts';

export async function autocomplete(k: Kit,i: any) {
  const {service,guildId,verifyContext}=k;
  let timer: NodeJS.Timeout|undefined;
  try {
    // Leave time for Discord delivery; slow permission checks must not expose data.
    const remaining=Math.max(0,2000-(Date.now()-(i.createdTimestamp??Date.now())));
    if(remaining===0) {await i.respond([]);return;}
    const ctx=await Promise.race([
      verifyContext(i,guildId),
      new Promise<null>(resolve=>{timer=setTimeout(()=>resolve(null),remaining);}),
    ]);
    clearTimeout(timer);
    if(!ctx) {await i.respond([]);return;}
    const s=service.snapshot(ctx),focused=i.options.getFocused(true),query=String(focused.value).toLocaleLowerCase();
    const sub=i.options.getSubcommand();let items: {name: string; value: string}[]=[];
    if(focused.name==='파티') items=s.parties.filter(p=>sub==='복원'?p.archived:sub==='복사'?true:!p.archived).map(p=>({name:p.name,value:p.id}));
    if(focused.name==='캐릭터'&&i.commandName==='파티'&&sub==='생성') {
      const typed=String(focused.value).split(/[,，]/),head=typed.slice(0,-1).map(t=>t.trim()).filter(Boolean),last=typed.at(-1)!.trim().toLocaleLowerCase();
      const taken=new Set(head.map(t=>t.toLocaleLowerCase()));
      const names=s.characters.filter(c=>c.active&&!taken.has(c.name.toLocaleLowerCase())&&c.name.toLocaleLowerCase().includes(last)).slice(0,25);
      await i.respond(names.map(c=>{const value=[...head,c.name].join(',');return {name:`${value} (${c.world??'월드 미확인'} · ${c.job??'직업 미확인'})`.slice(0,100),value:value.slice(0,100)};}).filter(o=>o.value.length<=100));
      return;
    }
    if(focused.name==='캐릭터') {
      let chars=s.characters.filter(c=>c.active);
      if(i.commandName==='캐릭터'&&sub!=='스펙') chars=chars.filter(c=>c.ownerId===ctx.userId);
      if(i.commandName==='파티'&&sub==='캐릭터제외') {
        const id=i.options.getString('파티'),p=s.parties.find(p=>p.id===id&&!p.archived);
        chars=p?chars.filter(c=>p.characterIds.includes(c.id)):[];
      }
      items=chars.map(c=>({name:`${c.name} · ${c.world??'월드 미확인'} · ${c.job??'직업 미확인'}`,value:c.id}));
    }
    await i.respond(items.filter(item=>item.name.toLocaleLowerCase().includes(query)).slice(0,25).map(item=>({...item,name:item.name.slice(0,100)})));
  } catch { if(!i.responded) await i.respond([]).catch(()=>{}); }
  finally {clearTimeout(timer);}
}
