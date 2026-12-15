const ALLOWED_ORIGINS=new Set([
  "https://shinext.site",
  "https://www.shinext.site",
  "https://shinext.pages.dev",
  "https://shinex-e0c1f.web.app",
  "https://shinex-e0c1f.firebaseapp.com",
  "http://localhost:5000",
  "http://127.0.0.1:5000",
]);

// Distancia real (haversine). Saltillo ~25.42,-101.0; la caja acepta
// Coahuila y alrededores para no rechazar ubicaciones vecinas válidas.
function validLatLon(lat,lon){
  const la=Number(lat),lo=Number(lon);
  return Number.isFinite(la)&&Number.isFinite(lo)&&la>=24.5&&la<=26.5&&lo>=-102.5&&lo<=-99.5;
}
function haversineKm(lat1,lon1,lat2,lon2){
  const r=6371,rad=Math.PI/180;
  const dLat=(lat2-lat1)*rad,dLon=(lon2-lon1)*rad;
  const a=Math.sin(dLat/2)**2+Math.cos(lat1*rad)*Math.cos(lat2*rad)*Math.sin(dLon/2)**2;
  return 2*r*Math.asin(Math.sqrt(a));
}
function distanceScore(km){
  if(km==null)return 0;
  if(km<=5)return 25;
  if(km<=10)return 18;
  if(km<=15)return 12;
  if(km<=20)return 6;
  return 0;
}

const BASE_PRICE={home:850,airbnb:950,office:1200,commerce:1350,industrial:2200};
const CLEANING_MULTIPLIER={maintenance:1,deep:1.35,move:1.5};
const SIZE_MULTIPLIER={small:1,medium:1.25,large:1.55,xl:1.9};
const FREQUENCY_MULTIPLIER={once:1,weekly:.9,biweekly:.94,monthly:.97};

function cors(request){
  const origin=request.headers.get("Origin")||"";
  return {
    "Access-Control-Allow-Origin":ALLOWED_ORIGINS.has(origin)?origin:"https://shinext.site",
    "Access-Control-Allow-Headers":"Content-Type",
    "Access-Control-Allow-Methods":"GET,POST,OPTIONS",
    "Vary":"Origin",
    "Content-Type":"application/json; charset=utf-8",
  };
}
function json(request,body,status=200){return new Response(JSON.stringify(body),{status,headers:cors(request)});}
function clean(value,max=160){return String(value??"").trim().slice(0,max);}
function normalize(value){return clean(value).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"");}

// Catálogo cerrado de zonas, aprobado por Julio 2026-12-03. La misma
// lista vive en src/lib/zones.ts y en cloudflare/shinext-provider.js:
// si cambia aquí, cambia en los tres sitios.
const ZONES=["Centro","Norte","Sur","Oriente","Poniente","Ramos Arizpe","Arteaga"];
function isZone(value){return ZONES.some(zone=>normalize(zone)===normalize(value));}
function phone(value){return String(value??"").replace(/\D/g,"").slice(-10);}
function weekdayFromDate(value){const d=new Date(value+"T12:00:00");return Number.isNaN(d.getTime())?-1:d.getDay();}
function roundPrice(value){return Math.max(0,Math.round(Number(value||0)/20)*20);}
function isoDate(date){return date.toISOString().slice(0,10);}
function addDays(dateString,days){
  const date=new Date(dateString+"T12:00:00Z");
  if(Number.isNaN(date.getTime()))return "";
  date.setUTCDate(date.getUTCDate()+days);
  return isoDate(date);
}
function addMonths(dateString,months){
  const source=new Date(dateString+"T12:00:00Z");
  if(Number.isNaN(source.getTime()))return "";
  const day=source.getUTCDate();
  const target=new Date(Date.UTC(source.getUTCFullYear(),source.getUTCMonth()+months,1,12));
  const lastDay=new Date(Date.UTC(target.getUTCFullYear(),target.getUTCMonth()+1,0,12)).getUTCDate();
  target.setUTCDate(Math.min(day,lastDay));
  return isoDate(target);
}
function nextSuggestedDate(requestedDate,frequency){
  if(frequency==="weekly")return addDays(requestedDate,7);
  if(frequency==="biweekly")return addDays(requestedDate,14);
  if(frequency==="monthly")return addMonths(requestedDate,1);
  return "";
}

function quote(input){
  const base=BASE_PRICE[input.serviceType]??BASE_PRICE.home;
  const cleaning=CLEANING_MULTIPLIER[input.cleaningLevel]??1;
  const size=SIZE_MULTIPLIER[input.spaceSize]??1;
  const recurrence=FREQUENCY_MULTIPLIER[input.frequency]??1;
  const supplies=input.suppliesSource==="shinext"?1.12:1;
  const clientPrice=roundPrice(base*cleaning*size*recurrence*supplies);
  const commissionRate=input.suppliesSource==="shinext"?.2:.15;
  const shinextCommission=clientPrice*commissionRate;
  return {
    clientPrice,
    commissionRate,
    shinextCommission,
    workerEarning:clientPrice-shinextCommission,
    pricingVersion:"2026-10-v1",
  };
}

function validService(payload){
  return ["home","airbnb","office","commerce","industrial"].includes(payload.serviceType)
    && ["provider","shinext"].includes(payload.suppliesSource)
    && ["maintenance","deep","move"].includes(payload.cleaningLevel)
    && ["small","medium","large","xl"].includes(payload.spaceSize)
    && ["once","weekly","biweekly","monthly"].includes(payload.frequency);
}

