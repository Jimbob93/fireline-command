// Optional Cloudflare Worker. Bind D1 as DB and static assets as ASSETS.
// No third-party scripts or client-side secrets. Scores are self-reported.
const enc=new TextEncoder();
const hex=b=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('');
const bytes=s=>Uint8Array.from(s.match(/../g)||[],v=>parseInt(v,16));
const random=()=>hex(crypto.getRandomValues(new Uint8Array(32)));
async function hash(s){return hex(await crypto.subtle.digest('SHA-256',enc.encode(s)));}
async function passwordHash(password,salt){const key=await crypto.subtle.importKey('raw',enc.encode(password),'PBKDF2',false,['deriveBits']);return hex(await crypto.subtle.deriveBits({name:'PBKDF2',salt:bytes(salt),iterations:600000,hash:'SHA-256'},key,256));}
function equal(a,b){let n=a.length^b.length;for(let i=0;i<Math.max(a.length,b.length);i++)n|=(a.charCodeAt(i)||0)^(b.charCodeAt(i)||0);return n===0;}
function json(data,status=200,headers={}){return new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers}});}
const fail=(message,status=400)=>json({error:message},status);
const cookie=t=>'fireline_session='+t+'; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age='+(t?2592000:0);
async function session(req,db){const t=req.headers.get('cookie')?.match(/(?:^|;\s*)fireline_session=([a-f0-9]{64})(?:;|$)/)?.[1];if(!t)return null;return db.prepare('SELECT p.*,s.token_hash FROM sessions s JOIN players p ON p.id=s.player_id WHERE s.token_hash=? AND s.expires>?').bind(await hash(t),Date.now()).first();}
function playerData(p){return {player:{id:p.id,name:p.name},career:p.career?JSON.parse(p.career):null,operation:p.operation?JSON.parse(p.operation):null,revision:p.revision||0};}
async function body(req,max){const length=Number(req.headers.get('content-length')||0);if(length>max)throw Error('Request too large');const reader=req.body?.getReader();if(!reader)throw Error('Missing body');const chunks=[];let size=0;while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>max){await reader.cancel();throw Error('Request too large');}chunks.push(value);}const result=new Uint8Array(size);let offset=0;for(const chunk of chunks){result.set(chunk,offset);offset+=chunk.length;}return JSON.parse(new TextDecoder().decode(result));}
function validateCareer(c){if(!c||typeof c!=='object'||!Number.isInteger(c.unlocked)||c.unlocked<1||c.unlocked>50||!c.best||typeof c.best!=='object'||Array.isArray(c.best))throw Error('Invalid career data');let stars=0,score=0;for(const [level,b] of Object.entries(c.best)){if(!/^(?:[1-9]|[1-4][0-9]|50)$/.test(level)||!Number.isInteger(b?.stars)||b.stars<1||b.stars>3||!Number.isInteger(b.score)||b.score<0||b.score>100||Number(level)>c.unlocked)throw Error('Invalid campaign score');stars+=b.stars;score+=b.score;}if(JSON.stringify(c).length>40000)throw Error('Career data too large');return {stars,score};}
export default {async fetch(req,env){const u=new URL(req.url),path=u.pathname;if(!path.startsWith('/api/'))return env.ASSETS.fetch(req);if(!env.DB)return fail('Cloud database has not been configured',503);const db=env.DB;try{
if(req.method!=='GET'&&req.headers.get('origin')!==u.origin)return fail('Invalid request origin',403);
if(path==='/api/leaderboard'&&req.method==='GET'){const r=await db.prepare('SELECT name,stars,score FROM players WHERE stars>0 ORDER BY stars DESC,score DESC,name ASC LIMIT 100').all();return json({players:r.results});}
if((path==='/api/register'||path==='/api/login')&&req.method==='POST'){
 const {name,password}=await body(req,4096);if(typeof name!=='string'||!/^[A-Za-z0-9_-]{3,24}$/.test(name)||typeof password!=='string'||password.length<12||password.length>128)return fail('Invalid account name or password');
 // Limit password attempts by hashed IP, including registration. Configure edge rate limiting too.
 const bucket=await hash(req.headers.get('CF-Connecting-IP')||'unknown'),now=Date.now(),windowStart=Math.floor(now/600000)*600000;
 const attempts=await db.prepare('INSERT INTO auth_attempts(bucket,window_start,count) VALUES(?,?,1) ON CONFLICT(bucket,window_start) DO UPDATE SET count=count+1 RETURNING count').bind(bucket,windowStart).first();if(attempts.count>10)return fail('Too many attempts. Try again in ten minutes.',429);
 let p=await db.prepare('SELECT * FROM players WHERE name_key=?').bind(name.toLowerCase()).first();
 if(path.endsWith('/register')){if(p)return fail('Account name unavailable',409);const salt=random(),id=crypto.randomUUID(),digest=await passwordHash(password,salt);try{await db.prepare('INSERT INTO players(id,name,name_key,salt,password_hash) VALUES(?,?,?,?,?)').bind(id,name,name.toLowerCase(),salt,digest).run();}catch{return fail('Account name unavailable',409);}p=await db.prepare('SELECT * FROM players WHERE id=?').bind(id).first();}
 else{const digest=await passwordHash(password,p?.salt||'00'.repeat(32));if(!p||!equal(digest,p.password_hash))return fail('Invalid account name or password',401);}
 const token=random();await db.prepare('INSERT INTO sessions(token_hash,player_id,expires) VALUES(?,?,?)').bind(await hash(token),p.id,now+2592000000).run();return json(playerData(p),200,{'Set-Cookie':cookie(token)});
}
const p=await session(req,db);if(!p)return fail('Sign in first',401);
if(path==='/api/me'&&req.method==='GET')return json(playerData(p));
if(path==='/api/logout'&&req.method==='POST'){await db.prepare('DELETE FROM sessions WHERE token_hash=?').bind(p.token_hash).run();return json({ok:true},200,{'Set-Cookie':cookie('')});}
if(path==='/api/save'&&req.method==='PUT'){const d=await body(req,1800000),rating=validateCareer(d.career);if(!Number.isInteger(d.revision)||d.revision!==p.revision)return fail('Cloud save changed on another device. Sign in again before saving.',409);let operation=p.operation;if(Object.hasOwn(d,'operation')){if(!d.operation||d.operation.version!==1||!Array.isArray(d.operation.tiles)||d.operation.tiles.length!==4160||!Array.isArray(d.operation.units))return fail('Invalid operation save');operation=JSON.stringify(d.operation);if(enc.encode(operation).length>1650000)return fail('Operation save too large',413);}
const result=await db.prepare('UPDATE players SET career=?,operation=?,stars=?,score=?,revision=revision+1 WHERE id=? AND revision=?').bind(JSON.stringify(d.career),operation,rating.stars,rating.score,p.id,d.revision).run();if(!result.meta.changes)return fail('Cloud save conflict. Sign in again.',409);return json({revision:d.revision+1});}
return fail('Not found',404);
}catch(e){if(e instanceof SyntaxError||['Request too large','Missing body','Invalid career data','Invalid campaign score','Career data too large'].includes(e.message))return fail(e.message);return fail('Cloud service error. Please try again.',500);}}};