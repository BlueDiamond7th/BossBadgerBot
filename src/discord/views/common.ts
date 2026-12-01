import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, escapeMarkdown } from 'discord.js';
import type { CharacterStats } from '../../core/types.ts';

export const present=<T,>(v: T|null|undefined): v is T=>v!=null;

/** A message body: what interaction.reply/update/editReply take. */
export interface View { content?: string|null; embeds?: EmbedBuilder[]; components?: ActionRowBuilder<any>[]; [key: string]: unknown }
/** Stats may be a full {power,level} or, from older callers, just a power string. */
export type Stats=Map<string,CharacterStats|string|null>|null;

export const safe=(value: unknown): string=>escapeMarkdown(String(value)).replace(/@/g,'＠');
export const button=(id: string,label: string,style: ButtonStyle=ButtonStyle.Secondary,disabled=false): ButtonBuilder=>new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style).setDisabled(disabled);
// discord.js row generics do not narrow well across button/select mixes, so rows are built untyped.
export const row=(...items: any[]): ActionRowBuilder<any>=>new ActionRowBuilder<any>().addComponents(...items);
export const navButtons=()=>[button('mp:board','보스방'),button('mp:roster:all:0','캐릭터'),button('mp:parties:active:0','파티')];
// Bottom navigation row; the party-free distribution calculator sits next to 보스방·캐릭터·파티.
export const home=()=>row(...navButtons(),button('mp:calc','분배금 계산'));
export const base=()=>new EmbedBuilder().setColor(0x46745b);
// ---- Difficulty badges (Discord ANSI code block; colours show on desktop/web) ----
const ESC='\u001b[';
const color=(code: string,text: string)=>`${ESC}${code}m${text}${ESC}0m`;
const BADGES: Record<string,[string,string]>={'이지':['1;37','  EASY  '],'노말':['1;44',' NORMAL '],'하드':['1;45','  HARD  '],'카오스':['1;33;40','  CHAOS  '],'익스트림':['1;31;40',' EXTREME ']};
const BADGE_WIDTH=9;
// Plain text only inside the block: Markdown, links and mentions do not render there, and a backtick would close it.
export const plain=(value: unknown): string=>String(value).replace(/`/g,'ˋ').replace(/[\x00-\x1f]/g,'');
// The coloured badge keeps its own padding; extra spaces outside it line up the boss names.
export function bossBadge(difficulty: string,name: string): string {
  const [code,label]=BADGES[difficulty]??['1;37',` ${plain(difficulty)} `];
  return `${color(code,label)}${' '.repeat(Math.max(0,BADGE_WIDTH-label.length))} ${color('1;37',plain(name))}`;
}
export const strong=(text: unknown): string=>color('1;37',plain(text));
// Wraps lines in one ansi block that fits `max` characters, cutting at a line boundary.
export function ansiBlock(lines: string[],max=1024): string {
  const open='```ansi\n',close='\n```',kept: string[]=[];let size=open.length+close.length;
  for(const [i,line] of lines.entries()) {
    const more=lines.length-i-1,cost=line.length+(kept.length?1:0);
    if(size+cost+(more?12:0)>max) {kept.push(`… 외 ${lines.length-i}개`);break;}
    kept.push(line);size+=cost;
  }
  return `${open}${kept.join('\n')}${close}`;
}
// Splits lines into several complete ansi blocks of at most `max` characters each (for multiple fields).
export function ansiChunks(lines: string[],max=1024): string[] {
  const chunks: string[][]=[];let current: string[]=[];
  for(const line of lines) {
    if(current.length&&ansiBlock([...current,line],Infinity).length>max) {chunks.push(current);current=[];}
    current.push(line);
  }
  if(current.length) chunks.push(current);
  return chunks.map(c=>ansiBlock(c,max));
}
export const truncate=(s: unknown,max=100)=>String(s).slice(0,max);
export function paginate<T>(items: T[],page=0,size=15): {items: T[]; page: number; pages: number; total: number} {
  const pages=Math.max(1,Math.ceil(items.length/size));
  const current=Math.max(0,Math.min(Number.isSafeInteger(page)?page:0,pages-1));
  return {items:items.slice(current*size,(current+1)*size),page:current,pages,total:items.length};
}
// Direction suffixes keep page controls distinct from home links to the same page.
export const pager=(prefix: string,page: number,pages: number)=>row(button(`${prefix}:${page-1}:prev`,'이전',ButtonStyle.Secondary,page===0),button(`${prefix}:${page+1}:next`,'다음',ButtonStyle.Secondary,page>=pages-1));