async function rankCandidates(env,payload,preferredProviderUid=""){
  const rows=await env.DB.prepare(`SELECT p.uid,p.zone,p.service_mode,p.service_types,p.rating,p.weekly_load,p.lat,p.lon,
    CASE WHEN a.available=1 THEN 1 ELSE 0 END AS is_available
    FROM providers p
    LEFT JOIN provider_availability a ON a.provider_uid=p.uid AND a.weekday=? AND a.time_window=?
    WHERE p.active=1`).bind(weekdayFromDate(payload.requestedDate),payload.timeWindow).all();

  const hasClientCoords=validLatLon(payload.lat,payload.lon);
  return (rows.results||[]).map(provider=>{
    let score=0;
    let types=[];
    try{types=JSON.parse(provider.service_types||"[]");}catch{}
    if(normalize(provider.zone)===normalize(payload.zone))score+=35;
    // Distancia real cuando cliente y prestador tienen coordenadas; si
    // falta alguna, el ranking cae al proxy de zona (sin inventar nada).
    let distanceKm=null;
    if(hasClientCoords&&validLatLon(provider.lat,provider.lon)){
      distanceKm=haversineKm(Number(payload.lat),Number(payload.lon),Number(provider.lat),Number(provider.lon));
      score+=distanceScore(distanceKm);
    }
    if(types.includes(payload.serviceType)||types.includes("all"))score+=25;
    if(Number(provider.is_available)===1)score+=25;
    if((payload.suppliesSource==="shinext"&&provider.service_mode==="shinext_partner")
      ||(payload.suppliesSource==="provider"&&provider.service_mode==="independent"))score+=10;
    if(preferredProviderUid&&provider.uid===preferredProviderUid&&Number(provider.is_available)===1)score+=20;
    score+=Math.min(10,Number(provider.rating||0)*2);
    score-=Math.min(15,Number(provider.weekly_load||0)*3);
    const modeCompatible=(payload.suppliesSource==="shinext"&&provider.service_mode==="shinext_partner")
      ||(payload.suppliesSource==="provider"&&provider.service_mode==="independent");
    const typeCompatible=types.includes(payload.serviceType)||types.includes("all");
    return {...provider,score,distanceKm:distanceKm==null?null:Math.round(distanceKm*10)/10,modeCompatible,typeCompatible};
  }).filter(provider=>Number(provider.is_available)===1&&provider.modeCompatible&&provider.typeCompatible&&provider.score>=35)
    .sort((a,b)=>b.score-a.score)
    .slice(0,3);
}

async function persistLead(env,payload,{repeatOfLeadId="",preferredProviderUid=""}={}){
  const pricing=quote(payload);
  const id=crypto.randomUUID();
  const trackingToken=crypto.randomUUID().replaceAll("-","")+crypto.randomUUID().replaceAll("-","");
  const now=new Date().toISOString();
  const recurrenceStatus=payload.frequency==="once"?"none":"active";
  const nextDate=nextSuggestedDate(payload.requestedDate,payload.frequency);
  const recurrenceConfirmationStatus=payload.frequency==="once"?"none":"pending_confirmation";

  const leadLat=validLatLon(payload.lat,payload.lon)?Number(payload.lat):null;
  const leadLon=validLatLon(payload.lat,payload.lon)?Number(payload.lon):null;
  await env.DB.prepare(`INSERT INTO leads(
    id,service_type,cleaning_level,zone,requested_date,time_window,space_size,frequency,supplies_source,
    details,client_name,client_phone,client_email,status,source,created_at,updated_at,
    client_price,commission_rate,worker_earning,tracking_token,pricing_version,
    quote_confirmed,quote_confirmed_at,payment_status,payment_amount,
    preferred_provider_uid,repeat_of_lead_id,recurrence_status,next_suggested_date,recurrence_confirmation_status,
    lat,lon
  ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'pending','web',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,? ,?,?)`).bind(
    id,payload.serviceType,payload.cleaningLevel,payload.zone,payload.requestedDate,payload.timeWindow,
    payload.spaceSize,payload.frequency,payload.suppliesSource,payload.details,payload.clientName,
    payload.clientPhone,payload.clientEmail,now,now,pricing.clientPrice,pricing.commissionRate,
    pricing.workerEarning,trackingToken,pricing.pricingVersion,1,now,"not_started",pricing.clientPrice,
    preferredProviderUid||null,repeatOfLeadId||null,recurrenceStatus,nextDate||null,recurrenceConfirmationStatus,
    leadLat,leadLon
  ).run();

  const candidates=await rankCandidates(env,payload,preferredProviderUid);
  for(let i=0;i<candidates.length;i++){
    await env.DB.prepare(`INSERT OR IGNORE INTO offers(
      id,lead_id,provider_uid,rank,score,status,created_at,client_price,commission_rate,worker_earning
    ) VALUES(?,?,?,?,?,'pending',?,?,?,?)`).bind(
      crypto.randomUUID(),id,candidates[i].uid,i+1,candidates[i].score,now,
      pricing.clientPrice,pricing.commissionRate,pricing.workerEarning
    ).run();
  }
  return {id,trackingToken,matched:candidates.length,pricing,recurrenceStatus};
}

async function quoteRequest(request){
  const body=await request.json();
  const payload={
    serviceType:clean(body.serviceType,40),
    cleaningLevel:clean(body.cleaningLevel,40),
    spaceSize:clean(body.spaceSize,40),
    frequency:clean(body.frequency,40),
    suppliesSource:clean(body.suppliesSource,40),
  };
  if(!validService({...payload,zone:"x",requestedDate:"2026-01-01",timeWindow:"morning"})){
    return json(request,{error:"Completa los datos del servicio."},400);
  }
  return json(request,quote(payload));
}

