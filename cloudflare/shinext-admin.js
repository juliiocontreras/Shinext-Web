const ALLOWED_ORIGINS=new Set([
  "https://shinext.site","https://www.shinext.site","https://shinext.pages.dev",
  "http://localhost:5000","http://127.0.0.1:5000"
]);

function cors(request){
  const origin=request.headers.get("Origin")||"";
  return {
    "Content-Type":"application/json; charset=utf-8",
    "Access-Control-Allow-Origin":ALLOWED_ORIGINS.has(origin)?origin:"https://shinext.site",
    "Access-Control-Allow-Headers":"Authorization, Content-Type",
    "Access-Control-Allow-Methods":"GET,POST,PATCH,DELETE,OPTIONS",
    "Vary":"Origin",
  };
}
function json(request,body,status=200){return new Response(JSON.stringify(body),{status,headers:cors(request)});}

// Verificación de sesión propia (migración fuera de Firebase, fase 1):
// JWT HS256 firmado por shinext-auth con AUTH_JWT_SECRET (mismo secreto en
// auth/admin/provider) + cuenta existente y activa en D1. El rol
// autoritativo es el de la base. Esta función se duplica en
// shinext-admin.js y shinext-provider.js: si cambia aquí, cambia en ambos.
function b64urlDecode(input){const b=input.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-input.length%4)%4);return Uint8Array.from(atob(b),c=>c.charCodeAt(0));}
async function verifySession(request,env){
  const auth=request.headers.get("Authorization")||"";
  if(!auth.startsWith("Bearer "))throw new Error("unauthenticated");
  const parts=auth.slice(7).split(".");
  if(parts.length!==3)throw new Error("unauthenticated");
  let header,payload;
  try{
    header=JSON.parse(new TextDecoder().decode(b64urlDecode(parts[0])));
    payload=JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1])));
  }catch{throw new Error("unauthenticated");}
  if(header.alg==="RS256")throw new Error("legacy_session");
  if(header.alg!=="HS256")throw new Error("unauthenticated");
  const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(env.AUTH_JWT_SECRET),{name:"HMAC",hash:"SHA-256"},false,["verify"]);
  const valid=await crypto.subtle.verify("HMAC",key,b64urlDecode(parts[2]),new TextEncoder().encode(parts[0]+"."+parts[1]));
  const now=Math.floor(Date.now()/1000);
  if(!valid||payload.iss!=="shinext-auth"||!payload.sub||payload.exp<=now)throw new Error("unauthenticated");
  const account=await env.DB.prepare("SELECT id,email,role,display_name,active FROM accounts WHERE id=?").bind(payload.sub).first();
  if(!account||account.active!==1)throw new Error("unauthenticated");
  return account;
}


// Permisos efectivos: mismo modelo que shinext-auth (rol + overrides
// grant/revoke; director siempre puede todo). Si cambia el modelo allí,
// cambia aquí. Se usa para rutas por permiso (contenido: manage_content),
// porque quien administra contenido no necesariamente es operations.
const ROLE_PERMISSIONS={
  director:null, // todos
  recruitment:new Set(["review_applications","approve_applications","view_workers"]),
  operations:new Set(["view_workers","manage_services"]),
  accounting:new Set(["view_financial_summary","manage_payments"]),
  purchasing:new Set(["manage_supplies","manage_inventory"]),
  sales:new Set(["manage_sales"]),
  worker:new Set(),
};
async function hasPermission(env,account,permission){
  if(account.role==="director")return true;
  const granted=new Set(ROLE_PERMISSIONS[account.role]||[]);
  const rows=await env.DB.prepare("SELECT permission,kind FROM permission_overrides WHERE account_id=?")
    .bind(account.id).all();
  for(const row of rows.results||[]){
    if(row.kind==="grant")granted.add(row.permission);
    else granted.delete(row.permission);
  }
  return granted.has(permission);
}
async function verifyPermission(request,env,permission,errorCode="forbidden_content"){
  const account=await verifySession(request,env);
  if(!(await hasPermission(env,account,permission)))throw new Error(errorCode);
  return account;
}

function fail(status,message){throw Object.assign(new Error(message),{status});}
async function writeAudit(env,account,action,targetType,targetId,metadata){
  await env.DB.prepare(`INSERT INTO audit_log(id,action,actor_id,actor_role,target_type,target_id,metadata,created_at)
    VALUES(?,?,?,?,?,?,?,?)`)
    .bind(crypto.randomUUID(),action,account.id,account.role,targetType,targetId,
      JSON.stringify(metadata||{}),new Date().toISOString()).run();
}

async function listLeads(request,env){
  const rows=await env.DB.prepare(`SELECT l.id,l.service_type,l.cleaning_level,l.zone,l.requested_date,l.time_window,
    l.space_size,l.frequency,l.supplies_source,l.client_name,l.client_phone,l.client_email,l.status,
    l.assigned_worker_uid,l.client_price,l.commission_rate,l.worker_earning,l.payment_status,l.payment_amount,
    l.frequency,l.recurrence_status,l.repeat_of_lead_id,l.preferred_provider_uid,l.next_suggested_date,l.recurrence_confirmation_status,
    l.client_confirmation_status,l.client_confirmed_at,l.service_stage,l.completed_at,l.closed_at,
    (SELECT payment_status FROM worker_earnings we WHERE we.lead_id=l.id) AS earning_payment_status,
    (SELECT COUNT(*) FROM service_reminders sr WHERE sr.lead_id=l.id AND sr.status='queued') AS queued_reminders,
    l.created_at,l.updated_at,p.rating AS provider_rating,p.completed_services
    FROM leads l
    LEFT JOIN providers p ON p.uid=l.assigned_worker_uid
    ORDER BY l.created_at DESC LIMIT 100`).all();
  return json(request,{leads:rows.results||[]});
}

async function updateStatus(request,env,leadId){
  const body=await request.json();
  const next=String(body.status||"");
  const allowed=new Set(["pending","assigned","confirmed","in_progress","completed","cancelled"]);
  if(!allowed.has(next))return json(request,{error:"Estado inválido."},400);
  const current=await env.DB.prepare("SELECT status,assigned_worker_uid FROM leads WHERE id=?").bind(leadId).first();
  if(!current)return json(request,{error:"Solicitud no encontrada."},404);

  const transitions={
    pending:new Set(["cancelled"]),
    assigned:new Set(["confirmed","cancelled"]),
    confirmed:new Set(["in_progress","cancelled"]),
    in_progress:new Set(["completed"]),
    completed:new Set(),
    cancelled:new Set(),
  };
  if(current.status!==next&&!transitions[current.status]?.has(next)){
    return json(request,{error:"La transición de estado no es válida."},409);
  }
  const now=new Date().toISOString();
  const stage=next==="completed"?"completed":next==="in_progress"?"started":next==="cancelled"?"cancelled":null;
  await env.DB.prepare(`UPDATE leads SET status=?,updated_at=?,
    service_stage=COALESCE(?,service_stage),
    completed_at=CASE WHEN ?='completed' THEN COALESCE(completed_at,?) ELSE completed_at END
    WHERE id=?`)
    .bind(next,now,stage,next,now,leadId).run();
  return json(request,{ok:true,status:next});
}

