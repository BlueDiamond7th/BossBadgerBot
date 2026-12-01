import { ActionRowBuilder, StringSelectMenuBuilder } from 'discord.js';
import { ERROR_KINDS } from '../../ops/error-log.ts';
import type { ErrorEntry, ErrorKind } from '../../ops/error-log.ts';
import { base, button, pager, row, safe, truncate } from './common.ts';
import type { View } from './common.ts';

// ---- /오류로그 (server managers only, always private) ----
const kst=(at: number)=>new Date(at+9*3600_000).toISOString().slice(5,16).replace('T',' ');
const errorLine=(e: ErrorEntry)=>`\`#${e.id}\` ${kst(e.lastAt)} · **${ERROR_KINDS[e.kind]}** · ${safe(e.source)}${e.action?` · ${safe(e.action)}`:''}${e.count>1?` · ×${e.count}`:''}\n${safe(truncate(`${e.code?`${e.code} `:''}${e.message}`,140))}`;
export function errorLogList({entries,page,pages,total}: {entries: ErrorEntry[]; page: number; pages: number; total: number},kind: ErrorKind|null,counts: Record<ErrorKind,number>): View {
  const kinds=Object.keys(ERROR_KINDS) as ErrorKind[],k=kind??'all';
  const summary=kinds.map(x=>`${ERROR_KINDS[x]} ${counts[x]}`).join(' · ');
  const emb=base().setTitle(`오류 로그${kind?` · ${ERROR_KINDS[kind]}`:''}`)
    .setDescription(`최근 24시간: ${summary}\n\n${entries.map(errorLine).join('\n\n')||'기록된 오류가 없어요.'}`.slice(0,4000))
    .setFooter({text:`${total}건 · ${page+1}/${pages}쪽 · 같은 오류는 10분 안에 반복되면 한 줄로 묶어요 · 30일 보관`});
  const components: ActionRowBuilder<any>[]=[
    row(new StringSelectMenuBuilder().setCustomId('mp:errlogkind').setPlaceholder('종류 선택').addOptions([{label:'전체',value:'all',default:!kind},...kinds.map(x=>({label:ERROR_KINDS[x],value:x,default:x===kind}))])),
  ];
  if(entries.length) components.push(row(new StringSelectMenuBuilder().setCustomId(`mp:errlogshow:${k}:${page}`).setPlaceholder('자세히 볼 오류').addOptions(entries.map(e=>({label:truncate(`#${e.id} ${ERROR_KINDS[e.kind]} · ${e.source}`),value:String(e.id),description:truncate(`${e.code?`${e.code} `:''}${e.message}`)})))));
  components.push(pager(`mp:errlog:${k}`,page,pages));
  return {content:null,embeds:[emb],components};
}
export function errorDetail(e: ErrorEntry,kind: string,page: number): View {
  const emb=base().setTitle(`오류 #${e.id} · ${ERROR_KINDS[e.kind]}`).addFields(
    {name:'발생',value:`처음 ${kst(e.at)} · 마지막 ${kst(e.lastAt)} · ${e.count}회`},
    {name:'위치',value:truncate(`${e.source}${e.action?` · ${e.action}`:''}${e.threadId?` · <#${e.threadId}>`:''}${e.durationMs!=null?` · ${e.durationMs}ms`:''}`,1024)},
    {name:'내용',value:truncate(`${e.code?`[${e.code}] `:''}${e.message}`,1024)},
  );
  if(e.stack) emb.addFields({name:'스택',value:`\`\`\`\n${truncate(e.stack.replace(/`/g,'ˋ'),1000)}\n\`\`\``});
  return {content:null,embeds:[emb],components:[row(button(`mp:errlog:${kind}:${page}:back`,'목록으로'))]};
}