async function createLead(request,env){
  const body=await request.json();
  const payload={
    serviceType:clean(body.serviceType,40),
    cleaningLevel:clean(body.cleaningLevel,40),
    zone:clean(body.zone,120),
    requestedDate:clean(body.requestedDate,20),
    timeWindow:clean(body.timeWindow,40),
    spaceSize:clean(body.spaceSize,40),
    frequency:clean(body.frequency,40),
    suppliesSource:clean(body.suppliesSource,40),
    clientName:clean(body.clientName,120),
    clientPhone:phone(body.clientPhone),
    clientEmail:clean(body.clientEmail,160).toLowerCase(),
    details:clean(body.details,700),
    lat:Number(body.lat),
    lon:Number(body.lon),
  };
  const preferredProviderUid=clean(body.preferredProviderUid,160);

  if(!isZone(payload.zone)){
    return json(request,{error:"Elige una zona válida."},400);
  }
  if(!validService(payload)||!payload.zone||!payload.requestedDate||!payload.timeWindow||!payload.clientName||payload.clientPhone.length<10){
    return json(request,{error:"Completa los datos requeridos."},400);
  }

  const pricing=quote(payload);
  if(body.quoteAccepted!==true)return json(request,{error:"Debes aceptar la cotización antes de solicitar."},400);
  if(clean(body.pricingVersion,40)!==pricing.pricingVersion||Number(body.quotedClientPrice||0)!==pricing.clientPrice){
    return json(request,{error:"La cotización cambió. Actualiza el precio antes de continuar.",pricing},409);
  }

  const created=await persistLead(env,payload,{preferredProviderUid});
  return json(request,{
    ok:true,
    id:created.id,
    folio:created.id.slice(0,8).toUpperCase(),
    trackingToken:created.trackingToken,
    matched:created.matched,
    recurrenceStatus:created.recurrenceStatus,
    ...created.pricing,
  },201);
}

/** Listado público de prestadores: solo perfiles activos y solo datos
 *  públicos (nombre, zona, tipos, rating, servicios). Nunca teléfono ni
 *  correo. Filtros: service, zone, lat/lon (distancia), limit. */
async function listProviders(request,env){
  const url=new URL(request.url);
  const service=clean(url.searchParams.get("service")||"",40);
  const zone=clean(url.searchParams.get("zone")||"",120);
  const lat=Number(url.searchParams.get("lat"));
  const lon=Number(url.searchParams.get("lon"));
  const hasCoords=validLatLon(lat,lon);
  const limit=Math.min(50,Math.max(1,Number(url.searchParams.get("limit")||20)||20));
  const rows=await env.DB.prepare(`SELECT uid,display_name,zone,service_mode,service_types,rating,completed_services,lat,lon
    FROM providers WHERE active=1 ORDER BY rating DESC, completed_services DESC LIMIT ?`).bind(limit*3).all();
  let providers=(rows.results||[]).map(p=>{
    let types=[];
    try{types=JSON.parse(p.service_types||"[]");}catch{}
    const distanceKm=hasCoords&&validLatLon(p.lat,p.lon)
      ?Math.round(haversineKm(lat,lon,Number(p.lat),Number(p.lon))*10)/10:null;
    return {
      id:p.uid,
      displayName:p.display_name||"Prestador Shinext",
      zone:p.zone||"",
      serviceMode:p.service_mode||"independent",
      serviceTypes:types,
      rating:Number(p.rating||0),
      completedServices:Number(p.completed_services||0),
      distanceKm,
      hasLocation:validLatLon(p.lat,p.lon),
    };
  });
  if(service&&["home","airbnb","office","commerce","industrial"].includes(service)){
    providers=providers.filter(p=>p.serviceTypes.includes(service)||p.serviceTypes.includes("all"));
  }
  if(zone){
    // Catálogo cerrado: una zona fuera de lista no casa con ningún perfil.
    if(!isZone(zone)){providers=[];}
    else{
      const needle=normalize(zone);
      providers=providers.filter(p=>normalize(p.zone)===needle);
    }
  }
  if(hasCoords){
    providers.sort((a,b)=>{
      const da=a.distanceKm==null?Number.MAX_SAFE_INTEGER:a.distanceKm;
      const db=b.distanceKm==null?Number.MAX_SAFE_INTEGER:b.distanceKm;
      return da-db||b.rating-a.rating;
    });
  }
  return json(request,{providers:providers.slice(0,limit),total:providers.length});
}

async function trackLead(request,env,token){
  if(!/^[a-f0-9]{64}$/i.test(token))return json(request,{error:"Seguimiento inválido."},404);
  const lead=await env.DB.prepare(`SELECT l.id,l.service_type,l.cleaning_level,l.zone,l.requested_date,l.time_window,
    l.space_size,l.frequency,l.supplies_source,l.status,l.client_price,l.payment_status,l.recurrence_status,
    l.next_suggested_date,l.recurrence_confirmation_status,l.client_confirmation_status,l.client_confirmed_at,
    l.created_at,l.updated_at,l.assigned_worker_uid AS provider_uid,l.client_provider_decision,
    p.display_name AS provider_name,p.rating AS provider_rating,
    p.completed_services AS provider_completed_services,
    (SELECT COUNT(*) FROM offers o WHERE o.lead_id=l.id AND o.status='declined_client') AS declined_count,
    CASE WHEN sr.id IS NULL THEN 0 ELSE 1 END AS rating_submitted
    FROM leads l
    LEFT JOIN providers p ON p.uid=l.assigned_worker_uid
    LEFT JOIN service_ratings sr ON sr.lead_id=l.id
    WHERE l.tracking_token=?`).bind(token).first();
  if(!lead)return json(request,{error:"No encontramos esa solicitud."},404);
  lead.statusLabel={
    pending:"Buscando prestador",
    assigned:"Prestador asignado",
    confirmed:"Servicio confirmado",
    in_progress:"Servicio en curso",
    completed:"Servicio finalizado",
    cancelled:"Solicitud cancelada",
  }[lead.status]||"Solicitud recibida";
  return json(request,lead);
}