// --- Contenido gestionado (migración fuera de Firebase, fase 2) ---
// Reemplaza las Cloud Functions saveBannerCampaign/saveMediaEmbed y las
// lecturas Firestore del CRM. Misma validación que las Functions; la
// lectura pública vive en shinext-dispatch (GET /banners, GET /media).
const PLACEMENTS=["hero","services","cta","blog","distributor"];
const DEVICES=["all","mobile","desktop"];
const AUDIENCES=["client","worker","both"];

function requiredText(value,max,label){
  const s=String(value??"").trim();
  if(!s||s.length>max)fail(400,`${label} no válido.`);
  return s;
}
function optionalText(value,max){
  const s=String(value??"").trim().slice(0,max);
  return s||null;
}
function safeHref(value){
  const href=requiredText(value,500,"Enlace");
  if(href.startsWith("/")||href.startsWith("#"))return href;
  try{const u=new URL(href);if(u.protocol==="https:")return u.toString();}catch{}
  fail(400,"El enlace del banner no es seguro.");
}
function safeImageUrl(value){
  const raw=optionalText(value,500);
  if(!raw)return null;
  if(raw.startsWith("/"))return raw;
  try{const u=new URL(raw);if(u.protocol==="https:")return u.toString();}catch{}
  fail(400,"La URL de imagen no es válida.");
}
function priorityValue(value){
  return Math.max(0,Math.min(999,Number(value||0)||0));
}
function dateValue(value,label){
  if(value===null||value===undefined||value==="")return null;
  const d=new Date(String(value));
  if(Number.isNaN(d.getTime()))fail(400,`${label} no válida.`);
  return d.toISOString();
}

// Puerto de functions/src/content/media.ts (normalizeMediaUrl).
function normalizeMediaUrl(value){
  const raw=String(value||"").trim();
  if(!raw||raw.length>500)fail(400,"El enlace de video no es válido.");
  let url;
  try{url=new URL(raw);}catch{fail(400,"El enlace de video no es válido.");}
  if(url.protocol!=="https:")fail(400,"El video debe usar HTTPS.");
  const host=url.hostname.toLowerCase().replace(/^www\./,"");
  const ytId=(v)=>/^[A-Za-z0-9_-]{6,20}$/.test(v)?v:null;
  if(host==="youtu.be"){
    const id=ytId(url.pathname.split("/").filter(Boolean)[0]||"");
    if(!id)fail(400,"Video de YouTube no válido.");
    return{provider:"youtube",mediaId:id,
      canonicalUrl:`https://www.youtube.com/watch?v=${id}`,
      embedUrl:`https://www.youtube-nocookie.com/embed/${id}`};
  }
  if(host==="youtube.com"||host==="m.youtube.com"){
    let candidate="";
    if(url.pathname==="/watch")candidate=url.searchParams.get("v")||"";
    else{
      const parts=url.pathname.split("/").filter(Boolean);
      if(["shorts","embed","live"].includes(parts[0]))candidate=parts[1]||"";
    }
    const id=ytId(candidate);
    if(!id)fail(400,"Video de YouTube no válido.");
    return{provider:"youtube",mediaId:id,
      canonicalUrl:`https://www.youtube.com/watch?v=${id}`,
      embedUrl:`https://www.youtube-nocookie.com/embed/${id}`};
  }
  if(host==="tiktok.com"||host==="m.tiktok.com"){
    const match=url.pathname.match(/\/video\/(\d{8,30})(?:\/|$)/);
    if(!match)fail(400,"Video de TikTok no válido.");
    return{provider:"tiktok",mediaId:match[1],
      canonicalUrl:`https://www.tiktok.com/player/v1/${match[1]}`,
      embedUrl:`https://www.tiktok.com/player/v1/${match[1]}`};
  }
  fail(400,"Solo se admiten enlaces oficiales de YouTube o TikTok.");
}

function bannerRecord(b){
  return{id:b.id,placement:b.placement,type:b.type,title:b.title,text:b.text,
    cta:b.cta,href:b.href,image:b.image||null,audience:b.audience,device:b.device,
    priority:Number(b.priority||0),active:b.active===1,public:b.public===1,
    startAt:b.start_at||null,endAt:b.end_at||null,
    createdAt:b.created_at,updatedAt:b.updated_at};
}
function mediaRecord(m){
  return{id:m.id,articleSlug:m.article_slug,provider:m.provider,mediaId:m.media_id,
    title:m.title,description:m.description,canonicalUrl:m.canonical_url,
    embedUrl:m.embed_url,thumbnailUrl:m.thumbnail_url||null,
    publishedAt:m.published_at||null,priority:Number(m.priority||0),
    active:m.active===1,public:m.public===1,
    createdAt:m.created_at,updatedAt:m.updated_at};
}

function bannerFields(body,partial){
  const out={};
  const has=(k)=>Object.prototype.hasOwnProperty.call(body,k);
  if(!partial||has("placement")){
    const placement=String(body.placement||"");
    if(!PLACEMENTS.includes(placement))fail(400,"Configuración de banner no válida.");
    out.placement=placement;
  }
  if(!partial||has("device")){
    const device=String(body.device||"all");
    if(!DEVICES.includes(device))fail(400,"Configuración de banner no válida.");
    out.device=device;
  }
  if(!partial||has("audience")){
    const audience=String(body.audience||"both");
    if(!AUDIENCES.includes(audience))fail(400,"Configuración de banner no válida.");
    out.audience=audience;
  }
  if(!partial||has("type"))out.type=String(body.type||"promotion").trim().slice(0,40)||"promotion";
  if(!partial||has("title"))out.title=requiredText(body.title,160,"Título");
  if(!partial||has("text"))out.text=requiredText(body.text,300,"Texto");
  if(!partial||has("cta"))out.cta=requiredText(body.cta,80,"CTA");
  if(!partial||has("href"))out.href=safeHref(body.href);
  if(has("image"))out.image=safeImageUrl(body.image);
  if(!partial||has("priority"))out.priority=priorityValue(body.priority);
  if(has("active"))out.active=body.active===false?0:1;
  if(has("startAt"))out.start_at=dateValue(body.startAt,"Fecha de inicio");
  if(has("endAt"))out.end_at=dateValue(body.endAt,"Fecha de fin");
  return out;
}

