const ALLOWED_ORIGINS=new Set([
  "https://shinext.site","https://www.shinext.site","https://shinext.pages.dev","https://shinex-e0c1f.web.app",
  "http://localhost:5000","http://127.0.0.1:5000"
]);

// Ubicación opcional del prestador (Saltillo y alrededores). Fuera de la
// caja se rechaza para no guardar coordenadas basura.
function validLatLon(lat,lon){
  const la=Number(lat),lo=Number(lon);
  return Number.isFinite(la)&&Number.isFinite(lo)&&la>=24.5&&la<=26.5&&lo>=-102.5&&lo<=-99.5;
}

function cors(request){
  const origin=request.headers.get("Origin")||"";
  return {
    "Content-Type":"application/json; charset=utf-8",
    "Access-Control-Allow-Origin":ALLOWED_ORIGINS.has(origin)?origin:"https://shinext.site",
    "Access-Control-Allow-Headers":"Authorization, Content-Type",
    "Access-Control-Allow-Methods":"GET,POST,OPTIONS",
    "Vary":"Origin",
  };
}
function json(request,body,status=200){return new Response(JSON.stringify(body),{status,headers:cors(request)});}
function clean(value,max=160){return String(value??"").trim().slice(0,max);}
function normalizeZone(value){return clean(value).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"");}

// Catálogo cerrado de zonas, aprobado por Julio 2026-12-03. La misma
// lista vive en src/lib/zones.ts y en cloudflare/shinext-dispatch.js:
// si cambia aquí, cambia en los tres sitios.
const ZONES=["Centro","Norte","Sur","Oriente","Poniente","Ramos Arizpe","Arteaga"];
function isZone(value){return ZONES.some(zone=>normalizeZone(zone)===normalizeZone(value));}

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

async function verifyWorker(request,env){
  const account=await verifySession(request,env);
  if(account.role!=="worker")throw new Error("forbidden");
  return account;
}

async function saveProfile(request,env,user){
  const body=await request.json();
  const uid=user.id;
  // Actualización parcial (fase 1 de la migración): solo se tocan los
  // campos que vienen en el cuerpo. El portal ya no conoce zona/modo
  // desde Firestore y no debe pisar lo que Reclutamiento registre en la
  // fase 3; al crear la fila se usan valores por defecto.
  const existing=await env.DB.prepare("SELECT uid,display_name,zone,service_mode,service_types,lat,lon FROM providers WHERE uid=?").bind(uid).first();
  const displayName=body.displayName!==undefined?clean(body.displayName,120):(existing?.display_name||"");
  const zone=body.zone!==undefined?clean(body.zone,120):(existing?.zone||"");
  if(zone&&!isZone(zone)){
    return json(request,{error:"Elige una zona válida."},400);
  }
  const mode=body.serviceMode!==undefined
    ?(body.serviceMode==="shinext_partner"?"shinext_partner":"independent")
    :(existing?.service_mode||"independent");
  const types=body.serviceTypes!==undefined&&Array.isArray(body.serviceTypes)
    ?body.serviceTypes.filter(value=>["home","airbnb","office","commerce","industrial","all"].includes(value)).slice(0,6)
    :null;
  const serviceTypes=types&&types.length?JSON.stringify(types):(existing?.service_types||'["all"]');
  // lat/lon opcionales: solo se guardan si vienen válidos; si el prestador
  // los borra (null explícito) se limpian, si no vienen no se tocan.
  const hasCoords=body.lat!==undefined||body.lon!==undefined;
  const coordsValid=hasCoords&&validLatLon(body.lat,body.lon);
  if(hasCoords&&body.lat!==null&&body.lon!==null&&!coordsValid){
    return json(request,{error:"Ubicación fuera del área de servicio."},400);
  }
  const lat=coordsValid?Number(body.lat):body.lat===null?null:(existing?.lat??null);
  const lon=coordsValid?Number(body.lon):body.lon===null?null:(existing?.lon??null);
  await env.DB.prepare(`INSERT INTO providers(uid,display_name,zone,service_mode,service_types,active,rating,weekly_load,updated_at,lat,lon)
    VALUES(?,?,?,?,?,1,5,0,?,?,?)
    ON CONFLICT(uid) DO UPDATE SET
      display_name=excluded.display_name,
      zone=excluded.zone,
      service_mode=excluded.service_mode,
      service_types=excluded.service_types,
      active=1,
      lat=excluded.lat,
      lon=excluded.lon,
      updated_at=excluded.updated_at`)
    .bind(uid,displayName,zone,mode,serviceTypes,new Date().toISOString(),lat,lon).run();
  return json(request,{ok:true,hasLocation:lat!=null});
}