async function submitRating(request,env,token){
  if(!/^[a-f0-9]{64}$/i.test(token))return json(request,{error:"Seguimiento inválido."},404);
  const body=await request.json();
  const rating=Number(body.rating||0);
  const comment=clean(body.comment,500);
  if(!Number.isInteger(rating)||rating<1||rating>5)return json(request,{error:"Calificación inválida."},400);
  const lead=await env.DB.prepare("SELECT id,status,assigned_worker_uid FROM leads WHERE tracking_token=?").bind(token).first();
  if(!lead)return json(request,{error:"No encontramos esa solicitud."},404);
  if(lead.status!=="completed")return json(request,{error:"Podrás calificar cuando el servicio finalice."},409);
  if(!lead.assigned_worker_uid)return json(request,{error:"No hay prestador asignado para calificar."},409);
  if(await env.DB.prepare("SELECT id FROM service_ratings WHERE lead_id=?").bind(lead.id).first()){
    return json(request,{error:"Este servicio ya fue calificado."},409);
  }
  const now=new Date().toISOString();
  await env.DB.prepare("INSERT INTO service_ratings(id,lead_id,provider_uid,rating,comment,created_at) VALUES(?,?,?,?,?,?)")
    .bind(crypto.randomUUID(),lead.id,lead.assigned_worker_uid,rating,comment,now).run();
  const aggregate=await env.DB.prepare("SELECT AVG(rating) AS avg_rating,COUNT(*) AS rating_count FROM service_ratings WHERE provider_uid=?")
    .bind(lead.assigned_worker_uid).first();
  await env.DB.prepare("UPDATE providers SET rating=?,completed_services=?,updated_at=? WHERE uid=?")
    .bind(Number(aggregate.avg_rating||0),Number(aggregate.rating_count||0),now,lead.assigned_worker_uid).run();
  return json(request,{ok:true,rating:Number(aggregate.avg_rating||rating),completedServices:Number(aggregate.rating_count||1)});
}

async function repeatService(request,env,token){
  if(!/^[a-f0-9]{64}$/i.test(token))return json(request,{error:"Seguimiento inválido."},404);
  const body=await request.json();
  const source=await env.DB.prepare(`SELECT id,service_type,cleaning_level,zone,space_size,frequency,supplies_source,
    details,client_name,client_phone,client_email,status,assigned_worker_uid,lat,lon
    FROM leads WHERE tracking_token=?`).bind(token).first();
  if(!source)return json(request,{error:"No encontramos esa solicitud."},404);
  if(source.status!=="completed")return json(request,{error:"Podrás repetir el servicio cuando haya finalizado."},409);

  const requestedDate=clean(body.requestedDate,20);
  const timeWindow=clean(body.timeWindow,40);
  if(!requestedDate||!["morning","afternoon","evening"].includes(timeWindow)){
    return json(request,{error:"Selecciona fecha y horario."},400);
  }

  const payload={
    serviceType:source.service_type,
    cleaningLevel:source.cleaning_level,
    zone:source.zone,
    requestedDate,
    timeWindow,
    spaceSize:source.space_size,
    frequency:source.frequency,
    suppliesSource:source.supplies_source,
    clientName:source.client_name,
    clientPhone:source.client_phone,
    clientEmail:source.client_email,
    details:source.details||"",
    lat:source.lat,
    lon:source.lon,
  };
  const preferredProvider=body.preferSameProvider===true?clean(source.assigned_worker_uid,160):"";
  const created=await persistLead(env,payload,{repeatOfLeadId:source.id,preferredProviderUid:preferredProvider});
  return json(request,{
    ok:true,
    id:created.id,
    folio:created.id.slice(0,8).toUpperCase(),
    trackingToken:created.trackingToken,
    matched:created.matched,
    preferredProvider:Boolean(preferredProvider),
    ...created.pricing,
  },201);
}

async function updateRecurrence(request,env,token){
  if(!/^[a-f0-9]{64}$/i.test(token))return json(request,{error:"Seguimiento inválido."},404);
  const body=await request.json();
  const next=body.status==="paused"?"paused":body.status==="active"?"active":"";
  if(!next)return json(request,{error:"Estado de recurrencia inválido."},400);
  const lead=await env.DB.prepare("SELECT id,frequency,recurrence_status FROM leads WHERE tracking_token=?").bind(token).first();
  if(!lead)return json(request,{error:"No encontramos esa solicitud."},404);
  if(lead.frequency==="once")return json(request,{error:"Este servicio no tiene recurrencia."},409);
  await env.DB.prepare("UPDATE leads SET recurrence_status=?,updated_at=? WHERE id=?")
    .bind(next,new Date().toISOString(),lead.id).run();
  return json(request,{ok:true,recurrence_status:next});
}


