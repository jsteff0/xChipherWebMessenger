const {BOARD,plan,digest}=require('./domain.cjs');
const {verifyManifest}=require('./files.cjs');
class Trello {
  constructor({key,token,client,root,fetchImpl=fetch}){Object.assign(this,{key,token,client,root,fetch:fetchImpl});}
  async api(method,route,body){if(!this.key||!this.token)throw new Error('Введи ключ и токен Trello в настройках приложения');
    const r=await this.fetch('https://api.trello.com/1'+route,{method,headers:{Authorization:`OAuth oauth_consumer_key="${encodeURIComponent(this.key)}", oauth_token="${encodeURIComponent(this.token)}"`,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(20000)});
    if(!r.ok)throw new Error(`Trello HTTP ${r.status}. При изменении проверь карточку перед повтором.`);return r.json();}
  async personalCard(cardId){if(!/^[a-f0-9]{24}$/.test(cardId))throw new Error('Некорректная карточка');const c=await this.api('GET',`/cards/${cardId}?fields=idBoard,name,idList,desc,labels,shortUrl,due`);
    if(c.idBoard!==BOARD)throw new Error('Запись разрешена только в личную доску Nonstop2k');return c;}
  async readBoard(){const lists=await this.api('GET',`/boards/${BOARD}/lists?fields=name`);const cards=await this.api('GET',`/boards/${BOARD}/cards?fields=name,desc,labels,idList,shortUrl,due,closed`);
    return Promise.all(cards.filter(c=>!c.closed).map(async c=>{
      let candidates=[...(c.desc||'').matchAll(/https:\/\/[^\s<>\])]+/g)].map(m=>m[0]);
      const attachments=await this.api('GET',`/cards/${c.id}/attachments?fields=url`);candidates.push(...attachments.map(a=>a.url));
      candidates=[...new Set(candidates.filter(u=>{try{const x=new URL(u);return /(^|\.)(youtube\.com|youtu\.be|soundcloud\.com)$/.test(x.hostname)||/\.(wav|mp3|flac|m4a|ogg|opus)(\?|$)/i.test(x.pathname);}catch{return false;}}))];
      return {id:c.id,title:c.name,url:c.shortUrl,status:lists.find(l=>l.id===c.idList)?.name||'В очереди',labels:c.labels.map(l=>l.name),due:c.due,source:candidates.length===1?candidates[0]:''};}));}
  async preview(trackId,job){const card=await this.personalCard(trackId);const checklists=await this.api('GET',`/cards/${trackId}/checklists`);
    if(!job||job.state!=='done'||job.track_id!==trackId)throw new Error('Сначала заверши разделение этой песни');
    await verifyManifest(this.root,job.checkpoints.manifest);
    const downloading=job.plan.stage==='download';
    const desired=downloading?[{name:'Подготовка',items:[{name:'Исходник скачан',checked:true}]}]:[{name:'Подготовка',items:[{name:'Исходник скачан',checked:true},{name:'Stems разделены и проверены',checked:true}]},{name:'MIDI Production',items:job.plan.instruments.map(name=>({name,checked:false}))}];
    const ops=[];for(const list of desired){const existing=checklists.find(l=>l.name===list.name);
      if(!existing)ops.push({type:'checklist',name:list.name});
      for(const item of list.items){const found=existing?.checkItems?.find(i=>i.name.trim().toLowerCase()===item.name.toLowerCase());
        if(!found)ops.push({type:'item',checklist:list.name,...item});else if(item.checked&&found.state!=='complete')ops.push({type:'complete',checklist:list.name,itemId:found.id,name:item.name});}}
    const lists=await this.api('GET',`/boards/${BOARD}/lists?fields=name`);const destination=lists.find(l=>l.name===(downloading?'Скачены':'Разделенны'));
    // Never move a song backwards from MIDI/review/revision.
    if(destination&&lists.some(l=>l.id===card.idList&&(downloading?['В очереди']:['Скачены','В очереди']).includes(l.name)))ops.push({type:'move',listId:destination.id,name:destination.name});
    return {trackId,jobId:job.id,cardName:card.name,ops,revision:digest(JSON.stringify([card.idList,checklists]))};}
  async apply(preview,job){const fresh=await this.preview(preview.trackId,job);if(fresh.revision!==preview.revision||JSON.stringify(fresh.ops)!==JSON.stringify(preview.ops))throw new Error('Карточка изменилась. Открой предварительный просмотр снова.');
    let lists=await this.api('GET',`/cards/${preview.trackId}/checklists`);
    for(const op of fresh.ops){await this.personalCard(preview.trackId);const key='trello:'+digest(JSON.stringify([preview.trackId,op]));
      const reservation=await this.client.call('/effect/begin',{key});if(!reservation.reserved)throw new Error('Это действие уже выполнялось или ожидает проверки. Проверь Trello и журнал.');
      let result;
      if(op.type==='checklist'){result=await this.api('POST',`/cards/${preview.trackId}/checklists`,{name:op.name});lists.push(result);}
      if(op.type==='item'){const list=lists.find(l=>l.name===op.checklist);if(!list)throw new Error('Чек-лист не найден');result=await this.api('POST',`/checklists/${list.id}/checkItems`,{name:op.name,checked:op.checked});}
      if(op.type==='complete')result=await this.api('PUT',`/cards/${preview.trackId}/checkItem/${op.itemId}`,{state:'complete'});
      if(op.type==='move')result=await this.api('PUT',`/cards/${preview.trackId}`,{idList:op.listId});
      await this.client.call('/effect/done',{key,result:{id:result?.id||null}});
    }
    return {applied:fresh.ops.length};}
}
module.exports={Trello};