async function saveAvailability(request,env,user){
  const uid=user.id;
  const body=await request.json();
  const slots=Array.isArray(body.slots)?body.slots.slice(0,40):[];
  await env.DB.prepare("DELETE FROM provider_availability WHERE provider_uid=?").bind(uid).run();
  for(const slot of slots){
    const weekday=Number(slot.weekday);
    const timeWindow=clean(slot.timeWindow,40);
    if(weekday<0||weekday>6||!["morning","afternoon","evening"].includes(timeWindow))continue;
    await env.DB.prepare("INSERT OR REPLACE INTO provider_availability(provider_uid,weekday,time_window,available) VALUES(?,?,?,1)")
      .bind(uid,weekday,timeWindow).run();
  }
  return json(request,{ok:true,count:slots.length});
}

async function getProfileSummary(request,env,user){
  const uid=user.id;
  const profile=await env.DB.prepare("SELECT display_name,rating,completed_services,service_mode,service_types,zone,lat,lon FROM providers WHERE uid=?").bind(uid).first();
  let serviceTypes=[];
  try{serviceTypes=JSON.parse(profile?.service_types||"[]");}catch{}
  return json(request,{
    display_name:profile?.display_name||"",
    rating:Number(profile?.rating||0),
    completed_services:Number(profile?.completed_services||0),
    service_mode:profile?.service_mode||"independent",
    service_types:Array.isArray(serviceTypes)?serviceTypes:[],
    zone:profile?.zone||"",
    lat:profile?.lat??null,
    lon:profile?.lon??null,
    hasLocation:profile?.lat!=null&&profile?.lon!=null,
  });
}

async function listOffers(request,env,user){
  const uid=user.id;
  const rows=await env.DB.prepare(`SELECT
    o.id,o.status,o.rank,o.score,o.client_price,o.commission_rate,o.worker_earning,
    l.id AS lead_id,l.service_type,l.cleaning_level,l.zone,l.requested_date,l.time_window,
    l.space_size,l.frequency,l.supplies_source
    FROM offers o JOIN leads l ON l.id=o.lead_id
    WHERE o.provider_uid=? AND o.status IN ('pending','accepted')
    ORDER BY CASE o.status WHEN 'accepted' THEN 0 ELSE 1 END,o.created_at DESC
    LIMIT 50`).bind(uid).all();
  return json(request,{offers:rows.results||[]});
}

async function respondOffer(request,env,user,offerId){
  const uid=user.id;
  const body=await request.json();
  const decision=body.decision==="accept"?"accept":body.decision==="reject"?"reject":"";
  if(!decision)return json(request,{error:"Respuesta inválida."},400);

  const offer=await env.DB.prepare("SELECT lead_id,status,worker_earning FROM offers WHERE id=? AND provider_uid=?")
    .bind(offerId,uid).first();
  if(!offer||offer.status!=="pending")return json(request,{error:"La oferta ya no está disponible."},409);
  if(decision==="accept"&&Number(offer.worker_earning||0)<=0)return json(request,{error:"La oferta aún no tiene pago confirmado."},409);

  const now=new Date().toISOString();
  if(decision==="reject"){
    await env.DB.prepare("UPDATE offers SET status='rejected',responded_at=? WHERE id=? AND provider_uid=? AND status='pending'")
      .bind(now,offerId,uid).run();
    return json(request,{ok:true,status:"rejected"});
  }

  const claim=await env.DB.prepare("UPDATE leads SET status='assigned',assigned_worker_uid=?,updated_at=? WHERE id=? AND status='pending'")
    .bind(uid,now,offer.lead_id).run();
  if(!claim.meta||Number(claim.meta.changes||0)!==1){
    await env.DB.prepare("UPDATE offers SET status='covered',responded_at=? WHERE id=?").bind(now,offerId).run();
    return json(request,{error:"El servicio ya fue tomado por otro prestador."},409);
  }
  await env.DB.prepare("UPDATE offers SET status='accepted',responded_at=? WHERE id=?").bind(now,offerId).run();
  await env.DB.prepare("UPDATE offers SET status='covered',responded_at=? WHERE lead_id=? AND id<>? AND status='pending'")
    .bind(now,offer.lead_id,offerId).run();
  await env.DB.prepare("UPDATE providers SET weekly_load=weekly_load+1,updated_at=? WHERE uid=?").bind(now,uid).run();
  return json(request,{ok:true,status:"accepted",leadId:offer.lead_id});
}