async function confirmNextRecurring(request,env,token){
  if(!/^[a-f0-9]{64}$/i.test(token))return json(request,{error:"Seguimiento inválido."},404);
  const source=await env.DB.prepare("SELECT id,service_type,cleaning_level,zone,requested_date,time_window,space_size,frequency,supplies_source,details,client_name,client_phone,client_email,status,assigned_worker_uid,recurrence_status,next_suggested_date,lat,lon FROM leads WHERE tracking_token=?").bind(token).first();
  if(!source)return json(request,{error:"No encontramos esa solicitud."},404);
  if(source.status!=="completed")return json(request,{error:"El servicio actual debe estar finalizado."},409);
  if(source.frequency==="once"||source.recurrence_status!=="active")return json(request,{error:"La recurrencia no está activa."},409);
  if(!source.next_suggested_date)return json(request,{error:"No hay una próxima fecha sugerida."},409);

  const payload={
    serviceType:source.service_type,
    cleaningLevel:source.cleaning_level,
    zone:source.zone,
    requestedDate:source.next_suggested_date,
    timeWindow:source.time_window,
    spaceSize:source.space_size,
    frequency:source.frequency,
    suppliesSource:source.supplies_source,
    clientName:source.client_name,
    clientPhone:source.client_phone,
    clientEmail:source.client_email,
    details:source.details||"",
    lat:source.lat,
    lon:source.lon,
  };
  const preferredProvider=clean(source.assigned_worker_uid,160);
  const created=await persistLead(env,payload,{repeatOfLeadId:source.id,preferredProviderUid:preferredProvider});
  await env.DB.prepare("UPDATE leads SET recurrence_confirmation_status='confirmed',updated_at=? WHERE id=?")
    .bind(new Date().toISOString(),source.id).run();
  return json(request,{
    ok:true,
    id:created.id,
    folio:created.id.slice(0,8).toUpperCase(),
    trackingToken:created.trackingToken,
    requestedDate:payload.requestedDate,
    matched:created.matched,
    ...created.pricing,
  },201);
}

async function skipNextRecurring(request,env,token){
  if(!/^[a-f0-9]{64}$/i.test(token))return json(request,{error:"Seguimiento inválido."},404);
  const source=await env.DB.prepare("SELECT id,frequency,recurrence_status,next_suggested_date FROM leads WHERE tracking_token=?").bind(token).first();
  if(!source)return json(request,{error:"No encontramos esa solicitud."},404);
  if(source.frequency==="once"||source.recurrence_status!=="active")return json(request,{error:"La recurrencia no está activa."},409);
  const nextDate=nextSuggestedDate(source.next_suggested_date,source.frequency);
  if(!nextDate)return json(request,{error:"No pudimos calcular la siguiente fecha."},409);
  await env.DB.prepare("UPDATE leads SET next_suggested_date=?,recurrence_confirmation_status='skipped',updated_at=? WHERE id=?")
    .bind(nextDate,new Date().toISOString(),source.id).run();
  return json(request,{ok:true,next_suggested_date:nextDate});
}


async function confirmUpcomingService(request,env,token){
  if(!/^[a-f0-9]{64}$/i.test(token))return json(request,{error:"Seguimiento inválido."},404);
  const lead=await env.DB.prepare("SELECT id,status,requested_date FROM leads WHERE tracking_token=?").bind(token).first();
  if(!lead)return json(request,{error:"No encontramos esa solicitud."},404);
  if(!["assigned","confirmed"].includes(lead.status))return json(request,{error:"Este servicio todavía no puede confirmarse."},409);
  const now=new Date().toISOString();
  await env.DB.prepare("UPDATE leads SET client_confirmation_status='confirmed',client_confirmed_at=?,status='confirmed',updated_at=? WHERE id=?")
    .bind(now,now,lead.id).run();
  return json(request,{ok:true,client_confirmation_status:"confirmed"});
}

async function requestServiceReschedule(request,env,token){
  if(!/^[a-f0-9]{64}$/i.test(token))return json(request,{error:"Seguimiento inválido."},404);
  const lead=await env.DB.prepare("SELECT id,status FROM leads WHERE tracking_token=?").bind(token).first();
  if(!lead)return json(request,{error:"No encontramos esa solicitud."},404);
  if(["completed","cancelled"].includes(lead.status))return json(request,{error:"Este servicio ya no puede modificarse."},409);
  const now=new Date().toISOString();
  await env.DB.prepare("UPDATE leads SET client_confirmation_status='needs_reschedule',updated_at=? WHERE id=?")
    .bind(now,lead.id).run();
  return json(request,{ok:true,client_confirmation_status:"needs_reschedule"});
}

/** El cliente acepta al prestador asignado: queda registrado y, si la
 *  solicitud seguía en "assigned", pasa a "confirmed" (igual que la
 *  confirmación de servicio existente). */
async function acceptProvider(request,env,token){
  if(!/^[a-f0-9]{64}$/i.test(token))return json(request,{error:"Seguimiento inválido."},404);
  const lead=await env.DB.prepare("SELECT id,status,assigned_worker_uid FROM leads WHERE tracking_token=?").bind(token).first();
  if(!lead)return json(request,{error:"No encontramos esa solicitud."},404);
  if(!lead.assigned_worker_uid)return json(request,{error:"Aún no hay prestador asignado."},409);
  if(!["assigned","confirmed"].includes(lead.status))return json(request,{error:"Este servicio ya no permite aceptar al prestador."},409);
  const now=new Date().toISOString();
  await env.DB.prepare("UPDATE leads SET client_provider_decision='accepted',client_confirmation_status='confirmed',client_confirmed_at=?,status='confirmed',updated_at=? WHERE id=?")
    .bind(now,now,lead.id).run();
  return json(request,{ok:true,client_provider_decision:"accepted",status:"confirmed"});
}

