import express from 'express';
import next from 'next';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Server } from 'socket.io';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { add, list, one, patch, remove } from './store.mjs';
import { actor, authRoutes, protect } from './auth.mjs';
import { caps, domains, LiveProviderError, requireLive, extract, inDomain, reply, safeUrl, score, verify, checkDisputeSource } from './agents.mjs';
import { judgeDebate, speakDebate, verdictDebate } from './debate.mjs';
import { learningOpening, learningRequest, teach } from './learning.mjs';
import { debateSpeech, friendDebateSide, friendDebateSpeaker, invitedDebaters } from '../shared/debate.mjs';

const port=Number(process.env.PORT || 3000);
const app=express();
const server=createServer(app);
const trusted = request => {
  const origin=request.headers.origin;
  if (!origin) return !['cross-site','same-site'].includes(request.headers['sec-fetch-site']);
  try {
    const expected=process.env.APP_URL ? new URL(process.env.APP_URL).origin : 'http://' + request.headers.host;
    return new URL(origin).origin===expected;
  } catch {return false;}
};
const io=new Server(server,{allowRequest:(req,callback)=>callback(null,trusted(req)),maxHttpBufferSize:16000});
const dev=!process.argv.includes('--production');
const version=next({dev,port,hostname:'localhost'});
await version.prepare();
app.disable('x-powered-by');
app.use('/api',express.json({limit:'96kb'}), (req,res,next)=>{
  if (req.method!=='GET' && !trusted(req)) return res.status(403).json({error:'Request origin rejected.'});
  if (req.method!=='GET' && !req.is('application/json') && req.path!=='/voice') return res.status(415).json({error:'Send JSON.'});
  res.setHeader('Cache-Control','no-store');next();
});
app.use('/api',rateLimit({windowMs:60000,limit:160,standardHeaders:'draft-8',legacyHeaders:false}));
authRoutes(app);
app.get('/api/health',(_req,res)=>res.json({...caps,persistence:process.env.MONGO_URL?'MongoDB':'Local file storage',whisper:!!process.env.OPENAI_API_KEY}));
app.get('/api/benchmark',async(_req,res)=>{
  try {res.type('json').send(await readFile('ml/results/benchmark.json','utf8'));}
  catch {res.json({status:'not_run',models:[]});}
});
app.use('/api',protect);
const mode=z.enum(['learning','debate','gd']);
const startSchema=z.object({domain:z.enum([...domains,'Other']),mode,topic:z.string().trim().min(4).max(180),side:z.enum(['For','Against']).default('For'),aiEnabled:z.boolean().default(true),numPoints:z.number().int().min(1).max(10).optional(),friendId:z.uuid().optional(),teammateId:z.uuid().optional(),secondOpponentId:z.uuid().optional(),maxParticipants:z.number().int().min(2).max(20).default(8),forLimit:z.number().int().min(1).max(20).default(4),againstLimit:z.number().int().min(1).max(20).default(4)});
const metricsSchema=z.object({
  seconds:z.number().min(0).max(600).optional(),pauses:z.number().min(0).max(600).optional(),
  volumeDeviation:z.number().min(0).max(1).optional(),eye:z.number().min(0).max(1).optional(),
  posture:z.number().min(0).max(1).optional(),gestures:z.number().min(0).max(1).optional(),
  faceStability:z.number().min(0).max(1).optional(),yaw:z.number().min(-180).max(180).optional(),
  expression:z.number().min(0).max(1).optional(),
  modulation:z.number().min(0).max(1).optional(),headMovement:z.number().min(0).max(1).optional(),
}).strict();
const turnSchema=z.object({text:z.string().trim().min(1).max(2500),metrics:metricsSchema.optional(),secondsIdle:z.number().min(0).max(3600).optional()});
const pairFor=(a,b)=>[a,b].sort().join(':');
const userEvent=(id,event,data)=>io.to('user:'+id).emit(event,data);
const roomEvent=(id,event,data)=>io.to('session:'+id).emit(event,data);
const busy=new Map();
const presence=new Map();
const joinQueues=new Map();
function presenceChanged(){ io.emit('directory:changed'); }
const sessionFor=(id,uid)=>one('sessions',{_id:id,userId:uid});
const isRoomMember=(id,uid)=>one('sessionParticipants',{sessionId:id,userId:uid});
async function roomFor(id,uid) {
  const owned=await sessionFor(id,uid);
  if (owned) return owned;
  if (await isRoomMember(id,uid)) return one('sessions',{_id:id});
  return null;
}
const latestRows=async(name,id)=> (await list(name,{sessionId:id})).reverse();
function isLive(uid,id) {return [...(presence.get(uid)?.values() || [])].includes(id);}
async function roomMembers(id) {
  const session=await one('sessions',{_id:id});
  const ids=new Set();
  for (const [uid,sockets] of presence) if ([...sockets.values()].includes(id)) ids.add(uid);
  const members=await Promise.all([...ids].map(async userId=>{
    const user=await one('users',{_id:userId});
    const participant=userId===session?.userId?null:await isRoomMember(id,userId);
    return user&&{userId,name:user.name,avatar:user.avatar || '',host:userId===session?.userId,side:participant?.side || (userId===session?.userId?session.side:null)};
  }));
  return members.filter(Boolean);
}
async function withJoinLock(id,work) {
  const previous=joinQueues.get(id) || Promise.resolve();
  let release;
  const current=new Promise(resolve=>{release=resolve;});
  const tail=previous.then(()=>current);
  joinQueues.set(id,tail);
  await previous;
  try {return await work();}
  finally {release();if(joinQueues.get(id)===tail)joinQueues.delete(id);}
}
const structuredDebate=session=>session?.mode==='debate'&&Number.isInteger(session.numPoints)&&(session.aiEnabled!==false||Boolean(session.friendId));
const numberedTurns=async id=>(await latestRows('turns',id)).filter(turn=>turn.speechNumber).sort((a,b)=>a.speechNumber-b.speechNumber);
const recentChecks=new Map();

