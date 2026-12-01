import type { SpecData } from './types.ts';

// Readable change lines between two stored spec snapshots (level, power, equipment, skills).
const stable=(value: any): string=>JSON.stringify(value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(k=>[k,JSON.parse(stable(value[k]))])):value??null);
export function specChanges(previous: SpecData|null|undefined,current: SpecData): string[] {
  if(!previous) return ['첫 기록이에요. 다음 수집부터 변화를 비교해요.'];
  const lines: string[]=[];
  for(const [key,label] of [['level','레벨'],['combatPower','전투력']] as const) if(previous[key]!==current[key]) {
    const diff=BigInt(current[key])-BigInt(previous[key]);
    lines.push(`${label}: ${previous[key]} → ${current[key]} (${diff>=0n?'+':''}${diff})`);
  }
  for(const slot of new Set([...Object.keys(previous.equipment),...Object.keys(current.equipment)])) {
    const before=previous.equipment[slot],after=current.equipment[slot];
    if(stable(before)===stable(after)) continue;
    if(!before||!after||before.item_name!==after.item_name) lines.push(`${slot}: ${before?.item_name??'미착용'} → ${after?.item_name??'미착용'}`);
    if(before&&after) for(const key of new Set([...Object.keys(before),...Object.keys(after)])) {
      if(key==='item_name'||stable(before[key])===stable(after[key])) continue;
      const labels: Record<string,string>={starforce:'스타포스',potential_option_grade:'잠재 등급',additional_potential_option_grade:'에디셔널 등급',potential_option_1:'잠재 1',potential_option_2:'잠재 2',potential_option_3:'잠재 3',additional_potential_option_1:'에디 1',additional_potential_option_2:'에디 2',additional_potential_option_3:'에디 3',item_total_option:'최종 옵션',item_add_option:'추가 옵션'};
      const label=labels[key]??key;
      if(typeof before[key]==='object'||typeof after[key]==='object') {
        for(const field of new Set([...Object.keys(before[key]??{}),...Object.keys(after[key]??{})])) if(stable(before[key]?.[field])!==stable(after[key]?.[field])) lines.push(`${slot} ${label} ${field}: ${before[key]?.[field]??'-'} → ${after[key]?.[field]??'-'}`);
      } else lines.push(`${slot} ${label}: ${before[key]??'-'} → ${after[key]??'-'}`);
    }
  }
  for(const grade of new Set([...Object.keys(previous.skills),...Object.keys(current.skills)])) {
    // Missing sections mean unavailable data, never zero levels or removed skills.
    if(previous.unavailable?.includes(grade)||current.unavailable?.includes(grade)||!current.skills[grade]) continue;
    for(const name of new Set([...Object.keys(previous.skills[grade]??{}),...Object.keys(current.skills[grade])])) {
      const before=previous.skills[grade]?.[name],after=current.skills[grade][name];
      if(before!==after) lines.push(`${grade}차 ${name}: ${before??'미등록'} → ${after??'미등록'}`);
    }
  }
  return lines.length?lines:['비교 가능한 항목의 변화가 없어요.'];
}