/** El cliente descarta al prestador asignado: se libera la asignación, la
 *  oferta queda marcada como descartada por el cliente y se re-evalúan los
 *  demás candidatos (las ofertas "covered" vuelven a "pending" para que el
 *  siguiente prestador pueda aceptar). Si no queda nadie, la solicitud
 *  queda en "pending" con needs_operations para que Operaciones la tome. */
async function declineProvider(request,env,token){
  if(!/^[a-f0-9]{64}$/i.test(token))return json(request,{error:"Seguimiento inválido."},404);
  const lead=await env.DB.prepare(`SELECT id,service_type,cleaning_level,zone,requested_date,time_window,space_size,
    frequency,supplies_source,details,client_name,client_phone,client_email,status,assigned_worker_uid,lat,lon
    FROM leads WHERE tracking_token=?`).bind(token).first();
  if(!lead)return json(request,{error:"No encontramos esa solicitud."},404);
  if(!lead.assigned_worker_uid)return json(request,{error:"Aún no hay prestador asignado para descartar."},409);
  if(!["assigned","confirmed"].includes(lead.status))return json(request,{error:"Este servicio ya no permite descartar al prestador."},409);
  const now=new Date().toISOString();
  const declinedUid=lead.assigned_worker_uid;
  await env.DB.prepare("UPDATE offers SET status='declined_client',responded_at=? WHERE lead_id=? AND provider_uid=?")
    .bind(now,lead.id,declinedUid).run();
  await env.DB.prepare(`UPDATE leads SET status='pending',assigned_worker_uid=NULL,
    client_provider_decision='declined',client_confirmation_status='pending',client_confirmed_at=NULL,updated_at=? WHERE id=?`)
    .bind(now,lead.id).run();
  const payload={
    serviceType:lead.service_type,cleaningLevel:lead.cleaning_level,zone:lead.zone,
    requestedDate:lead.requested_date,timeWindow:lead.time_window,spaceSize:lead.space_size,
    frequency:lead.frequency,suppliesSource:lead.supplies_source,lat:lead.lat,lon:lead.lon,
  };
  const candidates=(await rankCandidates(env,payload)).filter(c=>c.uid!==declinedUid);
  let matched=0;
  for(let i=0;i<candidates.length;i++){
    const existing=await env.DB.prepare("SELECT id,status FROM offers WHERE lead_id=? AND provider_uid=?")
      .bind(lead.id,candidates[i].uid).first();
    if(existing){
      if(existing.status==="covered"){
        await env.DB.prepare("UPDATE offers SET status='pending',rank=?,score=?,responded_at=NULL WHERE id=?")
          .bind(i+1,candidates[i].score,existing.id).run();
        matched++;
      }
    }else{
      await env.DB.prepare(`INSERT INTO offers(id,lead_id,provider_uid,rank,score,status,created_at,client_price,commission_rate,worker_earning)
        VALUES(?,?,?,?,?,'pending',?,?,?,?)`).bind(
        crypto.randomUUID(),lead.id,candidates[i].uid,i+1,candidates[i].score,now,
        null,null,null).run();
      matched++;
    }
  }
  return json(request,{
    ok:true,
    client_provider_decision:"declined",
    status:"pending",
    matched,
    needsOperations:matched===0,
    message:matched>0
      ?"Prestador descartado. Estamos buscando otro prestador disponible."
      :"Prestador descartado. No hay otro prestador disponible por ahora; Operaciones Shinext te contactará.",
  });
}

// Contenido gestionado público (migración fuera de Firebase, fase 2):
// banners y videos del blog que el CRM administra en D1. Solo salen
// registros activos, públicos y dentro de vigencia, sin campos internos
// (created_by, fechas de auditoría). Respuesta cacheable: el contenido
// cambia poco y la home conserva su fallback local si esto falla.
function publicJson(request,body){
  return new Response(JSON.stringify(body),{status:200,headers:{
    ...cors(request),
    "Cache-Control":"public, max-age=60, s-maxage=300",
  }});
}

async function listPublicBanners(request,env){
  const url=new URL(request.url);
  const placement=clean(url.searchParams.get("placement")||"",40);
  const now=new Date().toISOString();
  const rows=await env.DB.prepare(`SELECT id,type,placement,title,text,cta,href,image,audience,device,priority,start_at,end_at
    FROM banner_campaigns
    WHERE active=1 AND public=1
      AND (start_at IS NULL OR start_at<=?)
      AND (end_at IS NULL OR end_at>=?)
      ${placement?"AND placement=?":""}
    ORDER BY priority DESC, created_at DESC LIMIT 50`)
    .bind(...(placement?[now,now,placement]:[now,now])).all();
  const banners=(rows.results||[]).map(b=>({
    id:b.id,type:b.type,placement:b.placement,title:b.title,text:b.text,
    cta:b.cta,href:b.href,image:b.image||null,audience:b.audience,
    device:b.device,priority:Number(b.priority||0),active:true,
    startAt:b.start_at||null,endAt:b.end_at||null,
  }));
  return publicJson(request,{banners});
}

async function listPublicMedia(request,env){
  const url=new URL(request.url);
  const slug=clean(url.searchParams.get("slug")||"",160).toLowerCase();
  if(!slug)return publicJson(request,{media:[]});
  const rows=await env.DB.prepare(`SELECT id,article_slug,provider,title,description,canonical_url,embed_url,thumbnail_url,published_at,priority
    FROM media_embeds
    WHERE active=1 AND public=1 AND article_slug=?
    ORDER BY priority ASC, created_at ASC LIMIT 10`).bind(slug).all();
  const media=(rows.results||[]).map(m=>({
    id:m.id,articleSlug:m.article_slug,provider:m.provider,title:m.title,
    description:m.description,canonicalUrl:m.canonical_url,embedUrl:m.embed_url,
    thumbnailUrl:m.thumbnail_url||null,publishedAt:m.published_at||null,
    priority:Number(m.priority||0),active:true,
  }));
  return publicJson(request,{media});
}