// --- Operación del prestador (migración fuera de Firebase, fase 4) ---
// Reemplaza las lecturas Firestore del portal (serviceOffers/services/
// workerEarnings/supplyRequests/supplyChecklists) y las callables
// respondToOffer (ya vivía aquí), addServiceNote, reportIncident,
// updateServiceStatus, createSupplyRequest y updateSupplyRequest
// (attach_photo). El servicio asignado es el lead de D1: la etapa
// operativa vive en leads.service_stage y se sincroniza con
// leads.status, que es lo que leen seguimiento/calificación en dispatch.
// Mismas validaciones y textos que las Cloud Functions originales.
function fail(status,message){throw Object.assign(new Error(message),{status});}
async function writeAudit(env,account,action,targetType,targetId,metadata){
  await env.DB.prepare(`INSERT INTO audit_log(id,action,actor_id,actor_role,target_type,target_id,metadata,created_at)
    VALUES(?,?,?,?,?,?,?,?)`)
    .bind(crypto.randomUUID(),action,account.id,account.role,targetType,targetId,
      JSON.stringify(metadata||{}),new Date().toISOString()).run();
}

const SERVICE_LABELS={home:"Casa y hogar",airbnb:"Airbnb",office:"Oficina",commerce:"Comercio",industrial:"Industrial"};

// Etapa operativa derivada: service_stage manda; sin ella (leads previos
// a la fase 4) se deduce de leads.status.
function leadStage(lead){
  if(lead.service_stage)return lead.service_stage;
  if(lead.status==="completed")return "completed";
  if(lead.status==="in_progress")return "started";
  if(lead.status==="cancelled")return "cancelled";
  return "scheduled";
}

async function assignedLead(env,uid,leadId){
  const lead=await env.DB.prepare(`SELECT id,status,service_stage,stage_before_incident,
    assigned_worker_uid,service_type,zone,requested_date,time_window,details,
    client_name,client_phone,worker_earning,completed_at
    FROM leads WHERE id=?`).bind(leadId).first();
  if(!lead)fail(404,"El servicio no existe.");
  if(lead.assigned_worker_uid!==uid)fail(403,"Este servicio no está asignado a tu cuenta.");
  return lead;
}

async function listServices(request,env,user){
  const rows=await env.DB.prepare(`SELECT id,status,service_stage,service_type,zone,
    requested_date,time_window,details,client_name,client_phone,worker_earning,
    completed_at,created_at
    FROM leads WHERE assigned_worker_uid=? AND status IN ('assigned','confirmed','in_progress','completed')
    ORDER BY requested_date ASC, created_at DESC LIMIT 100`).bind(user.id).all();
  const services=(rows.results||[]).map(lead=>({
    id:lead.id,
    status:leadStage(lead),
    serviceType:SERVICE_LABELS[lead.service_type]||lead.service_type,
    zone:lead.zone,
    scheduledAt:lead.requested_date?`${lead.requested_date}T12:00:00`:null,
    timeWindow:lead.time_window,
    completedAt:lead.completed_at||null,
    clientContactName:lead.client_name||null,
    clientContactPhone:lead.client_phone||null,
    instructions:lead.details||null,
    workerEarning:Number(lead.worker_earning||0),
  }));
  return json(request,{services});
}

const WORKER_TRANSITIONS={scheduled:["en_route"],en_route:["started"],started:["completed"]};