async function checkSessionClaim(session,claim) {
  const key=JSON.stringify([session._id,session.domain,claim.trim()]);
  let entry=recentChecks.get(key);
  if(!entry||entry.expires<=Date.now()){
    if(recentChecks.size>=250)recentChecks.delete(recentChecks.keys().next().value);
    entry={expires:Date.now()+120000,pending:verify(claim,session.domain)};
    recentChecks.set(key,entry);
  }
  try {
    const result=await entry.pending;
    if(result.verdict==='unverifiable'&&recentChecks.get(key)===entry)recentChecks.delete(key);
    return result;
  } catch(error){
    if(recentChecks.get(key)===entry)recentChecks.delete(key);
    throw error;
  }
}

async function auditSpeech(session,turn) {
  if (turn.factsChecked) return;
  const existing=await list('facts',{turnId:turn._id});
  const claims=(await extract(turn.text,{debate:true})).filter(claim=>!existing.some(fact=>fact.claim===claim));
  for(let offset=0;offset<claims.length;offset+=3){
    await Promise.all(claims.slice(offset,offset+3).map(async claim=>{
      const checked=await checkSessionClaim(session,claim);
      const fact=await add('facts',{...checked,claimId:randomUUID(),sessionId:session._id,turnId:turn._id,speechNumber:turn.speechNumber});
      if(!session.friendId)roomEvent(session._id,'fact:result',fact);
    }));
  }
  await patch('turns',{_id:turn._id},{factsChecked:true});
}

const debateReviews=new Map();

function reviewDebate(id) {
  if (debateReviews.has(id)) {
    debateReviews.get(id).refresh=true;
    return;
  }
  const job={refresh:false};
  debateReviews.set(id,job);
  const review=async()=>{
    do {
      job.refresh=false;
      const session=await one('sessions',{_id:id});
      const turns=await numberedTurns(id);
      const scores=await latestRows('scores',id);
      for (const turn of turns) {
        if(turn.role!=='user')continue;
        try {
          await auditSpeech(session,turn);
          if (scores.some(row=>row.turnId===turn._id)) continue;
          const judging=await judgeDebate({...session,side:turn.side,judgeUserId:turn.userId},debateSpeech(turn.speechNumber,session.numPoints),
            turns.filter(row=>row.speechNumber<=turn.speechNumber),turn,await latestRows('facts',id));
          const result=await add('scores',{...judging,sessionId:id,turnId:turn._id});
          scores.push(result);
          if(!session.friendId)roomEvent(id,'score:result',result);
        } catch {
          roomEvent(id,'session:review-error',{sessionId:id});
        }
      }
      if (session.status==='complete'&&!session.friendId&&!session.debateVerdict&&!job.refresh) {
        const debateVerdict=await verdictDebate(session,turns,await latestRows('facts',id),scores);
        roomEvent(id,'session:state',await patch('sessions',{_id:id},{debateVerdict}));
      }
    } while(job.refresh);
  };
  void review().catch(error=>{
    roomEvent(id,'session:review-error',{sessionId:id});
  }).finally(()=>{
    debateReviews.delete(id);
    roomEvent(id,'session:reviewed',{sessionId:id});
  });
}

function runDebate(session) {
  const id=session._id;
  const job={interruptible:false};
  busy.set(id,job);
  const run=async()=>{
    const turns=await numberedTurns(id);
    let next=debateSpeech(turns.length+1,session.numPoints);
    while (session.status==='active'&&!session.friendId&&next&&next.side!==session.side) {
      const {text,generated}=await speakDebate(session,next,turns,await latestRows('facts',id));
      const turn=await add('turns',{sessionId:id,role:'ai',speaker:'AI opponent',side:next.side,
        text,speechNumber:next.number,round:next.number-1,generated});
      turns.push(turn);
      roomEvent(id,'turn:reply',turn);
      next=debateSpeech(turns.length+1,session.numPoints);
    }
    const complete=session.status==='complete'||!next;
    const updated=await patch('sessions',{_id:id},{round:turns.length,status:complete?'complete':'active'});
    roomEvent(id,'session:state',updated);
    if (complete) presenceChanged();
  };
  void run().catch(error=>{
    roomEvent(id,'session:error',{sessionId:id,error:error instanceof LiveProviderError?error.message:'The AI speech could not finish. Continue debate to retry.'});
  }).finally(()=>{
    if (busy.get(id)===job) busy.delete(id);
    reviewDebate(id);
    roomEvent(id,'session:idle',{sessionId:id});
  });
}