// --- Reclutamiento público (migración fuera de Firebase, fase 3) ---
// POST /applications (multipart): reemplaza la escritura anónima en
// Firestore + Storage. Vive en dispatch porque es el Worker de entrada
// pública (leads, prestadores); la revisión y Aprobar viven en
// shinext-admin. Documentos a R2 privado (binding FILES, bucket
// shinext-files) con clave no adivinable; nunca URL pública.
const APPLICATION_EXPERIENCE=["none","under_1_year","1_3_years","over_3_years"];
const APPLICATION_AVAILABILITY=["weekdays","weekends","both","variable"];
const DOCUMENT_TYPES={
  identity:{field:"identityDocument",label:"identificación oficial",required:true},
  address:{field:"addressDocument",label:"comprobante de domicilio",required:true},
  studies:{field:"studiesDocument",label:"comprobante de estudios",required:false},
};
const MAX_DOCUMENT_BYTES=10*1024*1024;

function applicationFail(status,message){throw Object.assign(new Error(message),{status});}

// Tipo real por firma de bytes, no solo por el MIME declarado.
function sniffDocumentType(bytes){
  if(bytes.length>=4&&bytes[0]===0x25&&bytes[1]===0x50&&bytes[2]===0x44&&bytes[3]===0x46)return "application/pdf";
  if(bytes.length>=3&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff)return "image/jpeg";
  if(bytes.length>=8&&bytes[0]===0x89&&bytes[1]===0x50&&bytes[2]===0x4e&&bytes[3]===0x47)return "image/png";
  return null;
}

async function applicationAttempt(env,key,limit,windowMs){
  const now=Date.now();
  const row=await env.DB.prepare("SELECT window_start,count FROM auth_attempts WHERE key=?").bind(key).first();
  if(row&&now-Date.parse(row.window_start)<windowMs){
    if(Number(row.count)>=limit)return false;
    await env.DB.prepare("UPDATE auth_attempts SET count=count+1 WHERE key=?").bind(key).run();
    return true;
  }
  await env.DB.prepare(`INSERT INTO auth_attempts(key,window_start,count) VALUES(?,?,1)
    ON CONFLICT(key) DO UPDATE SET window_start=excluded.window_start,count=1`)
    .bind(key,new Date(now).toISOString()).run();
  return true;
}

async function createApplication(request,env){
  if(!env.FILES){
    return json(request,{error:"La carga de documentos estará disponible muy pronto. Inténtalo más tarde."},503);
  }
  const contentLength=Number(request.headers.get("Content-Length")||0);
  if(contentLength>34*1024*1024){
    return json(request,{error:"Los archivos son demasiado grandes. Cada documento debe pesar máximo 10 MB."},413);
  }
  let form;
  try{form=await request.formData();}
  catch{return json(request,{error:"No pudimos leer tu solicitud. Revisa los datos e inténtalo de nuevo."},400);}

  const fullName=clean(form.get("fullName"),120);
  const email=clean(form.get("email"),160).toLowerCase();
  const phoneDigits=phone(form.get("phone"));
  const zone=clean(form.get("zone"),120);
  const experience=clean(form.get("experience"),40);
  const availability=clean(form.get("availability"),40);
  const serviceMode=form.get("serviceMode")==="shinext_partner"?"shinext_partner":"independent";
  const consent=String(form.get("consent")||"");
  const latRaw=form.get("lat"),lonRaw=form.get("lon");
  const hasCoords=latRaw!==null&&latRaw!==""&&lonRaw!==null&&lonRaw!=="";
  const lat=hasCoords&&validLatLon(latRaw,lonRaw)?Number(latRaw):null;
  const lon=hasCoords&&validLatLon(latRaw,lonRaw)?Number(lonRaw):null;

  if(fullName.length<3)return json(request,{error:"Escribe tu nombre completo."},400);
  if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))return json(request,{error:"Escribe un correo válido."},400);
  if(phoneDigits.length<10)return json(request,{error:"Escribe un teléfono válido de 10 dígitos."},400);
  if(!isZone(zone))return json(request,{error:"Elige una zona válida."},400);
  if(!APPLICATION_EXPERIENCE.includes(experience))return json(request,{error:"Elige tu experiencia en limpieza."},400);
  if(!APPLICATION_AVAILABILITY.includes(availability))return json(request,{error:"Elige tu disponibilidad principal."},400);
  if(!["on","true","1"].includes(consent))return json(request,{error:"Confirma que la información es correcta para enviar tu solicitud."},400);

  // Anti-spam: 5 solicitudes por IP y 3 por correo al día.
  const ip=request.headers.get("CF-Connecting-IP")||"sin-ip";
  const dayMs=24*60*60*1000;
  if(!(await applicationAttempt(env,`application:ip:${ip}`,5,dayMs))||
     !(await applicationAttempt(env,`application:email:${email}`,3,dayMs))){
    return json(request,{error:"Ya recibimos solicitudes recientes desde aquí. Espera un poco e inténtalo de nuevo."},429);
  }

  const existing=await env.DB.prepare(
    "SELECT id,status FROM worker_applications WHERE email=? AND status!='rejected' ORDER BY created_at DESC LIMIT 1")
    .bind(email).first();
  if(existing){
    return json(request,{error:existing.status==="approved"
      ?"Ese correo ya tiene una cuenta de prestador en Shinext. Entra al portal con tu contraseña."
      :"Ya recibimos una solicitud con ese correo y está en revisión. No necesitas enviarla de nuevo."},409);
  }

  const id=crypto.randomUUID();
  const documents={};
  const uploadedKeys=[];
  try{
    for(const [type,config] of Object.entries(DOCUMENT_TYPES)){
      const file=form.get(config.field);
      const hasFile=file&&typeof file==="object"&&typeof file.arrayBuffer==="function"&&file.size>0;
      if(!hasFile){
        if(config.required)applicationFail(400,`Falta tu ${config.label}.`);
        documents[type]=null;
        continue;
      }
      if(file.size>MAX_DOCUMENT_BYTES){
        applicationFail(400,`Tu ${config.label} pesa más de 10 MB. Sube un archivo más ligero.`);
      }
      const bytes=new Uint8Array(await file.arrayBuffer());
      const contentType=sniffDocumentType(bytes);
      if(!contentType){
        applicationFail(400,`Tu ${config.label} debe ser PDF, JPG o PNG.`);
      }
      const safeName=String(file.name||"documento").replace(/[^a-zA-Z0-9._-]/g,"_").slice(-80);
      const key=`worker-applications/${id}/${type}/${crypto.randomUUID()}-${safeName}`;
      await env.FILES.put(key,bytes,{httpMetadata:{contentType}});
      uploadedKeys.push(key);
      documents[type]={key,name:String(file.name||"documento").slice(0,160),contentType,size:file.size};
    }
  }catch(error){
    for(const key of uploadedKeys)await env.FILES.delete(key).catch(()=>{});
    if(error?.status)return json(request,{error:error.message},error.status);
    throw error;
  }

  const now=new Date().toISOString();
  await env.DB.prepare(`INSERT INTO worker_applications
    (id,full_name,email,phone,zone,experience,availability,service_mode,has_own_supplies,
     status,documents_pending,documents,lat,lon,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,'received',0,?,?,?,?,?)`)
    .bind(id,fullName,email,phoneDigits,zone,experience,availability,serviceMode,
      serviceMode==="independent"?1:0,JSON.stringify(documents),lat,lon,now,now).run();
  return json(request,{ok:true,id},201);
}