async function updateServiceStatus(request,env,user,leadId){
  const body=await request.json().catch(()=>({}));
  const next=String(body.status||"").trim();
  if(!next)fail(400,"Faltan datos del servicio.");
  const lead=await assignedLead(env,user.id,leadId);
  const current=leadStage(lead);
  if(!WORKER_TRANSITIONS[current]?.includes(next)){
    fail(409,"El servicio no puede avanzar a ese estado.");
  }
  const now=new Date().toISOString();
  const leadStatus=next==="completed"?"completed":"in_progress";
  await env.DB.prepare(`UPDATE leads SET service_stage=?,status=?,status_updated_by=?,
    en_route_at=CASE WHEN ?='en_route' THEN ? ELSE en_route_at END,
    started_at=CASE WHEN ?='started' THEN ? ELSE started_at END,
    completed_at=CASE WHEN ?='completed' THEN ? ELSE completed_at END,
    updated_at=? WHERE id=?`)
    .bind(next,leadStatus,user.id,next,now,next,now,next,now,now,leadId).run();
  await writeAudit(env,user,"service.status_updated","service",leadId,{from:current,to:next});
  return json(request,{ok:true,serviceId:leadId,status:next});
}

async function addServiceNote(request,env,user,leadId){
  const body=await request.json().catch(()=>({}));
  const text=String(body.text||"").trim();
  if(text.length<2||text.length>1500){
    fail(400,"La nota debe tener entre 2 y 1500 caracteres.");
  }
  const lead=await assignedLead(env,user.id,leadId);
  const id=crypto.randomUUID();
  await env.DB.prepare(`INSERT INTO service_notes(id,lead_id,author_id,author_type,service_stage,text,visibility,created_at)
    VALUES(?,?,?,?,?,?,?,?)`)
    .bind(id,leadId,user.id,"worker",leadStage(lead),text,"worker",new Date().toISOString()).run();
  await writeAudit(env,user,"service_note.created","service",leadId,{noteId:id,visibility:"worker"});
  return json(request,{ok:true,noteId:id},201);
}

async function reportIncident(request,env,user,leadId){
  const body=await request.json().catch(()=>({}));
  const description=String(body.description||"").trim();
  if(description.length<4||description.length>2000){
    fail(400,"Describe la situación con entre 4 y 2000 caracteres.");
  }
  const lead=await assignedLead(env,user.id,leadId);
  const current=leadStage(lead);
  if(current==="completed"||current==="cancelled"){
    fail(409,"Este servicio ya finalizó y no admite incidencias.");
  }
  const now=new Date().toISOString();
  const incidentId=crypto.randomUUID();
  const alertId=crypto.randomUUID();
  await env.DB.prepare(`INSERT INTO incidents(id,lead_id,reporter_id,reporter_type,description,status,created_at,updated_at)
    VALUES(?,?,?,?,?,'open',?,?)`)
    .bind(incidentId,leadId,user.id,"worker",description,now,now).run();
  await env.DB.prepare(`INSERT INTO alerts(id,type,status,priority,lead_id,incident_id,title,created_at,updated_at)
    VALUES(?,'service_incident','open','high',?,?,?, ?,?)`)
    .bind(alertId,leadId,incidentId,"Incidencia en servicio",now,now).run();
  await env.DB.prepare(`UPDATE leads SET stage_before_incident=?,service_stage='incident',updated_at=? WHERE id=?`)
    .bind(current==="incident"?(lead.stage_before_incident||"scheduled"):current,now,leadId).run();
  await writeAudit(env,user,"service_incident.reported","service",leadId,{incidentId,alertId});
  return json(request,{ok:true,incidentId,alertId},201);
}

async function listEarnings(request,env,user){
  const rows=await env.DB.prepare(`SELECT id,lead_id,amount,currency,payment_status,generated_at,paid_at
    FROM worker_earnings WHERE worker_uid=? ORDER BY generated_at DESC LIMIT 200`)
    .bind(user.id).all();
  const earnings=(rows.results||[]).map(row=>({
    id:row.id,serviceId:row.lead_id,amount:Number(row.amount||0),
    currency:row.currency,paymentStatus:row.payment_status,
    generatedAt:row.generated_at,paidAt:row.paid_at||null,
  }));
  return json(request,{earnings});
}

const SUPPLY_CATEGORIES=["cleaning_products","tools","uniform"];
const MAX_SUPPLY_PHOTO_BYTES=8*1024*1024;