async function listBanners(request,env){
  const rows=await env.DB.prepare("SELECT * FROM banner_campaigns ORDER BY priority DESC, created_at DESC LIMIT 200").all();
  return json(request,{banners:(rows.results||[]).map(bannerRecord)});
}
async function createBanner(request,env,account){
  const body=await request.json().catch(()=>({}));
  const f=bannerFields(body,false);
  const id=crypto.randomUUID();
  const now=new Date().toISOString();
  await env.DB.prepare(`INSERT INTO banner_campaigns(id,placement,type,title,text,cta,href,image,audience,device,priority,active,public,start_at,end_at,created_by,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(id,f.placement,f.type,f.title,f.text,f.cta,f.href,f.image??null,f.audience,f.device,
      f.priority,f.active??1,1,f.start_at??null,f.end_at??null,account.id,now,now).run();
  await writeAudit(env,account,"content.banner_created","bannerCampaign",id,{placement:f.placement});
  const row=await env.DB.prepare("SELECT * FROM banner_campaigns WHERE id=?").bind(id).first();
  return json(request,{ok:true,banner:bannerRecord(row)},201);
}
async function updateBanner(request,env,account,id){
  const current=await env.DB.prepare("SELECT * FROM banner_campaigns WHERE id=?").bind(id).first();
  if(!current)return json(request,{error:"Banner no encontrado."},404);
  const body=await request.json().catch(()=>({}));
  const f=bannerFields(body,true);
  const columns={placement:"placement",type:"type",title:"title",text:"text",cta:"cta",href:"href",
    image:"image",audience:"audience",device:"device",priority:"priority",active:"active",
    start_at:"start_at",end_at:"end_at"};
  const sets=[];const values=[];
  for(const [key,column] of Object.entries(columns)){
    if(key in f){sets.push(`${column}=?`);values.push(f[key]);}
  }
  if(!sets.length)return json(request,{ok:true,banner:bannerRecord(current)});
  sets.push("updated_at=?");values.push(new Date().toISOString(),id);
  await env.DB.prepare(`UPDATE banner_campaigns SET ${sets.join(",")} WHERE id=?`).bind(...values).run();
  await writeAudit(env,account,"content.banner_updated","bannerCampaign",id,{fields:Object.keys(f)});
  const row=await env.DB.prepare("SELECT * FROM banner_campaigns WHERE id=?").bind(id).first();
  return json(request,{ok:true,banner:bannerRecord(row)});
}

function mediaFields(body,partial){
  const out={};
  const has=(k)=>Object.prototype.hasOwnProperty.call(body,k);
  if(!partial||has("articleSlug")){
    const slug=requiredText(body.articleSlug,160,"Slug");
    if(!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug))fail(400,"Slug no válido.");
    out.article_slug=slug;
  }
  if(!partial||has("title"))out.title=requiredText(body.title,160,"Título");
  if(!partial||has("url")){
    const n=normalizeMediaUrl(body.url);
    out.provider=n.provider;out.media_id=n.mediaId;
    out.canonical_url=n.canonicalUrl;out.embed_url=n.embedUrl;
  }
  if(!partial||has("description"))out.description=String(body.description||"").trim().slice(0,300);
  if(has("thumbnailUrl"))out.thumbnail_url=safeImageUrl(body.thumbnailUrl);
  if(has("publishedAt"))out.published_at=dateValue(body.publishedAt,"Fecha de publicación");
  if(!partial||has("priority"))out.priority=priorityValue(body.priority);
  if(has("active"))out.active=body.active===false?0:1;
  return out;
}

async function listMedia(request,env){
  const rows=await env.DB.prepare("SELECT * FROM media_embeds ORDER BY priority ASC, created_at DESC LIMIT 200").all();
  return json(request,{media:(rows.results||[]).map(mediaRecord)});
}
async function createMedia(request,env,account){
  const body=await request.json().catch(()=>({}));
  const f=mediaFields(body,false);
  const id=crypto.randomUUID();
  const now=new Date().toISOString();
  await env.DB.prepare(`INSERT INTO media_embeds(id,article_slug,provider,media_id,title,description,canonical_url,embed_url,thumbnail_url,published_at,priority,active,public,created_by,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(id,f.article_slug,f.provider,f.media_id,f.title,f.description,f.canonical_url,f.embed_url,
      f.thumbnail_url??null,f.published_at??null,f.priority,f.active??1,1,account.id,now,now).run();
  await writeAudit(env,account,"content.media_created","mediaEmbed",id,{articleSlug:f.article_slug,provider:f.provider});
  const row=await env.DB.prepare("SELECT * FROM media_embeds WHERE id=?").bind(id).first();
  return json(request,{ok:true,media:mediaRecord(row)},201);
}
async function updateMedia(request,env,account,id){
  const current=await env.DB.prepare("SELECT * FROM media_embeds WHERE id=?").bind(id).first();
  if(!current)return json(request,{error:"Video no encontrado."},404);
  const body=await request.json().catch(()=>({}));
  const f=mediaFields(body,true);
  const columns=["article_slug","provider","media_id","title","description","canonical_url",
    "embed_url","thumbnail_url","published_at","priority","active"];
  const sets=[];const values=[];
  for(const column of columns){
    if(column in f){sets.push(`${column}=?`);values.push(f[column]);}
  }
  if(!sets.length)return json(request,{ok:true,media:mediaRecord(current)});
  sets.push("updated_at=?");values.push(new Date().toISOString(),id);
  await env.DB.prepare(`UPDATE media_embeds SET ${sets.join(",")} WHERE id=?`).bind(...values).run();
  await writeAudit(env,account,"content.media_updated","mediaEmbed",id,{fields:Object.keys(f)});
  const row=await env.DB.prepare("SELECT * FROM media_embeds WHERE id=?").bind(id).first();
  return json(request,{ok:true,media:mediaRecord(row)});
}

// --- Reclutamiento (migración fuera de Firebase, fase 3) ---
// Reemplaza la colección Firestore workerApplications, la Function
// approveWorker y Storage. Lista/detalle/estado/documentos con permiso
// review_applications; Aprobar con approve_applications. La cuenta y el
// correo de bienvenida los crea shinext-auth (endpoint interno), que es
// quien guarda la llave de Resend.
const APPLICATION_STATUSES=["received","in_review","information_pending","approved","rejected"];

function applicationRecord(a){
  let documents=null;
  try{documents=a.documents?JSON.parse(a.documents):null;}catch{}
  const docView=(d)=>d?{name:d.name,contentType:d.contentType,size:d.size}:null;
  return{id:a.id,fullName:a.full_name,email:a.email,phone:a.phone,zone:a.zone,
    experience:a.experience,availability:a.availability,serviceMode:a.service_mode,
    hasOwnSupplies:a.has_own_supplies===1,status:a.status,
    documentsPending:a.documents_pending===1,
    documents:documents?{identity:docView(documents.identity),
      address:docView(documents.address),studies:docView(documents.studies)}:null,
    reviewNotes:a.review_notes||"",hasLocation:a.lat!=null&&a.lon!=null,
    accountId:a.account_id||null,approvedAt:a.approved_at||null,
    createdAt:a.created_at,updatedAt:a.updated_at};
}

async function listApplications(request,env){
  const url=new URL(request.url);
  const status=String(url.searchParams.get("status")||"");
  const rows=APPLICATION_STATUSES.includes(status)
    ?await env.DB.prepare("SELECT * FROM worker_applications WHERE status=? ORDER BY created_at DESC LIMIT 200").bind(status).all()
    :await env.DB.prepare("SELECT * FROM worker_applications ORDER BY created_at DESC LIMIT 200").all();
  return json(request,{applications:(rows.results||[]).map(applicationRecord)});
}

async function getApplication(request,env,id){
  const row=await env.DB.prepare("SELECT * FROM worker_applications WHERE id=?").bind(id).first();
  if(!row)return json(request,{error:"Solicitud no encontrada."},404);
  return json(request,{application:applicationRecord(row)});
}

async function updateApplication(request,env,account,id){
  const current=await env.DB.prepare("SELECT * FROM worker_applications WHERE id=?").bind(id).first();
  if(!current)return json(request,{error:"Solicitud no encontrada."},404);
  const body=await request.json().catch(()=>({}));
  const sets=[];const values=[];
  if(body.status!==undefined){
    const status=String(body.status||"");
    if(!APPLICATION_STATUSES.includes(status))fail(400,"Estado no válido.");
    if(status==="approved")fail(400,"Usa el botón Aprobar para aprobar la solicitud.");
    if(current.status==="approved")fail(409,"La solicitud ya fue aprobada y no se puede cambiar.");
    sets.push("status=?");values.push(status);
  }
  if(body.reviewNotes!==undefined){
    sets.push("review_notes=?");values.push(String(body.reviewNotes||"").trim().slice(0,2000));
  }
  if(!sets.length)return json(request,{ok:true,application:applicationRecord(current)});
  sets.push("reviewed_by=?","updated_at=?");
  values.push(account.id,new Date().toISOString(),id);
  await env.DB.prepare(`UPDATE worker_applications SET ${sets.join(",")} WHERE id=?`).bind(...values).run();
  await writeAudit(env,account,"recruitment.application_updated","workerApplication",id,
    {status:body.status||current.status});
  const row=await env.DB.prepare("SELECT * FROM worker_applications WHERE id=?").bind(id).first();
  return json(request,{ok:true,application:applicationRecord(row)});
}

// Documento privado: se sirve solo con sesión y permiso de revisión,
// directo desde R2. La clave nunca viaja al navegador.
async function downloadDocument(request,env,id,type){
  if(!["identity","address","studies"].includes(type)){
    return json(request,{error:"Documento no válido."},400);
  }
  const row=await env.DB.prepare("SELECT documents FROM worker_applications WHERE id=?").bind(id).first();
  if(!row)return json(request,{error:"Solicitud no encontrada."},404);
  let documents=null;
  try{documents=row.documents?JSON.parse(row.documents):null;}catch{}
  const ref=documents?.[type];
  if(!ref?.key)return json(request,{error:"Ese documento no está en el expediente."},404);
  if(!env.FILES)return json(request,{error:"El almacén de documentos no está disponible."},503);
  const object=await env.FILES.get(ref.key);
  if(!object)return json(request,{error:"Ese documento no está en el expediente."},404);
  const headers=cors(request);
  headers["Content-Type"]=ref.contentType||"application/octet-stream";
  headers["Content-Disposition"]=`inline; filename="${String(ref.name||"documento").replace(/["\\]/g,"_")}"`;
  headers["Cache-Control"]="private, no-store";
  return new Response(object.body,{status:200,headers});
}

// Aprobar: mismas validaciones que la Function approveWorker original
// (no rechazada, sin documentos pendientes, identidad + domicilio,
// nombre/correo válidos, idempotente) y efectos en Cloudflare: cuenta
// worker + correo de bienvenida (shinext-auth), registro en providers,
// solicitud marcada y auditoría.
async function approveApplication(request,env,account,id){
  const app=await env.DB.prepare("SELECT * FROM worker_applications WHERE id=?").bind(id).first();
  if(!app)return json(request,{error:"Solicitud no encontrada."},404);
  if(app.status==="approved"){
    return json(request,{ok:true,alreadyApproved:true,accountId:app.account_id||null});
  }
  if(app.status==="rejected"){
    return json(request,{error:"La solicitud fue rechazada y no se puede aprobar."},409);
  }
  let documents=null;
  try{documents=app.documents?JSON.parse(app.documents):null;}catch{}
  if(app.documents_pending===1||!documents?.identity?.key||!documents?.address?.key){
    return json(request,{error:"Faltan documentos obligatorios: identificación oficial y comprobante de domicilio."},400);
  }
  if(!String(app.full_name||"").trim()||!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(app.email||""))){
    return json(request,{error:"La solicitud no tiene nombre o correo válidos."},400);
  }

  // Worker a Worker de la misma cuenta por workers.dev NO llega al otro
  // Worker (Cloudflare lo corta, error 1042): verificado en producción
  // 2026-12-19, Aprobar devolvía 502 sin crear la cuenta. La llamada va
  // por service binding AUTH -> shinext-auth (declararlo al desplegar:
  // [[services]] binding="AUTH" service="shinext-auth"); el fetch por
  // URL queda solo como respaldo para pruebas locales.
  const authBase=String(env.AUTH_API_URL||"https://shinext-auth.juliiocontreras.workers.dev").replace(/\/$/,"");
  let authResult;
  try{
    const authRequest=new Request(`${authBase}/auth/internal/worker-account`,{
      method:"POST",
      headers:{"Content-Type":"application/json","X-Internal-Secret":env.AUTH_JWT_SECRET||""},
      body:JSON.stringify({email:app.email,displayName:app.full_name}),
    });
    const response=env.AUTH?await env.AUTH.fetch(authRequest):await fetch(authRequest);
    authResult=await response.json().catch(()=>null);
    if(!response.ok||!authResult?.accountId){
      return json(request,{error:authResult?.error||"No se pudo crear la cuenta del prestador."},
        response.status===409?409:502);
    }
  }catch{
    return json(request,{error:"No se pudo crear la cuenta del prestador. Inténtalo de nuevo."},502);
  }

  const now=new Date().toISOString();
  const existingProvider=await env.DB.prepare(
    "SELECT uid,service_types,lat,lon FROM providers WHERE uid=?").bind(authResult.accountId).first();
  await env.DB.prepare(`INSERT INTO providers(uid,display_name,zone,service_mode,service_types,active,rating,weekly_load,updated_at,lat,lon)
    VALUES(?,?,?,?,?,1,5,0,?,?,?)
    ON CONFLICT(uid) DO UPDATE SET
      display_name=excluded.display_name,
      zone=excluded.zone,
      service_mode=excluded.service_mode,
      active=1,
      lat=COALESCE(excluded.lat,providers.lat),
      lon=COALESCE(excluded.lon,providers.lon),
      updated_at=excluded.updated_at`)
    .bind(authResult.accountId,app.full_name,app.zone,
      app.service_mode==="shinext_partner"?"shinext_partner":"independent",
      existingProvider?.service_types||'["all"]',now,
      app.lat??null,app.lon??null).run();
  await env.DB.prepare(`UPDATE worker_applications
    SET status='approved',account_id=?,approved_by=?,approved_at=?,reviewed_by=?,updated_at=?
    WHERE id=?`)
    .bind(authResult.accountId,account.id,now,account.id,now,id).run();
  await writeAudit(env,account,"recruitment.application_approved","workerApplication",id,
    {accountId:authResult.accountId,existingAccount:authResult.existing===true,
     emailSent:authResult.emailSent===true});
  return json(request,{ok:true,alreadyApproved:false,accountId:authResult.accountId,
    existingAccount:authResult.existing===true,emailSent:authResult.emailSent===true});
}

// --- Operación CRM (migración fuera de Firebase, fase 4) ---
// Reemplaza Compras (supplyRequests/inventory/supplyChecklists directos a
// Firestore + updateSupplyRequest), Contabilidad (workerEarnings +
// markWorkerPayment), el cierre de servicio (closeService, sin UI hasta
// ahora) y las notas/incidencias/alertas que el portal genera. Permisos
// del auth nuevo: manage_supplies, manage_inventory,
// view_financial_summary, manage_payments, manage_services.

const SUPPLY_CATEGORIES=["cleaning_products","tools","uniform"];
const SUPPLY_NEXT={reported:"reviewed",reviewed:"preparing_purchasing",
  preparing_purchasing:"ready_for_delivery",ready_for_delivery:"delivered",delivered:null};

function supplyRequestRecord(row){
  return{id:row.id,workerUid:row.worker_uid,workerName:row.worker_name||null,
    category:row.category,item:row.item,quantity:Number(row.quantity||1),
    note:row.note||"",status:row.status,hasPhoto:Boolean(row.photo_key),
    deliveredAt:row.delivered_at||null,createdAt:row.created_at,updatedAt:row.updated_at};
}

async function listSupplyRequests(request,env){
  const rows=await env.DB.prepare(`SELECT s.*,a.display_name AS worker_name
    FROM supply_requests s LEFT JOIN accounts a ON a.id=s.worker_uid
    ORDER BY CASE s.status WHEN 'delivered' THEN 1 ELSE 0 END, s.created_at DESC LIMIT 200`).all();
  return json(request,{requests:(rows.results||[]).map(supplyRequestRecord)});
}

// Transición de estado (updateSupplyRequest action=transition original).
async function updateSupplyRequest(request,env,account,id){
  const row=await env.DB.prepare("SELECT * FROM supply_requests WHERE id=?").bind(id).first();
  if(!row)return json(request,{error:"La solicitud de insumo no existe."},404);
  const body=await request.json().catch(()=>({}));
  const next=String(body.status||"");
  if(!(next in SUPPLY_NEXT))fail(400,"Estado de insumo no válido.");
  if(SUPPLY_NEXT[row.status]!==next)fail(409,"La solicitud no puede avanzar a ese estado.");
  const now=new Date().toISOString();
  await env.DB.prepare(`UPDATE supply_requests SET status=?,status_updated_by=?,updated_at=?,
    delivered_at=CASE WHEN ?='delivered' THEN ? ELSE delivered_at END WHERE id=?`)
    .bind(next,account.id,now,next,now,id).run();
  await writeAudit(env,account,"supply_request.status_updated","supplyRequest",id,
    {from:row.status,to:next});
  return json(request,{ok:true,requestId:id,status:next});
}

// Foto privada del insumo: solo con permiso de compras, desde R2.
async function downloadSupplyPhoto(request,env,id){
  const row=await env.DB.prepare("SELECT photo_key,photo_name,photo_content_type FROM supply_requests WHERE id=?")
    .bind(id).first();
  if(!row)return json(request,{error:"La solicitud de insumo no existe."},404);
  if(!row.photo_key)return json(request,{error:"Esta solicitud no tiene foto."},404);
  if(!env.FILES)return json(request,{error:"El almacén de fotos no está disponible."},503);
  const object=await env.FILES.get(row.photo_key);
  if(!object)return json(request,{error:"Esta solicitud no tiene foto."},404);
  const headers=cors(request);
  headers["Content-Type"]=row.photo_content_type||"application/octet-stream";
  headers["Content-Disposition"]=`inline; filename="${String(row.photo_name||"foto").replace(/["\\]/g,"_")}"`;
  headers["Cache-Control"]="private, no-store";
  return new Response(object.body,{status:200,headers});
}

function inventoryRecord(row){
  return{id:row.id,name:row.name,category:row.category,unit:row.unit,
    stock:Number(row.stock||0),minimumStock:Number(row.minimum_stock||0),
    createdAt:row.created_at,updatedAt:row.updated_at};
}
function inventoryFields(body,partial){
  const out={};
  const has=(k)=>Object.prototype.hasOwnProperty.call(body,k);
  if(!partial||has("name"))out.name=requiredText(body.name,120,"Insumo");
  if(!partial||has("category")){
    const category=String(body.category||"cleaning_products");
    if(!SUPPLY_CATEGORIES.includes(category))fail(400,"Selecciona una categoría de insumo válida.");
    out.category=category;
  }
  if(!partial||has("unit"))out.unit=requiredText(body.unit||"pz",30,"Unidad");
  for(const key of ["stock","minimumStock"]){
    if(!partial||has(key)){
      const value=Number(body[key]??0);
      if(!Number.isFinite(value)||value<0||value>1000000)fail(400,"La existencia no es válida.");
      out[key==="stock"?"stock":"minimum_stock"]=Math.round(value*100)/100;
    }
  }
  return out;
}
async function listInventory(request,env){
  const rows=await env.DB.prepare("SELECT * FROM inventory ORDER BY name ASC LIMIT 500").all();
  return json(request,{inventory:(rows.results||[]).map(inventoryRecord)});
}
async function createInventory(request,env,account){
  const body=await request.json().catch(()=>({}));
  const f=inventoryFields(body,false);
  const id=crypto.randomUUID();
  const now=new Date().toISOString();
  await env.DB.prepare(`INSERT INTO inventory(id,name,category,unit,stock,minimum_stock,created_by,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?)`)
    .bind(id,f.name,f.category,f.unit,f.stock,f.minimum_stock,account.id,now,now).run();
  await writeAudit(env,account,"inventory.created","inventory",id,{name:f.name});
  const row=await env.DB.prepare("SELECT * FROM inventory WHERE id=?").bind(id).first();
  return json(request,{ok:true,item:inventoryRecord(row)},201);
}
async function updateInventory(request,env,account,id){
  const current=await env.DB.prepare("SELECT * FROM inventory WHERE id=?").bind(id).first();
  if(!current)return json(request,{error:"Insumo no encontrado."},404);
  const body=await request.json().catch(()=>({}));
  const f=inventoryFields(body,true);
  const sets=[];const values=[];
  for(const column of ["name","category","unit","stock","minimum_stock"]){
    if(column in f){sets.push(`${column}=?`);values.push(f[column]);}
  }
  if(!sets.length)return json(request,{ok:true,item:inventoryRecord(current)});
  sets.push("updated_at=?");values.push(new Date().toISOString(),id);
  await env.DB.prepare(`UPDATE inventory SET ${sets.join(",")} WHERE id=?`).bind(...values).run();
  await writeAudit(env,account,"inventory.updated","inventory",id,{fields:Object.keys(f)});
  const row=await env.DB.prepare("SELECT * FROM inventory WHERE id=?").bind(id).first();
  return json(request,{ok:true,item:inventoryRecord(row)});
}
async function deleteInventory(request,env,account,id){
  const current=await env.DB.prepare("SELECT id,name FROM inventory WHERE id=?").bind(id).first();
  if(!current)return json(request,{error:"Insumo no encontrado."},404);
  await env.DB.prepare("DELETE FROM inventory WHERE id=?").bind(id).run();
  await writeAudit(env,account,"inventory.deleted","inventory",id,{name:current.name});
  return json(request,{ok:true});
}

function checklistRecord(row){
  let items=[];
  try{items=JSON.parse(row.items||"[]");}catch{}
  return{id:row.id,serviceType:row.service_type,title:row.title,
    items:Array.isArray(items)?items:[],active:row.active===1,
    createdAt:row.created_at,updatedAt:row.updated_at};
}
function checklistFields(body,partial){
  const out={};
  const has=(k)=>Object.prototype.hasOwnProperty.call(body,k);
  if(!partial||has("serviceType"))out.service_type=requiredText(body.serviceType,80,"Tipo de servicio");
  if(!partial||has("title"))out.title=requiredText(body.title,120,"Título");
  if(!partial||has("items")){
    const items=(Array.isArray(body.items)?body.items:[])
      .map(item=>String(item||"").trim().slice(0,120)).filter(Boolean).slice(0,60);
    if(!items.length)fail(400,"Escribe al menos un insumo en la lista.");
    out.items=JSON.stringify(items);
  }
  if(has("active"))out.active=body.active===false?0:1;
  return out;
}
async function listChecklists(request,env){
  const rows=await env.DB.prepare("SELECT * FROM supply_checklists ORDER BY created_at DESC LIMIT 200").all();
  return json(request,{checklists:(rows.results||[]).map(checklistRecord)});
}
async function createChecklist(request,env,account){
  const body=await request.json().catch(()=>({}));
  const f=checklistFields(body,false);
  const id=crypto.randomUUID();
  const now=new Date().toISOString();
  await env.DB.prepare(`INSERT INTO supply_checklists(id,service_type,title,items,active,created_by,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?)`)
    .bind(id,f.service_type,f.title,f.items,f.active??1,account.id,now,now).run();
  await writeAudit(env,account,"supply_checklist.created","supplyChecklist",id,{title:f.title});
  const row=await env.DB.prepare("SELECT * FROM supply_checklists WHERE id=?").bind(id).first();
  return json(request,{ok:true,checklist:checklistRecord(row)},201);
}
async function updateChecklist(request,env,account,id){
  const current=await env.DB.prepare("SELECT * FROM supply_checklists WHERE id=?").bind(id).first();
  if(!current)return json(request,{error:"Checklist no encontrado."},404);
  const body=await request.json().catch(()=>({}));
  const f=checklistFields(body,true);
  const sets=[];const values=[];
  for(const column of ["service_type","title","items","active"]){
    if(column in f){sets.push(`${column}=?`);values.push(f[column]);}
  }
  if(!sets.length)return json(request,{ok:true,checklist:checklistRecord(current)});
  sets.push("updated_at=?");values.push(new Date().toISOString(),id);
  await env.DB.prepare(`UPDATE supply_checklists SET ${sets.join(",")} WHERE id=?`).bind(...values).run();
  await writeAudit(env,account,"supply_checklist.updated","supplyChecklist",id,{fields:Object.keys(f)});
  const row=await env.DB.prepare("SELECT * FROM supply_checklists WHERE id=?").bind(id).first();
  return json(request,{ok:true,checklist:checklistRecord(row)});
}
async function deleteChecklist(request,env,account,id){
  const current=await env.DB.prepare("SELECT id,title FROM supply_checklists WHERE id=?").bind(id).first();
  if(!current)return json(request,{error:"Checklist no encontrado."},404);
  await env.DB.prepare("DELETE FROM supply_checklists WHERE id=?").bind(id).run();
  await writeAudit(env,account,"supply_checklist.deleted","supplyChecklist",id,{title:current.title});
  return json(request,{ok:true});
}

function earningRecord(row){
  return{id:row.id,serviceId:row.lead_id,workerUid:row.worker_uid,
    workerName:row.worker_name||null,amount:Number(row.amount||0),
    currency:row.currency,paymentStatus:row.payment_status,
    generatedAt:row.generated_at,paidAt:row.paid_at||null,
    serviceType:row.service_type||null,zone:row.zone||null,
    requestedDate:row.requested_date||null};
}
async function listEarnings(request,env){
  const rows=await env.DB.prepare(`SELECT e.*,a.display_name AS worker_name,
    l.service_type,l.zone,l.requested_date
    FROM worker_earnings e
    LEFT JOIN accounts a ON a.id=e.worker_uid
    LEFT JOIN leads l ON l.id=e.lead_id
    ORDER BY e.generated_at DESC LIMIT 500`).all();
  const earnings=(rows.results||[]).map(earningRecord);
  const total=earnings.reduce((sum,e)=>sum+e.amount,0);
  const paid=earnings.filter(e=>e.paymentStatus==="paid").reduce((sum,e)=>sum+e.amount,0);
  return json(request,{earnings,total:Math.round(total*100)/100,
    paid:Math.round(paid*100)/100,pending:Math.round((total-paid)*100)/100});
}
// markWorkerPayment original: pending/paid, paid_at solo al pagar.
async function markEarningPayment(request,env,account,leadId){
  const body=await request.json().catch(()=>({}));
  const paymentStatus=String(body.paymentStatus||"");
  if(!["pending","paid"].includes(paymentStatus))fail(400,"El estado de pago no es válido.");
  const row=await env.DB.prepare("SELECT * FROM worker_earnings WHERE lead_id=?").bind(leadId).first();
  if(!row)return json(request,{error:"La ganancia de este servicio todavía no existe."},404);
  const now=new Date().toISOString();
  await env.DB.prepare(`UPDATE worker_earnings SET payment_status=?,paid_at=?,payment_updated_by=?,updated_at=? WHERE lead_id=?`)
    .bind(paymentStatus,paymentStatus==="paid"?now:null,account.id,now,leadId).run();
  await writeAudit(env,account,"worker_earning.payment_status_updated","workerEarning",leadId,{paymentStatus});
  return json(request,{ok:true,serviceId:leadId,paymentStatus});
}

// closeService original: genera la ganancia (idempotente por lead) de un
// servicio completado con prestador asignado.
async function closeLead(request,env,account,leadId){
  const lead=await env.DB.prepare("SELECT id,status,service_stage,assigned_worker_uid,worker_earning,closed_at FROM leads WHERE id=?")
    .bind(leadId).first();
  if(!lead)return json(request,{error:"El servicio no existe."},404);
  const existing=await env.DB.prepare("SELECT * FROM worker_earnings WHERE lead_id=?").bind(leadId).first();
  if(existing){
    return json(request,{ok:true,alreadyClosed:true,workerUid:existing.worker_uid,
      amount:Number(existing.amount||0)});
  }
  if(lead.status!=="completed"&&lead.service_stage!=="completed"){
    fail(409,"El servicio debe estar completado antes de generar la ganancia.");
  }
  if(!lead.assigned_worker_uid)fail(409,"El servicio no tiene un trabajador asignado.");
  const amount=Math.round(Number(lead.worker_earning||0)*100)/100;
  if(!Number.isFinite(amount)||amount<0||amount>100000)fail(400,"La ganancia del trabajador no es válida.");
  const now=new Date().toISOString();
  await env.DB.prepare(`INSERT INTO worker_earnings(id,lead_id,worker_uid,amount,currency,payment_status,
    generated_at,closed_by,created_at,updated_at)
    VALUES(?,?,?,?,'MXN','pending',?,?,?,?)`)
    .bind(leadId,leadId,lead.assigned_worker_uid,amount,now,account.id,now,now).run();
  await env.DB.prepare("UPDATE leads SET closed_at=?,closed_by=?,updated_at=? WHERE id=?")
    .bind(now,account.id,now,leadId).run();
  await writeAudit(env,account,"service.closed","service",leadId,
    {workerUid:lead.assigned_worker_uid,amount,alreadyClosed:false});
  return json(request,{ok:true,alreadyClosed:false,workerUid:lead.assigned_worker_uid,amount});
}

async function listLeadNotes(request,env,leadId){
  const rows=await env.DB.prepare(`SELECT n.*,a.display_name AS author_name
    FROM service_notes n LEFT JOIN accounts a ON a.id=n.author_id
    WHERE n.lead_id=? ORDER BY n.created_at ASC LIMIT 200`).bind(leadId).all();
  return json(request,{notes:(rows.results||[]).map(row=>({
    id:row.id,authorType:row.author_type,authorName:row.author_name||null,
    serviceStage:row.service_stage,text:row.text,visibility:row.visibility,
    createdAt:row.created_at}))});
}
async function addLeadNote(request,env,account,leadId){
  const body=await request.json().catch(()=>({}));
  const text=String(body.text||"").trim();
  if(text.length<2||text.length>1500)fail(400,"La nota debe tener entre 2 y 1500 caracteres.");
  const lead=await env.DB.prepare("SELECT id,status,service_stage FROM leads WHERE id=?").bind(leadId).first();
  if(!lead)return json(request,{error:"El servicio no existe."},404);
  const visibility=body.visibility==="internal_shinext"?"internal_shinext":"worker";
  const stage=lead.service_stage||(lead.status==="completed"?"completed":lead.status==="in_progress"?"started":"scheduled");
  const id=crypto.randomUUID();
  await env.DB.prepare(`INSERT INTO service_notes(id,lead_id,author_id,author_type,service_stage,text,visibility,created_at)
    VALUES(?,?,?,?,?,?,?,?)`)
    .bind(id,leadId,account.id,"collaborator",stage,text,visibility,new Date().toISOString()).run();
  await writeAudit(env,account,"service_note.created","service",leadId,{noteId:id,visibility});
  return json(request,{ok:true,noteId:id},201);
}

async function listIncidents(request,env){
  const rows=await env.DB.prepare(`SELECT i.*,a.display_name AS reporter_name,
    l.service_type,l.zone,l.requested_date,l.assigned_worker_uid
    FROM incidents i
    LEFT JOIN accounts a ON a.id=i.reporter_id
    LEFT JOIN leads l ON l.id=i.lead_id
    ORDER BY CASE i.status WHEN 'open' THEN 0 ELSE 1 END, i.created_at DESC LIMIT 200`).all();
  return json(request,{incidents:(rows.results||[]).map(row=>({
    id:row.id,leadId:row.lead_id,description:row.description,status:row.status,
    reporterType:row.reporter_type,reporterName:row.reporter_name||null,
    serviceType:row.service_type||null,zone:row.zone||null,
    requestedDate:row.requested_date||null,createdAt:row.created_at,
    resolvedAt:row.resolved_at||null}))});
}
// Resolver devuelve el servicio a la etapa previa a la incidencia.
async function resolveIncident(request,env,account,id){
  const incident=await env.DB.prepare("SELECT * FROM incidents WHERE id=?").bind(id).first();
  if(!incident)return json(request,{error:"Incidencia no encontrada."},404);
  if(incident.status!=="open")fail(409,"La incidencia ya fue resuelta.");
  const now=new Date().toISOString();
  await env.DB.prepare("UPDATE incidents SET status='resolved',resolved_at=?,resolved_by=?,updated_at=? WHERE id=?")
    .bind(now,account.id,now,id).run();
  await env.DB.prepare("UPDATE alerts SET status='resolved',updated_at=? WHERE incident_id=? AND status='open'")
    .bind(now,id).run();
  const lead=await env.DB.prepare("SELECT service_stage,stage_before_incident FROM leads WHERE id=?")
    .bind(incident.lead_id).first();
  if(lead?.service_stage==="incident"){
    await env.DB.prepare("UPDATE leads SET service_stage=?,updated_at=? WHERE id=?")
      .bind(lead.stage_before_incident||"scheduled",now,incident.lead_id).run();
  }
  await writeAudit(env,account,"service_incident.resolved","service",incident.lead_id,{incidentId:id});
  return json(request,{ok:true,incidentId:id,status:"resolved"});
}

async function listAlerts(request,env){
  const rows=await env.DB.prepare(`SELECT * FROM alerts
    ORDER BY CASE status WHEN 'open' THEN 0 ELSE 1 END, created_at DESC LIMIT 100`).all();
  return json(request,{alerts:(rows.results||[]).map(row=>({
    id:row.id,type:row.type,status:row.status,priority:row.priority,
    leadId:row.lead_id,incidentId:row.incident_id,title:row.title,
    createdAt:row.created_at,readAt:row.read_at||null}))});
}
async function readAlert(request,env,account,id){
  const alert=await env.DB.prepare("SELECT id FROM alerts WHERE id=?").bind(id).first();
  if(!alert)return json(request,{error:"Alerta no encontrada."},404);
  const now=new Date().toISOString();
  await env.DB.prepare("UPDATE alerts SET read_at=COALESCE(read_at,?),read_by=?,updated_at=? WHERE id=?")
    .bind(now,account.id,now,id).run();
  return json(request,{ok:true,alertId:id});
}

// Indicadores del Panel: conteos reales, sin inventar nada.
async function dashboardSummary(request,env){
  const count=async(sql)=>{
    const row=await env.DB.prepare(sql).first();
    return Number(row?.n||0);
  };
  const [unassigned,pendingOffers,openIncidents,reportedSupplies]=await Promise.all([
    count("SELECT COUNT(*) AS n FROM leads WHERE status='pending'"),
    count("SELECT COUNT(*) AS n FROM offers WHERE status='pending'"),
    count("SELECT COUNT(*) AS n FROM incidents WHERE status='open'"),
    count("SELECT COUNT(*) AS n FROM supply_requests WHERE status='reported'"),
  ]);
  const alerts=await env.DB.prepare(`SELECT id,type,priority,lead_id,incident_id,title,created_at
    FROM alerts WHERE status='open' ORDER BY created_at DESC LIMIT 20`).all();
  return json(request,{metrics:{unassigned,pendingOffers,openIncidents,reportedSupplies},
    alerts:(alerts.results||[]).map(row=>({id:row.id,type:row.type,priority:row.priority,
      leadId:row.lead_id,incidentId:row.incident_id,title:row.title,createdAt:row.created_at}))});
}


export default {
  async fetch(request,env){
    if(request.method==="OPTIONS")return new Response(null,{status:204,headers:cors(request)});
    const url=new URL(request.url);
    try{
      if(request.method==="GET"&&url.pathname==="/health")return json(request,{ok:true,service:"shinext-admin"});
      if(url.pathname.startsWith("/content/")){
        const account=await verifyPermission(request,env,"manage_content");
        if(request.method==="GET"&&url.pathname==="/content/banners")return await listBanners(request,env);
        if(request.method==="POST"&&url.pathname==="/content/banners")return await createBanner(request,env,account);
        const bannerMatch=url.pathname.match(/^\/content\/banners\/([^/]+)$/);
        if(request.method==="PATCH"&&bannerMatch)return await updateBanner(request,env,account,bannerMatch[1]);
        if(request.method==="GET"&&url.pathname==="/content/media")return await listMedia(request,env);
        if(request.method==="POST"&&url.pathname==="/content/media")return await createMedia(request,env,account);
        const mediaMatch=url.pathname.match(/^\/content\/media\/([^/]+)$/);
        if(request.method==="PATCH"&&mediaMatch)return await updateMedia(request,env,account,mediaMatch[1]);
        return json(request,{error:"Not found"},404);
      }
      if(url.pathname.startsWith("/applications")){
        const approveMatch=url.pathname.match(/^\/applications\/([^/]+)\/approve$/);
        if(request.method==="POST"&&approveMatch){
          const account=await verifyPermission(request,env,"approve_applications","forbidden_recruitment");
          return await approveApplication(request,env,account,approveMatch[1]);
        }
        const account=await verifyPermission(request,env,"review_applications","forbidden_recruitment");
        if(request.method==="GET"&&url.pathname==="/applications")return await listApplications(request,env);
        const docMatch=url.pathname.match(/^\/applications\/([^/]+)\/documents\/([^/]+)$/);
        if(request.method==="GET"&&docMatch)return await downloadDocument(request,env,docMatch[1],docMatch[2]);
        const idMatch=url.pathname.match(/^\/applications\/([^/]+)$/);
        if(request.method==="GET"&&idMatch)return await getApplication(request,env,idMatch[1]);
        if(request.method==="PATCH"&&idMatch)return await updateApplication(request,env,account,idMatch[1]);
        return json(request,{error:"Not found"},404);
      }
      if(url.pathname.startsWith("/purchasing/")){
        if(url.pathname==="/purchasing/supply-requests"||url.pathname.startsWith("/purchasing/supply-requests/")){
          const account=await verifyPermission(request,env,"manage_supplies","forbidden_purchasing");
          if(request.method==="GET"&&url.pathname==="/purchasing/supply-requests")return await listSupplyRequests(request,env);
          const photoMatch=url.pathname.match(/^\/purchasing\/supply-requests\/([^/]+)\/photo$/);
          if(request.method==="GET"&&photoMatch)return await downloadSupplyPhoto(request,env,photoMatch[1]);
          const idMatch=url.pathname.match(/^\/purchasing\/supply-requests\/([^/]+)$/);
          if(request.method==="PATCH"&&idMatch)return await updateSupplyRequest(request,env,account,idMatch[1]);
          return json(request,{error:"Not found"},404);
        }
        const account=await verifyPermission(request,env,"manage_inventory","forbidden_purchasing");
        if(request.method==="GET"&&url.pathname==="/purchasing/inventory")return await listInventory(request,env);
        if(request.method==="POST"&&url.pathname==="/purchasing/inventory")return await createInventory(request,env,account);
        const invMatch=url.pathname.match(/^\/purchasing\/inventory\/([^/]+)$/);
        if(request.method==="PATCH"&&invMatch)return await updateInventory(request,env,account,invMatch[1]);
        if(request.method==="DELETE"&&invMatch)return await deleteInventory(request,env,account,invMatch[1]);
        if(request.method==="GET"&&url.pathname==="/purchasing/checklists")return await listChecklists(request,env);
        if(request.method==="POST"&&url.pathname==="/purchasing/checklists")return await createChecklist(request,env,account);
        const chkMatch=url.pathname.match(/^\/purchasing\/checklists\/([^/]+)$/);
        if(request.method==="PATCH"&&chkMatch)return await updateChecklist(request,env,account,chkMatch[1]);
        if(request.method==="DELETE"&&chkMatch)return await deleteChecklist(request,env,account,chkMatch[1]);
        return json(request,{error:"Not found"},404);
      }
      if(url.pathname.startsWith("/accounting/")){
        if(request.method==="GET"&&url.pathname==="/accounting/earnings"){
          await verifyPermission(request,env,"view_financial_summary","forbidden_accounting");
          return await listEarnings(request,env);
        }
        const payMatch=url.pathname.match(/^\/accounting\/earnings\/([^/]+)\/payment$/);
        if(request.method==="POST"&&payMatch){
          const account=await verifyPermission(request,env,"manage_payments","forbidden_accounting");
          return await markEarningPayment(request,env,account,payMatch[1]);
        }
        return json(request,{error:"Not found"},404);
      }
      if(request.method==="GET"&&url.pathname==="/dashboard"){
        const account=await verifySession(request,env);
        if(account.role==="worker")throw new Error("forbidden");
        return await dashboardSummary(request,env);
      }
      if(url.pathname.startsWith("/operations/")||url.pathname.startsWith("/leads")){
        const account=await verifyPermission(request,env,"manage_services","forbidden_operations");
        if(request.method==="GET"&&url.pathname==="/leads")return await listLeads(request,env);
        const statusMatch=url.pathname.match(/^\/leads\/([^/]+)\/status$/);
        if(request.method==="POST"&&statusMatch)return await updateStatus(request,env,statusMatch[1]);
        const closeMatch=url.pathname.match(/^\/leads\/([^/]+)\/close$/);
        if(request.method==="POST"&&closeMatch)return await closeLead(request,env,account,closeMatch[1]);
        const notesMatch=url.pathname.match(/^\/leads\/([^/]+)\/notes$/);
        if(request.method==="GET"&&notesMatch)return await listLeadNotes(request,env,notesMatch[1]);
        if(request.method==="POST"&&notesMatch)return await addLeadNote(request,env,account,notesMatch[1]);
        if(request.method==="GET"&&url.pathname==="/operations/incidents")return await listIncidents(request,env);
        const incidentMatch=url.pathname.match(/^\/operations\/incidents\/([^/]+)\/resolve$/);
        if(request.method==="POST"&&incidentMatch)return await resolveIncident(request,env,account,incidentMatch[1]);
        if(request.method==="GET"&&url.pathname==="/operations/alerts")return await listAlerts(request,env);
        const alertMatch=url.pathname.match(/^\/operations\/alerts\/([^/]+)\/read$/);
        if(request.method==="POST"&&alertMatch)return await readAlert(request,env,account,alertMatch[1]);
        return json(request,{error:"Not found"},404);
      }
      return json(request,{error:"Not found"},404);
    }catch(error){
      const message=String(error?.message||error);
      if(message==="legacy_session")return json(request,{error:"Tu sesión anterior ya no es válida. Inicia sesión de nuevo.",code:"legacy_session"},401);
      if(message==="unauthenticated")return json(request,{error:"Inicia sesión."},401);
      if(message==="forbidden")return json(request,{error:"No autorizado."},403);
      if(message==="forbidden_content")return json(request,{error:"No puedes administrar contenido."},403);
      if(message==="forbidden_recruitment")return json(request,{error:"No puedes revisar solicitudes de prestadores."},403);
      if(message==="forbidden_purchasing")return json(request,{error:"No puedes administrar compras e insumos."},403);
      if(message==="forbidden_accounting")return json(request,{error:"No puedes ver la contabilidad."},403);
      if(message==="forbidden_operations")return json(request,{error:"No tienes acceso a Operaciones."},403);
      if(error?.status)return json(request,{error:message},error.status);
      return json(request,{error:"No se pudo completar la operación."},500);
    }
  }
};