export default {
  async fetch(request,env){
    if(request.method==="OPTIONS")return new Response(null,{status:204,headers:cors(request)});
    const url=new URL(request.url);
    try{
      if(request.method==="GET"&&url.pathname==="/health")return json(request,{ok:true,service:"shinext-dispatch"});
      if(request.method==="GET"&&url.pathname==="/banners")return listPublicBanners(request,env);
      if(request.method==="GET"&&url.pathname==="/media")return listPublicMedia(request,env);
      if(request.method==="GET"&&url.pathname==="/providers")return listProviders(request,env);
      if(request.method==="POST"&&url.pathname==="/quote")return quoteRequest(request);
      if(request.method==="POST"&&url.pathname==="/leads")return createLead(request,env);
      if(request.method==="POST"&&url.pathname==="/applications")return createApplication(request,env);
      const ratingMatch=url.pathname.match(/^\/track\/([a-f0-9]{64})\/rating$/i);
      if(request.method==="POST"&&ratingMatch)return submitRating(request,env,ratingMatch[1]);
      const repeatMatch=url.pathname.match(/^\/track\/([a-f0-9]{64})\/repeat$/i);
      if(request.method==="POST"&&repeatMatch)return repeatService(request,env,repeatMatch[1]);
      const confirmServiceMatch=url.pathname.match(/^\/track\/([a-f0-9]{64})\/confirm-service$/i);
      if(request.method==="POST"&&confirmServiceMatch)return confirmUpcomingService(request,env,confirmServiceMatch[1]);
      const rescheduleMatch=url.pathname.match(/^\/track\/([a-f0-9]{64})\/needs-reschedule$/i);
      if(request.method==="POST"&&rescheduleMatch)return requestServiceReschedule(request,env,rescheduleMatch[1]);
      const confirmNextMatch=url.pathname.match(/^\/track\/([a-f0-9]{64})\/confirm-next$/i);
      if(request.method==="POST"&&confirmNextMatch)return confirmNextRecurring(request,env,confirmNextMatch[1]);
      const skipNextMatch=url.pathname.match(/^\/track\/([a-f0-9]{64})\/skip-next$/i);
      if(request.method==="POST"&&skipNextMatch)return skipNextRecurring(request,env,skipNextMatch[1]);
      const recurrenceMatch=url.pathname.match(/^\/track\/([a-f0-9]{64})\/recurrence$/i);
      if(request.method==="POST"&&recurrenceMatch)return updateRecurrence(request,env,recurrenceMatch[1]);
      const acceptMatch=url.pathname.match(/^\/track\/([a-f0-9]{64})\/accept-provider$/i);
      if(request.method==="POST"&&acceptMatch)return acceptProvider(request,env,acceptMatch[1]);
      const declineMatch=url.pathname.match(/^\/track\/([a-f0-9]{64})\/decline-provider$/i);
      if(request.method==="POST"&&declineMatch)return declineProvider(request,env,declineMatch[1]);
      const trackMatch=url.pathname.match(/^\/track\/([a-f0-9]{64})$/i);
      if(request.method==="GET"&&trackMatch)return trackLead(request,env,trackMatch[1]);
      return json(request,{error:"Not found"},404);
    }catch(error){
      console.error(error);
      return json(request,{error:"No se pudo completar la operación."},500);
    }
  }
};