function sniffImageType(bytes){
  if(bytes.length>=3&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff)return "image/jpeg";
  if(bytes.length>=8&&bytes[0]===0x89&&bytes[1]===0x50&&bytes[2]===0x4e&&bytes[3]===0x47)return "image/png";
  if(bytes.length>=12&&bytes[0]===0x52&&bytes[1]===0x49&&bytes[2]===0x46&&bytes[3]===0x46
    &&bytes[8]===0x57&&bytes[9]===0x45&&bytes[10]===0x42&&bytes[11]===0x50)return "image/webp";
  return null;
}

async function storeSupplyPhoto(env,uid,requestId,file){
  if(!env.FILES)fail(503,"El almacén de fotos no está disponible. Inténtalo más tarde.");
  if(file.size>MAX_SUPPLY_PHOTO_BYTES)fail(400,"La foto supera el máximo de 8 MB.");
  const bytes=new Uint8Array(await file.arrayBuffer());
  const contentType=sniffImageType(bytes);
  if(!contentType)fail(400,"La foto debe ser JPG, PNG o WebP.");
  const ext=contentType==="image/png"?"png":contentType==="image/webp"?"webp":"jpg";
  const key=`supply-requests/${uid}/${requestId}/${crypto.randomUUID()}-evidence.${ext}`;
  await env.FILES.put(key,bytes,{httpMetadata:{contentType}});
  return {key,name:String(file.name||"foto").slice(0,160),contentType,size:file.size};
}

function supplyRecord(row){
  return{id:row.id,category:row.category,item:row.item,quantity:Number(row.quantity||1),
    note:row.note||"",status:row.status,hasPhoto:Boolean(row.photo_key),
    createdAt:row.created_at,updatedAt:row.updated_at};
}

async function listSupplyRequests(request,env,user){
  const rows=await env.DB.prepare(`SELECT * FROM supply_requests WHERE worker_uid=?
    ORDER BY created_at DESC LIMIT 100`).bind(user.id).all();
  return json(request,{requests:(rows.results||[]).map(supplyRecord)});
}

// Multipart: category, item, quantity, note y photo opcional en una sola
// llamada (antes: callable + subida a Storage + attach_photo).
async function createSupplyRequest(request,env,user){
  const profile=await env.DB.prepare("SELECT uid,active FROM providers WHERE uid=?").bind(user.id).first();
  if(!profile||profile.active!==1)fail(409,"Tu perfil de trabajador no está activo.");
  let form;
  try{form=await request.formData();}
  catch{fail(400,"No pudimos leer tu solicitud. Revisa los datos e inténtalo de nuevo.");}
  const category=String(form.get("category")||"");
  if(!SUPPLY_CATEGORIES.includes(category))fail(400,"Selecciona una categoría de insumo válida.");
  const item=String(form.get("item")||"").trim();
  if(item.length<2||item.length>120)fail(400,"Indica qué insumo necesitas.");
  const quantity=Number(form.get("quantity"));
  if(!Number.isInteger(quantity)||quantity<1||quantity>99){
    fail(400,"La cantidad debe ser un número entre 1 y 99.");
  }
  const note=String(form.get("note")||"").trim();
  if(note.length>500)fail(400,"La nota es demasiado larga.");

  const id=crypto.randomUUID();
  const file=form.get("photo");
  const hasPhoto=file&&typeof file==="object"&&typeof file.arrayBuffer==="function"&&file.size>0;
  const photo=hasPhoto?await storeSupplyPhoto(env,user.id,id,file):null;
  const now=new Date().toISOString();
  try{
    await env.DB.prepare(`INSERT INTO supply_requests(id,worker_uid,category,item,quantity,note,status,
      photo_key,photo_name,photo_content_type,photo_size,created_at,updated_at)
      VALUES(?,?,?,?,?,?,'reported',?,?,?,?,?,?)`)
      .bind(id,user.id,category,item,quantity,note,
        photo?.key||null,photo?.name||null,photo?.contentType||null,photo?.size||null,now,now).run();
  }catch(error){
    if(photo)await env.FILES.delete(photo.key).catch(()=>{});
    throw error;
  }
  await writeAudit(env,user,"supply_request.created","supplyRequest",id,{category,item,quantity});
  return json(request,{ok:true,requestId:id},201);
}