async function queueTurn(session,input,finish=false,requesterId=null){
  const tutoring=session.mode==='learning';
  if(!tutoring)requireLive();
  const tutorRequest=tutoring?learningRequest(input.text,finish):null;
  const id=session._id;
  const prior=busy.get(id);
  if (prior && (session.mode!=='gd' || finish || !prior.interruptible)) return null;
  if (prior) prior.interrupted=true;
  const job={interrupted:false,interruptible:session.mode==='gd'&&!finish};
  busy.set(id,job);
  try {
    const previous=await latestRows('turns',id);
    const repeated=previous.slice(-8).some(t=>t.role==='user' && t.text.toLowerCase()===input.text.toLowerCase());
    const participant=requesterId?await one('users',{_id:requesterId}):null;
    const membership=requesterId&&requesterId!==session.userId?await isRoomMember(id,requesterId):null;
    const userSide=session.mode==='debate'?(membership?.side || session.side):null;
    const userTurn=finish?null:await add('turns',{sessionId:id,role:'user',userId:requesterId,speaker:participant?.name || 'You',text:input.text,round:session.round,...(userSide?{side:userSide}:{})});
    if(userTurn)roomEvent(id,'turn:user',userTurn);
    if (userTurn && requesterId===session.userId && session.draftBackup) await patch('sessions',{_id:id},{draftBackup:''});
    const schedule=async()=>{
      const factsTask=(async()=>{
        if (!userTurn || (tutoring&&tutorRequest!=='continue')) return [];
        const claims=await extract(input.text,{debate:session.mode==='debate'});
        return Promise.all(claims.map(async(claim)=>{
          const data=await verify(claim,session.domain);
          const fact=await add('facts',{...data,turnId:userTurn._id,sessionId:id});
          roomEvent(id,'fact:result',fact);
          if (fact.verdict==='false' && session.mode==='gd') roomEvent(id,'session:offer',{sessionId:id,concept:claim,claimId:fact.claimId});
          return fact;
        }));
      })();
      const scoreTask=factsTask.then(async facts=>{
        if (!userTurn || (tutoring&&tutorRequest!=='continue')) return;
        const result=await add('scores',{...await score(input.text,facts,input.metrics),sessionId:id,turnId:userTurn._id});
        roomEvent(id,'score:result',result);
      });
      const replyTask=(async()=>{
        if(tutoring){
          const result=await teach(session,input.text,previous,factsTask,tutorRequest);
          const turn=await add('turns',{sessionId:id,role:'ai',speaker:'ThinkArena Coach',text:result.text,round:session.round,generated:true});
          roomEvent(id,'turn:reply',turn);
          const updated=await patch('sessions',{_id:id},{
            learningState:result.state,round:session.round+1,...(result.complete?{status:'complete'}:{}),
          });
          roomEvent(id,'session:state',updated);
          if(result.complete)presenceChanged();
          return;
        }
        if(session.mode==='debate' && session.aiEnabled===false){
          const updated=await patch('sessions',{_id:id},{round:session.round+1});
          roomEvent(id,'session:state',updated);
          return;
        }
        if (session.mode==='gd' && (repeated || /\bi (?:don.t|do not) know\b|^no idea$/i.test(input.text) || (input.secondsIdle || 0)>=22)) roomEvent(id,'session:offer',{sessionId:id,concept:session.topic});
        const generated=await reply({...session,side:userSide || session.side},input.text,previous.slice(-12).map(t=>({speaker:t.speaker,text:t.text})),finish);
        for (const value of generated.replies) {
          if (job.interrupted) break;
          const bot=await add('turns',{sessionId:id,role:'ai',...value,round:session.round,grounding:'live retrieval',generated:true});
          roomEvent(id,'turn:reply',bot);
          if (session.mode==='gd') await new Promise(resolve=>setTimeout(resolve,900));
        }
        if (!job.interrupted) {
          const updates={policy:generated.learning,round:session.round+1};
          if (finish || (session.mode==='debate' && !session.publicStatus && updates.round>=3)) updates.status='complete';
          const updated=await patch('sessions',{_id:id},updates);
          roomEvent(id,'session:state',updated);
          if (updated.status==='complete') presenceChanged();
        }
      })();
      const outcomes=await Promise.allSettled([scoreTask,replyTask]);
      const failure = [outcomes[1],outcomes[0]].find(outcome=>outcome.status==='rejected');
      if (failure && !job.interrupted) {
        const error = failure.reason instanceof LiveProviderError ? failure.reason.message : 'A turn task failed.';
        roomEvent(id,'session:error',{sessionId:id,error});
      }
    };
    void schedule().finally(()=>{if(busy.get(id)===job){busy.delete(id);roomEvent(id,'session:idle',{sessionId:id});}});
    return userTurn || {finishing:true};
  } catch (error) {if(busy.get(id)===job) busy.delete(id);throw error;}
}
async function debateInvitations(uid,filter={}) {
  const rows=await Promise.all(['friendId','teammateId','secondOpponentId'].map(field=>list('sessions',{...filter,[field]:uid},100)));
  return rows.flat();
}

