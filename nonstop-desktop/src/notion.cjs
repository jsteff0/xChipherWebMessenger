const {NOTION,digest}=require('./domain.cjs');
function text(content){return {type:'text',text:{content:String(content).slice(0,2000)}};}
function paragraph(content){const value=String(content),parts=[];for(let i=0;i<value.length;i+=1800)parts.push(text(value.slice(i,i+1800)));return {object:'block',type:'paragraph',paragraph:{rich_text:parts.length?parts:[text(' ')]}};}
function paymentSummary(payments){const totals={};for(const p of payments){const a=totals[p.currency]??={earned:0,paid:0,adjustment:0};a[p.kind]+=p.minor;}return Object.entries(totals).map(([currency,x])=>({currency,...x,balance:x.earned+x.adjustment-x.paid}));}
function document(plan,snapshot){return ['Nonstop2k — песни, ревизии и оплаты','Автоматически составленный рабочий план. Самостоятельные заметки храни на других страницах.','Ревизии в приоритете. Музыкальные правки выполняет пользователь.','',...plan.days.filter(d=>d.tracks.length||d.revisions?.length||d.study==='Тест по физике').flatMap(d=>[`${d.date} · ${d.study} · ${d.gym?'зал 15:00–16:30 · ':''}работа ${d.work} · дедлайн 20:00 Asia/Nicosia`,...(d.revisions||[]).map(r=>`РЕВИЗИЯ: ${r.title} — ${r.url}\nЗамечание заказчика: ${r.note}\nИсточник: ${r.source||'запись вручную'}`),...d.tracks.map(t=>`  ${t.title} — ${t.url}`),'']), 'Оплаты (введены вручную)',...paymentSummary(snapshot.payments).map(x=>`${x.currency}: начислено ${(x.earned/100).toFixed(2)}, получено ${(x.paid/100).toFixed(2)}, корректировки ${(x.adjustment/100).toFixed(2)}, остаток ${(x.balance/100).toFixed(2)}`)].join('\n');}
class Notion {
  constructor(token,client){this.token=token;this.client=client;}
  async api(method,route,body){if(!this.token)throw new Error('Сохрани токен интеграции Notion в настройках приложения');const r=await fetch('https://api.notion.com/v1'+route,{method,headers:{Authorization:'Bearer '+this.token,'Notion-Version':'2022-06-28','Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(20000)});if(!r.ok)throw new Error(`Notion HTTP ${r.status}. Проверь доступ интеграции к странице.`);return r.json();}
  async appendPlan(plan,snapshot){
    const body=document(plan,snapshot),title='Nonstop2k · рабочий план (автоматизация)';
    const children=body.split('\n').filter(Boolean).map(paragraph);if(children.length>100)throw new Error('План слишком большой для одной страницы');
    const parentBlocks=[];let cursor;do{const result=await this.api('GET',`/blocks/${NOTION}/children?page_size=100${cursor?'&start_cursor='+encodeURIComponent(cursor):''}`);parentBlocks.push(...result.results);cursor=result.has_more?result.next_cursor:null;}while(cursor);
    const existing=parentBlocks.find(b=>b.type==='child_page'&&b.child_page.title===title);
    const key='notion:'+digest((existing?.id||'new')+body);const reserved=await this.client.call('/effect/begin',{key});if(!reserved.reserved)throw new Error('Этот план уже отправлялся или ожидает проверки. Проверь Notion.');
    let result;
    if(!existing)result=await this.api('POST','/pages',{parent:{page_id:NOTION},properties:{title:{type:'title',title:[text(title)]}},children});
    else {
      const old=[];let next;do{const page=await this.api('GET',`/blocks/${existing.id}/children?page_size=100${next?'&start_cursor='+encodeURIComponent(next):''}`);old.push(...page.results);next=page.has_more?page.next_cursor:null;}while(next);
      // Only our dedicated generated child page is maintained. Preserve the previous plan until new blocks are accepted.
      await this.api('PATCH',`/blocks/${existing.id}/children`,{children});
      for(const block of old)await this.api('PATCH',`/blocks/${block.id}`,{archived:true});
      result={id:existing.id,url:'https://www.notion.so/'+existing.id.replaceAll('-','')};
    }
    await this.client.call('/effect/done',{key,result:{id:result.id,url:result.url}});return {url:result.url};}
}
module.exports={Notion,document,paymentSummary};