// attach_photo de la callable original: solo el dueño, solo en reported.
async function attachSupplyPhoto(request,env,user,requestId){
  const row=await env.DB.prepare("SELECT * FROM supply_requests WHERE id=?").bind(requestId).first();
  if(!row)fail(404,"La solicitud de insumo no existe.");
  if(row.worker_uid!==user.id||row.status!=="reported"){
    fail(403,"No puedes modificar esta solicitud.");
  }
  let form;
  try{form=await request.formData();}
  catch{fail(400,"No pudimos leer la foto. Inténtalo de nuevo.");}
  const file=form.get("photo");
  if(!file||typeof file!=="object"||typeof file.arrayBuffer!=="function"||!file.size){
    fail(400,"Adjunta una fotografía.");
  }
  const photo=await storeSupplyPhoto(env,user.id,requestId,file);
  if(row.photo_key)await env.FILES.delete(row.photo_key).catch(()=>{});
  await env.DB.prepare(`UPDATE supply_requests SET photo_key=?,photo_name=?,photo_content_type=?,photo_size=?,updated_at=? WHERE id=?`)
    .bind(photo.key,photo.name,photo.contentType,photo.size,new Date().toISOString(),requestId).run();
  return json(request,{ok:true,requestId});
}

async function listSupplyChecklists(request,env){
  const rows=await env.DB.prepare(`SELECT * FROM supply_checklists WHERE active=1
    ORDER BY created_at DESC LIMIT 100`).all();
  const checklists=(rows.results||[]).map(row=>{
    let items=[];
    try{items=JSON.parse(row.items||"[]");}catch{}
    return{id:row.id,title:row.title,serviceType:row.service_type,
      items:Array.isArray(items)?items:[],active:true};
  });
  return json(request,{checklists});
}


export default {
  async fetch(request,env){
    if(request.method==="OPTIONS")return new Response(null,{status:204,headers:cors(request)});
    const url=new URL(request.url);
    try{
      if(request.method==="GET"&&url.pathname==="/health")return json(request,{ok:true,service:"shinext-provider"});
      const user=await verifyWorker(request,env);
      if(request.method==="GET"&&url.pathname==="/me")return await getProfileSummary(request,env,user);
      if(request.method==="POST"&&url.pathname==="/profile")return await saveProfile(request,env,user);
      if(request.method==="POST"&&url.pathname==="/availability")return await saveAvailability(request,env,user);
      if(request.method==="GET"&&url.pathname==="/offers")return await listOffers(request,env,user);
      const match=url.pathname.match(/^\/offers\/([^/]+)\/respond$/);
      if(request.method==="POST"&&match)return await respondOffer(request,env,user,match[1]);
      if(request.method==="GET"&&url.pathname==="/services")return await listServices(request,env,user);
      const serviceMatch=url.pathname.match(/^\/services\/([^/]+)\/(status|notes|incidents)$/);
      if(request.method==="POST"&&serviceMatch){
        if(serviceMatch[2]==="status")return await updateServiceStatus(request,env,user,serviceMatch[1]);
        if(serviceMatch[2]==="notes")return await addServiceNote(request,env,user,serviceMatch[1]);
        return await reportIncident(request,env,user,serviceMatch[1]);
      }
      if(request.method==="GET"&&url.pathname==="/earnings")return await listEarnings(request,env,user);
      if(request.method==="GET"&&url.pathname==="/supply-requests")return await listSupplyRequests(request,env,user);
      if(request.method==="POST"&&url.pathname==="/supply-requests")return await createSupplyRequest(request,env,user);
      const photoMatch=url.pathname.match(/^\/supply-requests\/([^/]+)\/photo$/);
      if(request.method==="POST"&&photoMatch)return await attachSupplyPhoto(request,env,user,photoMatch[1]);
      if(request.method==="GET"&&url.pathname==="/supply-checklists")return await listSupplyChecklists(request,env);
      return json(request,{error:"Not found"},404);
    }catch(error){
      const message=String(error?.message||error);
      if(message==="legacy_session")return json(request,{error:"Tu sesión anterior ya no es válida. Inicia sesión de nuevo.",code:"legacy_session"},401);
      if(message==="unauthenticated")return json(request,{error:"Inicia sesión."},401);
      if(message==="forbidden")return json(request,{error:"No autorizado."},403);
      if(error?.status)return json(request,{error:message},error.status);
      return json(request,{error:"No se pudo completar la operación."},500);
    }
  }
};