app.get('/api/sessions',async(req,res)=>{
  const [owned,invited]=await Promise.all([list('sessions',{userId:req.uid},100),debateInvitations(req.uid)]);
  res.json([...owned,...invited].sort((a,b)=>b.at-a.at).slice(0,100));
});
app.post('/api/sessions',async(req,res)=>{
  const input=startSchema.parse(req.body);
  if((input.teammateId||input.secondOpponentId)&&(!input.friendId||!input.teammateId||!input.secondOpponentId))
    return res.status(400).json({error:'A 2v2 needs one teammate and two opponents.'});
  if(input.friendId){
    const invited=invitedDebaters(input);
    if(input.mode!=='debate'||invited.includes(req.uid)||new Set(invited).size!==invited.length)
      return res.status(400).json({error:'Choose a different friend for each slot.'});
    const connections=await Promise.all(invited.map(friend=>conversation(req.uid,friend)));
    if(connections.some(connection=>!connection))return res.status(400).json({error:'Invite accepted friends only.'});
    Object.assign(input,{aiEnabled:false,numPoints:input.numPoints ?? 3});
  }
  const structured=structuredDebate(input);
  if (input.numPoints!==undefined&&!structured) return res.status(400).json({error:'Argument count is only available for structured AI debates.'});
  if(structured){
    const sideSize=input.teammateId?2:1;
    Object.assign(input,{maxParticipants:sideSize*2,forLimit:sideSize,againstLimit:sideSize});
  }
  if(input.mode==='debate' && input.maxParticipants>input.forLimit+input.againstLimit) return res.status(400).json({error:'The For and Against limits must add up to at least the total participant limit.'});
  if(input.mode==='debate' && ((input.side==='For'&&input.forLimit<1)||(input.side==='Against'&&input.againstLimit<1))) return res.status(400).json({error:'The host needs a place on their selected side.'});
  if (input.domain==='Other'&&!structured) return res.status(422).json({error:'Other topics are available in structured AI debates.'});
  if (input.domain==='Other') requireLive();
  else if (!await inDomain(input.domain,input.topic)) return res.status(422).json({error:'Choose a motion in the selected domain.'});
  const profile=await one('users',{_id:req.uid});
  const session=await add('sessions',{...input,aiEnabled:input.mode==='debate'?input.aiEnabled:true,userId:req.uid,status:input.friendId?'waiting':'active',round:0,publicStatus:!structured&&!!profile.publicStatus});
  if(session.mode==='learning'){
    await add('turns',{sessionId:session._id,role:'ai',speaker:'ThinkArena Coach',text:learningOpening,round:0,generated:true});
  }
  if (structured&&!session.friendId&&session.side==='Against') runDebate(session);
  if(session.friendId){
    for(const friend of invitedDebaters(session))userEvent(friend,'debate:invited',{sessionId:session._id});
    presenceChanged();
  }
  res.status(201).json(session);
});
app.get('/api/sessions/:id',async(req,res)=>{
  let session=await roomFor(req.params.id,req.uid);
  if(!session){
    const invite=await one('sessions',{_id:req.params.id,status:'waiting'});
    if(invite&&invitedDebaters(invite).includes(req.uid)&&await conversation(req.uid,invite.userId))session=invite;
  }
  if (!session) {
    const shared=await one('sessions',{_id:req.params.id,friendsWatching:true});
    if (!structuredDebate(shared)||!await conversation(req.uid,shared.userId)) return res.sendStatus(404);
    const turns=(await numberedTurns(shared._id)).map(({_id,at,text,role,speaker,side,speechNumber,generated})=>({_id,at,text,role,speaker,side,speechNumber,generated}));
    return res.json({spectating:true,session:{_id:shared._id,topic:shared.topic,mode:shared.mode,status:shared.status,
      numPoints:shared.numPoints,domain:shared.domain,side:shared.side},turns,facts:[],scores:[],busy:busy.has(shared._id)});
  }
  const [turns,facts,scores,participants]=await Promise.all([...['turns','facts','scores'].map(name=>latestRows(name,session._id)),list('sessionParticipants',{sessionId:session._id},100)]);
  const forCount=participants.filter(person=>person.side==='For').length+(session.side==='For'?1:0);
  const againstCount=participants.filter(person=>person.side==='Against').length+(session.side==='Against'?1:0);
  const ownTurns=new Set(turns.filter(turn=>turn.userId===req.uid).map(turn=>turn._id));
  res.json({session,inviteAccepted:participants.some(person=>person.userId===req.uid),
    turns:session.friendId?turns.map(({deliveryMetrics,...turn})=>turn):turns,
    facts:session.friendId?facts.filter(fact=>ownTurns.has(fact.turnId)):facts,
    scores:session.friendId?scores.filter(score=>ownTurns.has(score.turnId)):scores,
    members:await roomMembers(session._id),participantCount:participants.length+1,forCount,againstCount,
    busy:busy.has(session._id),reviewing:debateReviews.has(session._id)});
});
app.patch('/api/sessions/:id/watching',async(req,res)=>{
  const {enabled}=z.object({enabled:z.boolean()}).parse(req.body);
  const session=await sessionFor(req.params.id,req.uid);
  if (!structuredDebate(session)) return res.sendStatus(404);
  const updated=await patch('sessions',{_id:session._id,userId:req.uid},{friendsWatching:enabled});
  presenceChanged();
  res.json(updated);
});
app.post('/api/sessions/:id/join',async(req,res)=>{
  const input=z.object({side:z.enum(['For','Against']).optional()}).parse(req.body);
  const result=await withJoinLock(req.params.id,async()=>{
    const invite=await one('sessions',{_id:req.params.id});
    if(invite&&invitedDebaters(invite).includes(req.uid)&&['waiting','active'].includes(invite.status)){
      const existing=await isRoomMember(invite._id,req.uid);
      if(existing&&invite.status==='active')return {session:invite,side:existing.side};
      if(!await conversation(req.uid,invite.userId))return {status:404,error:'This debate invitation is unavailable.'};
      const side=friendDebateSide(invite,req.uid);
      if(!existing)await add('sessionParticipants',{_id:invite._id+':'+req.uid,sessionId:invite._id,userId:req.uid,side});
      const joined=await list('sessionParticipants',{sessionId:invite._id},4);
      const ready=invitedDebaters(invite).every(userId=>joined.some(person=>person.userId===userId));
      const session=ready?await patch('sessions',{_id:invite._id,status:'waiting'},{status:'active'}):null;
      if(session)roomEvent(invite._id,'session:state',session);
      return {session:session || invite,side,added:true};
    }
    const session=await one('sessions',{_id:req.params.id,status:'active',publicStatus:true});
    if (!session || session.userId===req.uid) return {status:404,error:'This public session is unavailable.'};
    const existing=await isRoomMember(session._id,req.uid);
    if(existing)return {session,side:existing.side || null};
    const participants=await list('sessionParticipants',{sessionId:session._id},100);
    const maxParticipants=session.maxParticipants || 8;
    if(participants.length+1>=maxParticipants)return {status:409,error:'This session has reached its participant limit.'};
    let side=null;
    if(session.mode==='debate'){
      if(!input.side)return {status:400,error:'Choose For or Against to join this debate.'};
      const forLimit=session.forLimit || 4,againstLimit=session.againstLimit || 4;
      const forCount=participants.filter(person=>person.side==='For').length+(session.side==='For'?1:0);
      const againstCount=participants.filter(person=>person.side==='Against').length+(session.side==='Against'?1:0);
      side=input.side;
      if(side==='For'&&forCount>=forLimit)return {status:409,error:'The For side is full. Choose Against.'};
      if(side==='Against'&&againstCount>=againstLimit)return {status:409,error:'The Against side is full. Choose For.'};
    }
    try {await add('sessionParticipants',{_id:session._id+':'+req.uid,sessionId:session._id,userId:req.uid,...(side?{side}:{})});}
    catch(error){if(error.code!==11000)throw error;}
    return {session,side,added:true};
  });
  if(result.error)return res.status(result.status).json({error:result.error});
  if(result.added){presenceChanged();roomEvent(result.session._id,'session:members',{sessionId:result.session._id,members:await roomMembers(result.session._id)});}
  res.json(result);
});
app.post('/api/sessions/:id/turns',async(req,res)=>{
  const input=turnSchema.parse(req.body);
  const session=await roomFor(req.params.id,req.uid);
  if (session?.status!=='active') return res.status(409).json({error:'This session is unavailable or paused.'});
  if (structuredDebate(session)) return withJoinLock(session._id,async()=>{
    const current=await roomFor(session._id,req.uid);
    if (current?.status!=='active'||busy.has(session._id)) return res.status(409).json({error:'Wait for the current speech.'});
    const turns=await numberedTurns(session._id);
    const speech=debateSpeech(turns.length+1,session.numPoints);
    const canSpeak=session.friendId?friendDebateSpeaker(session,speech)===req.uid:speech?.side===session.side;
    if (!canSpeak) return res.status(409).json({error:'Wait for your assigned speech.'});
    const profile=await one('users',{_id:req.uid});
    const turn=await add('turns',{sessionId:session._id,role:'user',userId:req.uid,speaker:profile?.name || 'You',
      text:input.text,speechNumber:speech.number,round:speech.number-1,side:speech.side,deliveryMetrics:input.metrics});
    if(current.draftBackup)await patch('sessions',{_id:session._id},{draftBackup:''});
    const {deliveryMetrics,...publicTurn}=turn;
    roomEvent(session._id,'turn:user',publicTurn);
    runDebate(current);
    res.status(202).json(publicTurn);
  });
  const turn=await queueTurn(session,input,false,req.uid);
  if (!turn) return res.status(409).json({error:'Wait for the current turn.'});
  res.status(202).json(turn);
});
app.post('/api/sessions/:id/advance',async(req,res)=>withJoinLock(req.params.id,async()=>{
  const session=await roomFor(req.params.id,req.uid);
  if (!structuredDebate(session)||!['active','complete'].includes(session.status)) return res.sendStatus(404);
  if(session.friendId){
    reviewDebate(session._id);
    return res.status(202).json({working:true});
  }
  if(session.userId!==req.uid)return res.sendStatus(404);
  if (busy.has(session._id)) return res.status(202).json({working:true});
  if (session.debateVerdict) return res.json(session);
  runDebate(session);
  res.status(202).json({working:true});
}));
app.post('/api/sessions/:id/retry-speech',async(req,res)=>{
  const id=req.params.id;
  const retry=await withJoinLock(id,async()=>{
    const session=await sessionFor(id,req.uid);
    if(!structuredDebate(session)||session.friendId||session.status!=='active')return {error:'This debate is unavailable.',status:404};
    if(busy.has(id)||debateReviews.has(id))return {error:'Wait for the current speech review to finish.',status:409};
    const turns=await numberedTurns(id);
    const last=turns.at(-1);
    if(last?.role!=='ai'||last.generated!==false)return {error:'Only the latest fallback speech can be retried.',status:409};
    const job={interruptible:false};
    busy.set(id,job);
    return {session,turns,last,job};
  });
  if(retry.error)return res.status(retry.status).json({error:retry.error});
  try {
    const {session,turns,last}=retry;
    const speech=debateSpeech(last.speechNumber,session.numPoints);
    const facts=(await latestRows('facts',id)).filter(fact=>fact.turnId!==last._id);
    const reply=await speakDebate(session,speech,turns.slice(0,-1),facts);
    if(!reply.generated)return res.status(503).json({error:'The AI provider is still unavailable. Your debate is saved.'});
    for(const fact of await list('facts',{turnId:last._id}))await remove('facts',{_id:fact._id});
    const updated=await patch('turns',{_id:last._id},{text:reply.text,generated:true,factsChecked:false});
    roomEvent(id,'turn:reply',updated);
    reviewDebate(id);
    res.json(updated);
  } finally {
    if(busy.get(id)===retry.job)busy.delete(id);
    roomEvent(id,'session:idle',{sessionId:id});
  }
});
app.post('/api/sessions/:id/preview',rateLimit({windowMs:60000,limit:18}),async(req,res)=>{
  const {text}=turnSchema.parse(req.body);
  const session=await roomFor(req.params.id,req.uid);
  if (session?.status!=='active') return res.sendStatus(404);
  if (session.mode==='debate'||session.mode==='learning') return res.json([]);
  const previewId=z.uuid().parse(req.body.previewId);
  const claims=(await extract(text)).slice(0,4);
  const results=await Promise.all(claims.map(async claim=>{
    const fact=await checkSessionClaim(session,claim);
    roomEvent(session._id,'fact:preview',{...fact,sessionId:session._id,previewId});
    return fact;
  }));
  res.json(results);
});
app.post('/api/sessions/:id/finish',async(req,res)=>{
  const session=await sessionFor(req.params.id,req.uid);
  if (session?.status!=='active' || busy.has(session._id)) return res.status(409).json({error:'Wait for the current turn, or resume this session first.'});
  if (session.mode==='learning') return res.status(202).json(await queueTurn(session,{text:''},true));
  if (structuredDebate(session)) return withJoinLock(session._id,async()=>{
    const current=await sessionFor(session._id,req.uid);
    if (busy.has(session._id)||current?.status!=='active') return res.status(409).json({error:'Wait for the current speech.'});
    const turns=await numberedTurns(session._id);
    const updated=await patch('sessions',{_id:session._id},{status:'complete',round:turns.length,endedEarly:turns.length<8});
    runDebate(updated);
    roomEvent(session._id,'session:state',updated);
    res.status(202).json(updated);
  });
  const updated=await patch('sessions',{_id:session._id,status:'active'},{status:'complete'});
  presenceChanged();res.json(updated);
});
app.patch('/api/sessions/:id/privacy',async(req,res)=>{
  const input=z.object({publicStatus:z.boolean()}).parse(req.body);
  if (input.publicStatus&&structuredDebate(await sessionFor(req.params.id,req.uid))) return res.status(409).json({error:'Structured debates are one-on-one.'});
  const updated=await patch('sessions',{_id:req.params.id,userId:req.uid},input);
  if (!updated) return res.sendStatus(404);
  presenceChanged();res.json(updated);
});
app.post('/api/sessions/:id/handoff',async(req,res)=>{
  const input=z.object({concept:z.string().trim().min(1).max(300),draft:z.string().max(2500).default('')}).parse(req.body);
  const parent=await sessionFor(req.params.id,req.uid);
  if(parent?.friendId)return res.status(409).json({error:'Finish the debate before starting a separate learning session.'});
  if (!parent || parent.mode==='learning' || !['active','complete'].includes(parent.status) || busy.has(parent._id)) return res.status(409).json({error:'Wait for the turn to finish before switching modes.'});
  const paused=await patch('sessions',{_id:parent._id,userId:req.uid,status:parent.status},{status:'paused',draftBackup:input.draft});
  if (!paused) return res.sendStatus(409);
  try {
    const child=await add('sessions',{userId:req.uid,parentId:parent._id,parentStatus:parent.status,domain:parent.domain,topic:input.concept,mode:'learning',side:'For',round:0,status:'active',publicStatus:false});
    await add('turns',{sessionId:child._id,role:'ai',speaker:'ThinkArena Coach',text:learningOpening,round:0,generated:true});
    presenceChanged();res.status(201).json(child);
  } catch (error) {
    await patch('sessions',{_id:parent._id,status:'paused'},{status:parent.status,draftBackup:parent.draftBackup || ''});
    throw error;
  }
});
app.post('/api/sessions/:id/resume',async(req,res)=>{
  const child=await sessionFor(req.params.id,req.uid);
  if (!child?.parentId || busy.has(child._id)) return res.status(409).json({error:'Finish the current turn first.'});
  if(child.mode==='learning'&&child.status==='active')return res.status(409).json({error:'Summarize learning before returning to your original session.'});
  const parent=await patch('sessions',{_id:child.parentId,userId:req.uid,status:'paused'},{status:child.parentStatus || 'active'});
  if (!parent) return res.sendStatus(409);
  await patch('sessions',{_id:child._id},{status:'complete'});
  presenceChanged();res.json(parent);
});
app.post('/api/facts/:id/dispute',rateLimit({windowMs:60000,limit:12,keyGenerator:req=>req.uid}),async(req,res)=>{
  const {url}=z.object({url:z.string().trim().max(2048).refine(value=>{
    const normalized=safeUrl(value);
    if(!normalized)return false;
    const parsed=new URL(normalized);
    return !parsed.username&&!parsed.password;
  })}).parse(req.body);
  const original=await one('facts',{claimId:req.params.id});
  const session=original && await roomFor(original.sessionId,req.uid);
  if (!session) return res.sendStatus(404);
  if(session.friendId&&!await one('turns',{_id:original.turnId,userId:req.uid}))return res.sendStatus(404);
  const dispute=await checkDisputeSource(original.claim,safeUrl(url));
  const updated=await patch('facts',{_id:original._id},{dispute});
  if(!session.friendId)roomEvent(session._id,'fact:result',updated);
  res.json(updated);
});
app.get('/api/directory',async(req,res)=>{
  const [sessions,friends]=await Promise.all([list('sessions',{status:'active',publicStatus:true},400),acceptedFriends(req.uid)]);
  const watched=(await Promise.all(friends.map(friend=>list('sessions',{status:'active',userId:friend,friendsWatching:true},10)))).flat();
  const visible=sessions.filter(s=>s.userId!==req.uid);
  const entries=await Promise.all(visible.map(async s=>{
    const [u,participants]=await Promise.all([one('users',{_id:s.userId}),list('sessionParticipants',{sessionId:s._id},100)]);
    const joined=participants.find(person=>person.userId===req.uid);
    const forCount=participants.filter(person=>person.side==='For').length+(s.side==='For'?1:0);
    const againstCount=participants.filter(person=>person.side==='Against').length+(s.side==='Against'?1:0);
    return {sessionId:s._id,userId:s.userId,name:u.name,avatar:u.avatar,topic:s.topic,mode:s.mode,domain:s.domain,
      participantCount:participants.length+1,participantLimit:s.maxParticipants || 8,
      aiEnabled:s.mode==='debate'?s.aiEnabled!==false:true,
      joined:!!joined,memberSide:joined?.side || null,
      ...(s.mode==='debate'?{forCount,againstCount,forLimit:s.forLimit || 4,againstLimit:s.againstLimit || 4}:{})};
  }));
  const watchEntries=await Promise.all(watched.filter(structuredDebate).map(async s=>{
    const user=await one('users',{_id:s.userId});
    return {sessionId:s._id,userId:s.userId,name:user?.name || 'Friend',avatar:user?.avatar,topic:s.topic,domain:s.domain,mode:s.mode,watch:true};
  }));
  const invitations=await debateInvitations(req.uid,{status:'waiting'});
  const inviteEntries=await Promise.all(invitations.filter(session=>friends.includes(session.userId)).map(async session=>{
    const host=await one('users',{_id:session.userId});
    return {sessionId:session._id,name:host?.name || 'Friend',topic:session.topic,domain:session.domain,mode:'debate',invite:true};
  }));
  res.json([...inviteEntries,...watchEntries,...entries]);
});
app.get('/api/connections',async(req,res)=>{
  const connections=[...await list('connections',{from:req.uid}),...await list('connections',{to:req.uid})];
  res.json(await Promise.all(connections.map(async c=>{
    const other=c.from===req.uid?c.to:c.from;
    const user=await one('users',{_id:other});
    return {...c,other,name:user?.name || 'Unavailable user',avatar:user?.avatar};
  })));
});
app.post('/api/connections',rateLimit({windowMs:60000,limit:30,keyGenerator:req=>req.uid}),async(req,res)=>{
  const target=z.union([z.object({userId:z.uuid()}),z.object({email:z.string().trim().toLowerCase().pipe(z.email())})]).parse(req.body);
  const friend=await one('users','userId' in target?{_id:target.userId}:{email:target.email});
  if (!friend) return res.status(404).json({error:'No account found for that friend.'});
  if (friend._id===req.uid) return res.status(400).json({error:'Enter the email address of another ThinkArena user.'});
  const pair=pairFor(req.uid,friend._id);
  let connection;
  try {
    connection=await add('connections',{from:req.uid,to:friend._id,pair,status:'pending'});
  } catch (error) {
    if (error.code!==11000) throw error;
    const existing=await one('connections',{pair});
    const message=existing?.status==='accepted'?'You are already friends.':existing?.to===req.uid?'This friend already sent you a request. Accept it below.':'You already sent a request to this friend.';
    return res.status(409).json({error:message});
  }
  for (const id of [connection.from,connection.to]) userEvent(id,'connection:changed',connection);
  res.status(201).json(connection);
});
app.post('/api/connections/:id/accept',async(req,res)=>{
  const connection=await patch('connections',{_id:req.params.id,to:req.uid,status:'pending'},{status:'accepted'});
  if (!connection) return res.status(404).json({error:'This friend request is no longer pending.'});
  for(const id of [connection.from,connection.to]) userEvent(id,'connection:changed',connection);
  res.json(connection);
});
app.delete('/api/connections/:id',async(req,res)=>{
  const existing=await one('connections',{_id:req.params.id,status:'accepted'});
  if (!existing||![existing.from,existing.to].includes(req.uid)) return res.sendStatus(404);
  const removed=await remove('connections',{_id:existing._id,status:'accepted'});
  if (!removed) return res.sendStatus(404);
  for (const id of [removed.from,removed.to]) userEvent(id,'connection:changed',removed);
  presenceChanged();
  res.json({removed:true});
});
async function acceptedFriends(uid) {
  const [sent,received]=await Promise.all([list('connections',{from:uid,status:'accepted'}),list('connections',{to:uid,status:'accepted'})]);
  return [...sent.map(friend=>friend.to),...received.map(friend=>friend.from)];
}
async function conversation(a,b) {return one('connections',{pair:pairFor(a,b),status:'accepted'});}
const chatText=z.string().trim().min(1).max(3000);
async function sendChatMessage(from,to,text) {
  const connection=await conversation(from,to);
  if (!connection) return null;
  const message=await add('messages',{from,to,pair:connection.pair,text});
  userEvent(from,'chat:message',message);
  userEvent(to,'chat:message',message);
  return message;
}
app.get('/api/chat/:id',async(req,res)=>{
  const connection=await conversation(req.uid,req.params.id);
  if (!connection) return res.status(404).json({error:'Chat opens after the friend request is accepted.'});
  res.json((await list('messages',{pair:connection.pair},100)).reverse());
});
app.post('/api/chat/:id',rateLimit({windowMs:10000,limit:35,keyGenerator:req=>req.uid}),async(req,res)=>{
  const to=z.uuid().parse(req.params.id);
  const {text}=z.object({text:chatText}).parse(req.body);
  const message=await sendChatMessage(req.uid,to,text);
  if (!message) return res.status(403).json({error:'An accepted friendship is required.'});
  res.status(201).json(message);
});
app.get('/api/connections/:id/sessions',async(req,res)=>{
  if (!await conversation(req.uid,req.params.id)) return res.sendStatus(404);
  const sessions=await list('sessions',{userId:req.params.id},100);
  res.json(sessions.filter(session=>!structuredDebate(session)||session.friendsWatching)
    .map(({_id,domain,topic,mode,status,round,at})=>({_id,domain,topic,mode,status,round,at})));
});
app.post('/api/voice',express.raw({type:['audio/webm','audio/ogg','audio/mp4','audio/wav'],limit:'8mb'}),async(req,res)=>{
  if (!process.env.OPENAI_API_KEY) return res.status(503).json({error:'Whisper needs an OpenAI API key.'});
  if (!Buffer.isBuffer(req.body)) return res.sendStatus(415);
  const format=req.get('Content-Type').split(';')[0].slice(6);
  const form=new FormData();
  form.append('file',new Blob([req.body],{type:'audio/'+format}),'recording.'+format);
  form.append('model','whisper-1');
  const response=await fetch('https://api.openai.com/v1/audio/transcriptions',{method:'POST',body:form,headers:{Authorization:'Bearer '+process.env.OPENAI_API_KEY},signal:AbortSignal.timeout(20000)});
  if (!response.ok) return res.status(502).json({error:'Transcription failed.'});
  res.json({text:(await response.json()).text});
});
io.use(async(socket,nextSocket)=>{
  const uid=await actor(socket.request.headers);
  if (!uid) return nextSocket(new Error('Sign in to connect.'));
  socket.data.uid=uid;nextSocket();
});
io.on('connection',socket=>{
  const uid=socket.data.uid;
  socket.join('user:'+uid);
  async function clearRoom(){
    const oldRoom=socket.data.room;
    if (socket.data.room) await socket.leave('session:'+socket.data.room);
    presence.get(uid)?.delete(socket.id);
    if (!presence.get(uid)?.size) presence.delete(uid);
    socket.data.room=null;presenceChanged();
    if(oldRoom)roomEvent(oldRoom,'session:members',{sessionId:oldRoom,members:await roomMembers(oldRoom)});
  }
  socket.use(async(_packet,nextSocket)=>{
    if (await actor(socket.request.headers)!==uid) return socket.disconnect(true);
    const now=Date.now();
    socket.data.rate=(socket.data.rate || []).filter(time=>now-time<10000);
    if (socket.data.rate.length>=35) return nextSocket(new Error('Socket rate limit exceeded.'));
    socket.data.rate.push(now);nextSocket();
  });
  const expires=setInterval(async()=>{if (await actor(socket.request.headers)!==uid) socket.disconnect(true);},15000);
  socket.on('session:join',async(id,ack)=>{
    if (typeof ack!=='function') return;
    try {
      if (typeof id!=='string' || !await roomFor(id,uid)) return ack({error:'Room unavailable.'});
      await clearRoom();await socket.join('session:'+id);socket.data.room=id;
      if (!presence.has(uid)) presence.set(uid,new Map());
      presence.get(uid).set(socket.id,id);presenceChanged();
      roomEvent(id,'session:members',{sessionId:id,members:await roomMembers(id)});ack({ok:true});
    } catch {ack({error:'Room unavailable.'});}
  });
  socket.on('session:leave',()=>void clearRoom());
  socket.on('chat:send',async(payload,ack)=>{
    if (typeof ack!=='function') return;
    try {
      const data=z.object({to:z.uuid(),text:chatText}).parse(payload);
      const message=await sendChatMessage(uid,data.to,data.text);
      if (!message) return ack({error:'An accepted connection is required.'});
      ack({ok:true,message});
    } catch {ack({error:'Message could not be sent.'});}
  });
  socket.on('disconnect',()=>{clearInterval(expires);void clearRoom();});
});
app.use('/api',(_req,res)=>res.status(404).json({error:'API endpoint not found.'}));
app.use((error,_req,res,next)=>{
  if (res.headersSent) return next(error);
  if (error instanceof LiveProviderError) return res.status(503).json({error:error.message});
  if (error instanceof z.ZodError) return res.status(400).json({error:error.issues[0]?.message || 'Invalid request.'});
  if (error.code===11000) return res.status(409).json({error:'This entry already exists.'});
  if (error.status===400 || error.status===413) return res.status(error.status).json({error:'Invalid or oversized request.'});
  console.error('ThinkArena request failed:',error.name);res.status(500).json({error:'The request failed. Please try again.'});
});
const handle=version.getRequestHandler();
app.use((req,res)=>handle(req,res));
server.listen(port,process.env.HOST || '127.0.0.1',()=>console.log('ThinkArena · http://localhost:'+port));
