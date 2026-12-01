const http=require('node:http');const crypto=require('node:crypto');
const {publicUrl}=require('./files.cjs');
async function connectGoogle({clientId,clientSecret,open,save}){
  if(!clientId||!clientSecret)throw new Error('Укажи параметры Google OAuth Desktop в настройках приложения.');
  const state=crypto.randomBytes(24).toString('hex'),verifier=crypto.randomBytes(48).toString('base64url'),challenge=crypto.createHash('sha256').update(verifier).digest('base64url');
  const server=http.createServer();await new Promise(r=>server.listen(0,'127.0.0.1',r));const redirect=`http://127.0.0.1:${server.address().port}/callback`;
  const pending=new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>{server.close();reject(new Error('Время входа в Google истекло'));},180000);
    server.on('request',async(req,res)=>{const u=new URL(req.url,redirect);
      if(u.pathname!=='/callback'||u.searchParams.get('state')!==state){res.writeHead(400);return res.end('Invalid state');}
      clearTimeout(timeout);res.setHeader('Content-Type','text/plain; charset=utf-8');res.end('Вход завершён. Вернись в Nonstop2k Manager.');server.close();
      try{if(!u.searchParams.get('code'))throw new Error('Google не подтвердил доступ');const r=await fetch('https://oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({client_id:clientId,client_secret:clientSecret,code:u.searchParams.get('code'),code_verifier:verifier,redirect_uri:redirect,grant_type:'authorization_code'}),signal:AbortSignal.timeout(20000)});if(!r.ok)throw new Error('Не удалось получить доступ Google');const d=await r.json();await save({googleRefreshToken:d.refresh_token,googleAccessToken:d.access_token,googleExpires:Date.now()+d.expires_in*1000});resolve({connected:true});}catch(e){reject(e);}});
  });
  const u=new URL('https://accounts.google.com/o/oauth2/v2/auth');u.search=new URLSearchParams({client_id:clientId,redirect_uri:redirect,response_type:'code',scope:'https://www.googleapis.com/auth/gmail.readonly',access_type:'offline',prompt:'consent',state,code_challenge:challenge,code_challenge_method:'S256'}).toString();
  await open(u.href);return pending;
}
async function accessToken(secrets,save){if(secrets.googleAccessToken&&secrets.googleExpires>Date.now()+60000)return secrets.googleAccessToken;
  if(!secrets.googleRefreshToken)throw new Error('Подключи Gmail через Google OAuth');
  const r=await fetch('https://oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({client_id:secrets.googleClientId,client_secret:secrets.googleClientSecret,refresh_token:secrets.googleRefreshToken,grant_type:'refresh_token'}),signal:AbortSignal.timeout(20000)});
  if(!r.ok)throw new Error('Google просит войти заново');const d=await r.json();await save({googleAccessToken:d.access_token,googleExpires:Date.now()+d.expires_in*1000});return d.access_token;}
function parseNotice(message){const headers=Object.fromEntries((message.payload?.headers||[]).map(h=>[h.name.toLowerCase(),h.value]));
  return {messageId:message.id,threadId:message.threadId,date:Number(message.internalDate),subject:headers.subject||'Trello',from:headers.from||'',snippet:message.snippet||'',webUrl:'https://mail.google.com/mail/u/0/#search/'+encodeURIComponent(headers['message-id']?'rfc822msgid:'+headers['message-id']:headers.subject||'Trello'),reviewRequired:true};}
async function readNotices(secrets,save,client){const token=await accessToken(secrets,save);
  const api=async route=>{const r=await fetch('https://gmail.googleapis.com/gmail/v1/users/me/'+route,{headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(20000)});if(!r.ok)throw new Error(`Gmail HTTP ${r.status}`);return r.json();};
  const known=new Set((await client.call('/snapshot')).events.filter(e=>e.kind==='gmail_notice').map(e=>e.body.messageId));
  const cutoff=Math.floor(Date.parse('2026-12-01T00:00:00+02:00')/1000);
  let pageToken,count=0,pages=0;do{
    const params=new URLSearchParams({q:'from:(trello.com) after:'+cutoff,maxResults:'100'});if(pageToken)params.set('pageToken',pageToken);
    const result=await api('messages?'+params);for(const m of result.messages||[]){if(known.has(m.id))continue;const d=await api('messages/'+m.id+'?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date&metadataHeaders=Message-ID');
      await client.call('/event',{id:'gmail:'+m.id,kind:'gmail_notice',body:parseNotice(d)});count++;}pageToken=result.nextPageToken;pages++;
  }while(pageToken&&pages<10);
  return {count,more:!!pageToken};
}
module.exports={connectGoogle,readNotices,parseNotice};
