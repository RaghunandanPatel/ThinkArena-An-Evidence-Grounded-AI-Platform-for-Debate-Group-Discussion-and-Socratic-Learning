import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { io } from 'socket.io-client';

const dir=await mkdtemp(join(tmpdir(),'thinkarena-test-'));
const port=31391;
const base='http://127.0.0.1:'+port;
const env={...process.env,PORT:String(port),APP_URL:base,HOST:'127.0.0.1',DEMO_DATA:join(dir,'test.json')};
for(const key of ['MONGO_URL','SMTP_URL','LLM_API_KEY','BRAVE_API_KEY','TAVILY_API_KEY','TAVILY_SEARCH_URL','OPENAI_API_KEY','VERIFIER_URL'])delete env[key];
let searchStatus=200;
let searchCalls=0;
let speechStatus=200;
const counterUrl='https://example.test/counter?edition=2025';
const provider=createServer(async(req,res)=>{
  res.setHeader('Content-Type','application/json');
  if(req.url==='/search'){
    let raw='';
    for await(const chunk of req)raw+=chunk;
    searchCalls++;
    res.statusCode=searchStatus;
    const {max_results}=JSON.parse(raw);
    assert.ok(max_results===6||max_results===20);
    const results=Array.from({length:max_results},(_,index)=>({
      title:'MCC laws',url:index===max_results-1?'https://www.lords.org/mcc':'https://example.test/page/'+index,
      content:index===max_results-1?'An over has six valid balls.':'An excerpt about cricket.',published_date:'2025-01-01',
    }));
    res.end(JSON.stringify({results}));
    return;
  }
  let raw='';
  for await(const chunk of req)raw+=chunk;
  if(req.url==='/extract'){
    const {urls}=JSON.parse(raw);
    const results=urls.includes(counterUrl)?[{url:counterUrl,raw_content:'The local rules specify eight balls per over in this league.',published_date:'2025-03-02'}]:[];
    res.end(JSON.stringify({results}));
    return;
  }
  const messages=JSON.parse(raw).messages;
  const prompt=messages[0].content;
  const input=JSON.parse(messages[1].content);
  let answer;
  if(prompt.startsWith('Decide')) answer={allowed:input.topic!=='Painting techniques'};
  else if(prompt.startsWith('Extract')) answer={claims:input.sentences.filter(x=>x.sentence.includes('eight balls')).map(x=>({index:x.index,claim:x.sentence,quote:x.sentence}))};
  else if(prompt.startsWith('Compare')){
    assert.ok(input.sources.length<=6);
    const source=input.sources.find(item=>item.text==='An over has six valid balls.');
    answer={complexity:'simple',correction:'An over has six valid balls.',explanation:'MCC laws.',evidence:[
      {relation:'refutes',sourceId:0,quote:'Fabricated text.',primary:true},
      ...(source?[{relation:'refutes',sourceId:source.id,quote:source.text,primary:true,origin:'mcc laws'}]:[]),
    ]};
  }
  else if(prompt.startsWith('Assess the submitted')) answer={explanation:'The league rules discuss an eight-ball over.',evidence:[{
    sourceId:0,relation:'partly',quote:'The local rules specify eight balls per over in this league.',
  }]};
  else if(prompt.startsWith('Evaluate'))answer={clarity:7,quotes:[],tips:['a','b','c']};
  else if(prompt.startsWith("You are ThinkArena's Socratic tutor")){
    const transfer=input.text==='I can try a new case.';
    const correct=input.previousState.transfer&&input.text==='I can apply the rule to that case.';
    answer={attempt:input.knownStuck?'stuck':'progress',transfer,outcome:correct?'transfer_correct':'continue',
      acknowledgment:'Let’s work through that.',question:'How would you apply the rule?',
      hint:'Count only valid deliveries.',explanation:'An over counts valid deliveries.',
      correction:input.corrections[0]?.correction || '',
      summary:{covered:'Counting valid deliveries.',understood:'How to apply the rule.',corrected:'The number of balls in an over.',
        gaps:'Applying the rule to a new case.',revise:['Count legal balls.','Work through an over.','Try a new case.'],next_topic:'Extra deliveries.'}};
  }
  else if(prompt.startsWith('ThinkArena SPEAK')){
    if(speechStatus!==200){
      res.statusCode=speechStatus;
      res.end(JSON.stringify({error:{message:'Test rate limit'}}));
      return;
    }
    assert.equal(input.transcript.length,input.current_speech.number-1);
    assert.equal(input.required_opening,input.user_side==='Proposition'?'I oppose the motion.':'I support the motion.');
    const [min]=input.word_range;
    answer={speech:input.required_opening+' '+Array(min).fill('Argument').join(' '),
      new_arguments:Array.from({length:input.current_speech.newPoints},(_,index)=>'Point '+(index+1)),new_evidence:false};
  }
  else if(prompt.startsWith('ThinkArena JUDGE')){
    const userText=input.transcript.at(-1).text;
    assert.equal(input.transcript.at(-1).role,'user');
    answer={
      scores:{clarity:8,correctness:8,confidence:9,structure:7,format:8,argument_quality:7,rebuttal:6,weighing:6},
      format_violations:[],feedback:[{you_said:userText,problem:'Too broad.',better_version:'Explain the mechanism.',why_it_works:'It connects the claim to the impact.'}],
      what_you_could_have_added:['A mechanism','A comparison'],best_moment:'Clear stance.',
      top_3_fixes:['Explain the mechanism','Compare effects','Address their reply'],
    };
  }
  else if(prompt.startsWith('ThinkArena VERDICT')){
    assert.equal(input.debate_status,'ENDED');
    assert.ok(input.ended_early||input.transcript.length===8);
    const quote=input.transcript.find(turn=>turn.role==='user').text;
    answer={winner:'user',winner_reason:'The user explained the main clash.',clashes:[],
      dropped_arguments:{user:[],ai:[]},best_moment:quote,weakest_moment:{quote,better_version:'Address the impact.'},
      strengths:['Clear stance'],priority_fixes:['Address the impact'],model_closing:'The main clash favors our side.'};
  }
  else {
    assert.ok(input.sources.length);
    const speakers=prompt.includes('Socratic coach')?['ThinkArena Coach']:prompt.includes('personas')?['Skeptic','Analyst','Moderator']:['AI Opponent'];
    if(input.aiSide)assert.notEqual(input.aiSide,input.userSide);
    answer={replies:speakers.map(speaker=>({speaker,text:input.requiredOpening?input.requiredOpening+' My argument addresses the motion.':input.finish?'Summary of your learning.':'How would you evaluate '+input.topic+'?',sources:[0]}))};
  }
  res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(answer)}}]}));
});
provider.listen(0,'127.0.0.1');
await once(provider,'listening');
const endpoint='http://127.0.0.1:'+provider.address().port;
Object.assign(env,{LLM_API_KEY:'test-key',LLM_BASE_URL:endpoint,TAVILY_API_KEY:'test-key',TAVILY_SEARCH_URL:endpoint+'/search',TAVILY_EXTRACT_URL:endpoint+'/extract'});
const child=spawn(process.execPath,['server/index.mjs','--production'],{env,stdio:'inherit'});
const sockets=[];
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function session(){
  const cookies=new Map();
  return {
    async call(path,body,method='POST',expected=200,origin=base){
      const headers={cookie:this.cookie(),origin};
      if(body!==undefined)headers['Content-Type']='application/json';
      const send=()=>fetch(base+'/api'+path,{method:body===undefined?'GET':method,headers,body:body===undefined?undefined:JSON.stringify(body)});
      let response=await send();
      if(response.status===429&&expected!==429){
        const retryAfter=Number(response.headers.get('Retry-After'));
        if(retryAfter>0&&retryAfter<=60){
          await response.body?.cancel();
          await wait(retryAfter*1000+100);
          response=await send();
        }
      }
      assert.equal(response.status,expected,path+' '+await response.clone().text());
      for(const value of response.headers.getSetCookie()){
        const [name,content]=value.split(';')[0].split('=');
        cookies.set(name,content);
      }
      return response.json().catch(()=>null);
    },
    cookie(){return [...cookies].map(([k,v])=>k+'='+v).join('; ');},
    connect(){
      const socket=io(base,{extraHeaders:{Cookie:this.cookie(),Origin:base},transports:['websocket'],reconnection:false});
      sockets.push(socket);return socket;
    }
  };
}
async function emitAck(socket,event,data){
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('Socket acknowledgement timed out: '+event)),3000);
    socket.emit(event,data,result=>{clearTimeout(timer);resolve(result);});
  });
}
async function emit(socket,event,data){
  const result=await emitAck(socket,event,data);
  assert.equal(result.ok,true,JSON.stringify(result));return result;
}
async function idle(api,id,reviews=false){
  for(let tries=0;tries<100;tries++){
    const response=await api.call('/sessions/'+id);
    if(!response.busy&&(!reviews||!response.reviewing))return response;
    await wait(450);
  }
  throw new Error('Turn did not finish');
}
try{
  let started=false;
  const startupDeadline=Date.now()+60000;
  while(Date.now()<startupDeadline&&child.exitCode===null){
    try{if((await fetch(base+'/api/health',{signal:AbortSignal.timeout(2000)})).ok){started=true;break;}}catch{}
    await wait(150);
  }
  assert.ok(started);
  assert.match(await (await fetch(base)).text(),/ThinkArena/);
  const a=session(),b=session(),c=session(),d=session(),guest=session();
  await guest.call('/sessions',undefined,'GET',401);
  const alpha=await a.call('/auth/signup',{email:'alpha@example.test',password:'correct-pass1',name:'Alpha'});
  const beta=await b.call('/auth/signup',{email:'beta@example.test',password:'correct-pass2',name:'Beta'});
  const gamma=await c.call('/auth/signup',{email:'gamma@example.test',password:'correct-pass3',name:'Gamma'});
  const delta=await d.call('/auth/signup',{email:'delta@example.test',password:'correct-pass4',name:'Delta'});
  await a.call('/sessions',{domain:'Cricket',mode:'debate',topic:'Cricket over rules'},'POST',403,'https://example.test');
  await a.call('/sessions',{domain:'Cricket',mode:'debate',topic:'Painting techniques'},'POST',422);
  const old=a.cookie();
  await a.call('/auth/refresh',{});
  const replay=await fetch(base+'/api/auth/refresh',{method:'POST',body:'{}',headers:{cookie:old,'Content-Type':'application/json',origin:base}});
  assert.equal(replay.status,401);
  const sa=a.connect(),sb=b.connect(),sc=c.connect(),sd=d.connect();
  await Promise.all([once(sa,'connect'),once(sb,'connect'),once(sc,'connect'),once(sd,'connect')]);
  const room=await a.call('/sessions',{domain:'Cricket',mode:'debate',topic:'Should cricket over rules change?',side:'For',maxParticipants:3,forLimit:2,againstLimit:1},'POST',201);
  await b.call('/sessions/'+room._id,undefined,'GET',404);
  assert.equal((await emitAck(sb,'session:join',room._id)).error,'Room unavailable.');
  await emit(sa,'session:join',room._id);
  assert.equal((await b.call('/directory')).length,0);
  await a.call('/sessions/'+room._id+'/privacy',{publicStatus:true},'PATCH');
  const listing=(await b.call('/directory'))[0];
  assert.equal(listing.userId,alpha._id);
  assert.equal(listing.participantCount,1);
  assert.equal(listing.forCount,1);
  assert.equal(listing.againstCount,0);
  await b.call('/sessions/'+room._id+'/join',{side:'Against'});
  await c.call('/sessions/'+room._id+'/join',{side:'Against'},'POST',409);
  await c.call('/sessions/'+room._id+'/join',{side:'For'});
  await d.call('/sessions/'+room._id+'/join',{side:'For'},'POST',409);
  const memberEvent=once(sa,'session:members');
  await emit(sb,'session:join',room._id);
  const [roomMembers]=await memberEvent;
  assert.deepEqual(new Set(roomMembers.members.map(person=>person.userId)),new Set([alpha._id,beta._id]));
  const sharedTurn=once(sa,'turn:user');
  await b.call('/sessions/'+room._id+'/turns',{text:'Our side supports changing the rules because it improves balance.'},'POST',202);
  assert.equal((await sharedTurn)[0].userId,beta._id);
  await idle(b,room._id);
  const factEvent=once(sa,'fact:result');
  const measuredTurn=await a.call('/sessions/'+room._id+'/turns',{text:'In cricket, an over has eight balls.',metrics:{seconds:10,pauses:3,modulation:0.2,headMovement:0.5}},'POST',202);
  const [fact]=await factEvent;
  assert.equal(fact.verdict,'false');
  assert.match(fact.source_url,/lords\.org/);
  assert.deepEqual(fact.evidence.map(item=>item.quote),['An over has six valid balls.']);
  let state=await idle(a,room._id);
  assert.equal(state.scores.length,2);
  const measuredScore=state.scores.find(score=>score.turnId===measuredTurn._id);
  assert.equal(measuredScore.confidence,7.6);
  assert.deepEqual(measuredScore.confidenceParts.map(part=>part.weight),[20,30,20,20]);
  assert.match(measuredScore.confidenceFeedback,/Head movement.*Pauses/);
  assert.equal(measuredScore.tips.length,3);
  assert.equal(state.scores.find(score=>score.turnId!==measuredTurn._id).confidence,null);
  assert.equal(state.session.round,2);
  assert.ok(searchCalls>=2);
  assert.ok(state.turns.find(turn=>turn.role==='ai').citations.length);
  const dispute=await a.call('/facts/'+fact.claimId+'/dispute',{url:counterUrl});
  assert.equal(dispute.verdict,'false');
  assert.equal(dispute.dispute.verdict,'partial');
  assert.equal(dispute.dispute.evidence.url,counterUrl);
  assert.equal(dispute.dispute.evidence.date,'2025-03-02');
  const unavailable=await a.call('/facts/'+fact.claimId+'/dispute',{url:'https://example.test/missing'});
  assert.equal(unavailable.dispute.verdict,'unverifiable');
  const learning=await a.call('/sessions/'+room._id+'/handoff',{concept:fact.claim,draft:'An unsent point.'},'POST',201);
  assert.equal((await a.call('/sessions/'+room._id)).session.status,'paused');
  assert.match((await a.call('/sessions/'+learning._id)).turns[0].text,/^What do you already know/);
  await emit(sa,'session:join',learning._id);
  await a.call('/sessions/'+learning._id+'/turns',{text:'I would look for the rule.'},'POST',202);
  state=await idle(a,learning._id);
  assert.match(state.turns.at(-1).text,/\?/);
  await a.call('/sessions/'+learning._id+'/finish',{},'POST',202);
  state=await idle(a,learning._id);
  assert.equal(state.session.status,'complete');
  assert.match(state.turns.at(-1).text,/^Session complete\./);
  const resumed=await a.call('/sessions/'+learning._id+'/resume',{});
  assert.equal(resumed.round,2);
  assert.equal(resumed.status,'active');
  assert.equal(resumed.draftBackup,'An unsent point.');
  const practice=await a.call('/sessions',{mode:'learning',domain:'Cricket',topic:'How many legal deliveries make up an over?'},'POST',201);
  const practicePath='/sessions/'+practice._id;
  for(const [text,expected] of [
    ['I am stuck.',/How would you apply the rule\?/],
    ['I am stuck.',/Count only valid deliveries\./],
    ['I am stuck.',/How would you explain that in your own words\?/],
    ['Can you summarize so far?',/3 things to revise next/],
    ['I can try a new case.',/How would you apply the rule\?/],
    ['I can apply the rule to that case.',/^Session complete\./],
  ]){
    await a.call(practicePath+'/turns',{text},'POST',202);
    const step=await idle(a,practice._id);
    assert.match(step.turns.at(-1).text,expected);
    assert.equal(step.turns.at(-1).text.match(/\?/g)?.length||0,text.includes('summarize')||step.session.status==='complete'?0:1);
    assert.equal(step.session.status,text==='I can apply the rule to that case.'?'complete':'active');
  }
  const connection=await b.call('/connections',{email:' ALPHA@example.test '},'POST',201);
  await a.call('/connections',{userId:beta._id},'POST',409);
  await b.call('/connections/'+connection._id+'/accept',{},'POST',404);
  await b.call('/chat/'+alpha._id,undefined,'GET',404);
  await b.call('/chat/'+alpha._id,{text:'Blocked HTTP message'},'POST',403);
  assert.match((await emitAck(sb,'chat:send',{to:alpha._id,text:'Message before acceptance'})).error,/accepted connection/);
  await a.call('/connections/'+connection._id+'/accept',{});
  const alphaSessions=await b.call('/connections/'+alpha._id+'/sessions',undefined,'GET');
  assert.ok(alphaSessions.some(item=>item._id===room._id));
  const messageEvent=once(sa,'chat:message');
  await emit(sb,'chat:send',{to:alpha._id,text:'Hello from Beta'});
  assert.equal((await messageEvent)[0].text,'Hello from Beta');
  assert.equal((await a.call('/chat/'+beta._id))[0].text,'Hello from Beta');
  const replyEvent=once(sb,'chat:message');
  const reply=await a.call('/chat/'+beta._id,{text:'Reply from Alpha'},'POST',201);
  assert.equal((await replyEvent)[0]._id,reply._id);
  assert.deepEqual((await b.call('/chat/'+alpha._id)).map(message=>message.text),['Hello from Beta','Reply from Alpha']);
  const humanOnly=await b.call('/sessions',{domain:'Cricket',mode:'debate',topic:'Should cricket change the powerplay rules?',side:'For',aiEnabled:false,maxParticipants:2,forLimit:1,againstLimit:1},'POST',201);
  await b.call('/sessions/'+humanOnly._id+'/privacy',{publicStatus:true},'PATCH');
  await a.call('/sessions/'+humanOnly._id+'/join',{side:'Against'});
  await emit(sb,'session:join',humanOnly._id);
  await emit(sa,'session:join',humanOnly._id);
  const humanTurn=once(sb,'turn:user');
  await a.call('/sessions/'+humanOnly._id+'/turns',{text:'The opposing side should consider the evidence.'},'POST',202);
  assert.equal((await humanTurn)[0].userId,alpha._id);
  let humanState=await idle(a,humanOnly._id);
  assert.equal(humanState.session.aiEnabled,false);
  assert.equal(humanState.turns.filter(turn=>turn.role==='ai').length,0);
  await c.call('/sessions/'+humanOnly._id+'/join',{side:'For'},'POST',409);

  const gd=await b.call('/sessions',{domain:'Economics',mode:'gd',topic:'Does raising interest rates reduce inflation?',maxParticipants:2},'POST',201);
  await b.call('/sessions/'+gd._id+'/privacy',{publicStatus:true},'PATCH');
  await a.call('/sessions/'+gd._id+'/join',{});
  await emit(sb,'session:join',gd._id);
  await emit(sa,'session:join',gd._id);
  await c.call('/sessions/'+gd._id+'/join',{},'POST',409);
  const gdShared=once(sb,'turn:user');
  const gdBot=once(sb,'turn:reply');
  await a.call('/sessions/'+gd._id+'/turns',{text:'Households may respond differently to rate changes.'},'POST',202);
  assert.equal((await gdShared)[0].userId,alpha._id);
  await gdBot;
  await idle(b,gd._id);
  const botEvent=once(sb,'turn:reply');
  await b.call('/sessions/'+gd._id+'/turns',{text:'Rate policy affects borrowing.'},'POST',202);
  await botEvent;
  await b.call('/sessions/'+gd._id+'/turns',{text:'What about households?'},'POST',202);
  state=await idle(b,gd._id);
  assert.equal(state.turns.filter(t=>t.role==='user').length,3);
  assert.equal(state.turns.at(-1).speaker,'Moderator');
  const structured=await a.call('/sessions',{domain:'Other',mode:'debate',topic:'Should schools restrict phone use during lessons?',
    side:'Against',numPoints:1},'POST',201);
  assert.equal(structured.publicStatus,false);
  await b.call('/sessions/'+structured._id,undefined,'GET',404);
  await a.call('/sessions/'+structured._id+'/watching',{enabled:true},'PATCH');
  assert.ok((await b.call('/directory')).some(row=>row.sessionId===structured._id&&row.watch));
  assert.equal((await b.call('/sessions/'+structured._id)).spectating,true);
  await b.call('/sessions/'+structured._id+'/turns',{text:'A spectator should not speak.'},'POST',409);
  await c.call('/sessions/'+structured._id,undefined,'GET',404);
  let structuredState=await idle(a,structured._id);
  assert.deepEqual(structuredState.turns.map(turn=>[turn.speechNumber,turn.role]),[[1,'ai']]);
  for(const number of [2,4,6,7]){
    const userSpeech=await a.call('/sessions/'+structured._id+'/turns',{text:'I ask the judge to weigh classroom discretion.'},'POST',202);
    assert.equal(userSpeech.speechNumber,number);
    structuredState=await idle(a,structured._id,number===7);
  }
  assert.deepEqual(structuredState.turns.map(turn=>turn.side),['For','Against','For','Against','For','Against','Against','For']);
  assert.equal(structuredState.session.status,'complete');
  assert.equal(structuredState.session.debateVerdict.winner,'user');
  assert.equal(structuredState.session.debateVerdict.scorecard.confidence,null);
  assert.deepEqual(structuredState.scores.map(row=>row.debateJudge.speech_number),[2,4,6,7]);
  await a.call('/sessions/'+structured._id+'/turns',{text:'A ninth speech.'},'POST',409);
  const early=await a.call('/sessions',{domain:'Other',mode:'debate',topic:'Should schools restrict phone use during lessons?',
    side:'For',numPoints:3},'POST',201);
  speechStatus=429;
  await a.call('/sessions/'+early._id+'/turns',{text:'Here are my opening remarks.'},'POST',202);
  const fallback=await idle(a,early._id,true);
  assert.equal(fallback.turns[1].generated,false);
  assert.match(fallback.turns[1].text,/Here are my opening remarks/);
  assert.match(fallback.turns[1].text,/^I oppose the motion/);
  speechStatus=200;
  const retried=await a.call('/sessions/'+early._id+'/retry-speech',{});
  assert.equal(retried._id,fallback.turns[1]._id);
  assert.equal(retried.generated,true);
  await idle(a,early._id,true);
  await a.call('/sessions/'+early._id+'/finish',{},'POST',202);
  const ended=await idle(a,early._id,true);
  assert.equal(ended.session.debateVerdict.endedEarly,true);
  assert.equal(ended.turns.length,2);
  const friendsDebate=await a.call('/sessions',{domain:'Other',mode:'debate',topic:'Should schools restrict phone use during lessons?',
    side:'Against',friendId:beta._id,numPoints:2},'POST',201);
  assert.equal(friendsDebate.status,'waiting');
  assert.equal(friendsDebate.aiEnabled,false);
  assert.ok((await b.call('/directory')).some(row=>row.sessionId===friendsDebate._id&&row.invite));
  await c.call('/sessions/'+friendsDebate._id+'/join',{},'POST',404);
  const acceptedInvite=await b.call('/sessions/'+friendsDebate._id+'/join',{});
  assert.equal(acceptedInvite.side,'For');
  await a.call('/sessions/'+friendsDebate._id+'/turns',{text:'It is not my turn.'},'POST',409);
  const friendOpening=await b.call('/sessions/'+friendsDebate._id+'/turns',{text:'I support the motion for classroom focus.'},'POST',202);
  await idle(b,friendsDebate._id);
  const hostOpening=await a.call('/sessions/'+friendsDebate._id+'/turns',{text:'I oppose the motion because teachers need discretion.'},'POST',202);
  await idle(a,friendsDebate._id,true);
  await a.call('/sessions/'+friendsDebate._id+'/finish',{},'POST',202);
  const hostReport=await idle(a,friendsDebate._id,true);
  const friendReport=await b.call('/sessions/'+friendsDebate._id);
  assert.deepEqual(hostReport.turns.map(turn=>turn.role),['user','user']);
  assert.deepEqual(hostReport.scores.map(row=>row.turnId),[hostOpening._id]);
  assert.deepEqual(friendReport.scores.map(row=>row.turnId),[friendOpening._id]);
  assert.equal(friendReport.session.status,'complete');
  for(const [account,friend] of [[c,gamma],[d,delta]]){
    const request=await a.call('/connections',{userId:friend._id},'POST',201);
    await account.call('/connections/'+request._id+'/accept',{});
  }
  const teamSetup={domain:'Other',mode:'debate',topic:'Should schools restrict phone use during lessons?',
    side:'Against',friendId:beta._id,teammateId:gamma._id,secondOpponentId:delta._id,numPoints:3};
  await a.call('/sessions',{...teamSetup,secondOpponentId:beta._id},'POST',400);
  const teams=await a.call('/sessions',teamSetup,'POST',201);
  const teamPath='/sessions/'+teams._id;
  assert.equal(teams.maxParticipants,4);
  assert.equal((await c.call('/directory')).some(row=>row.sessionId===teams._id&&row.invite),true);
  assert.equal((await c.call(teamPath+'/join',{})).side,'Against');
  assert.equal((await b.call(teamPath+'/join',{})).session.status,'waiting');
  await b.call(teamPath+'/turns',{text:'Wait for all four players.'},'POST',409);
  assert.equal((await d.call(teamPath+'/join',{})).session.status,'active');
  await d.call(teamPath+'/turns',{text:'My teammate speaks first.'},'POST',409);
  const speechOrder=[[b,beta],[a,alpha],[d,delta],[c,gamma],[b,beta],[a,alpha],[c,gamma],[d,delta]];
  for(const [index,[account,person]] of speechOrder.entries()){
    const turn=await account.call(teamPath+'/turns',{text:'Here are my remarks about classroom rules.'},'POST',202);
    assert.deepEqual([turn.speechNumber,turn.userId],[index+1,person._id]);
    await idle(account,teams._id,index===7);
  }
  for(const account of [a,b,c,d]){
    const report=await account.call(teamPath);
    assert.equal(report.session.status,'complete');
    assert.equal(report.turns.every(turn=>turn.role==='user'),true);
    assert.equal(report.scores.length,2);
    assert.equal(new Set(report.scores.map(row=>report.turns.find(turn=>turn._id===row.turnId).userId)).size,1);
  }
  searchStatus=503;
  const before=state.turns.filter(t=>t.role==='ai').length;
  const failed=once(sb,'session:error');
  await b.call('/sessions/'+gd._id+'/turns',{text:'What if demand changes?'},'POST',202);
  assert.match((await failed)[0].error,/Tavily Search returned HTTP 503/);
  state=await idle(b,gd._id);
  assert.equal(state.turns.filter(t=>t.role==='ai').length,before);
  await c.call('/connections/'+connection._id,{},'DELETE',404);
  await b.call('/connections/'+connection._id,{},'DELETE');
  await b.call('/sessions/'+structured._id,undefined,'GET',404);
  await b.call('/chat/'+alpha._id,undefined,'GET',404);
  await b.call('/chat/'+alpha._id,{text:'No longer friends'},'POST',403);
  await b.call('/connections',{userId:alpha._id},'POST',201);
  await b.call('/auth/logout',{});
  await b.call('/me',undefined,'GET',401);
  console.log('ThinkArena smoke passed: auth, rotation, ownership, public joins, team limits, shared contributions, AI-off debate, GD capacity, session history, scoring, interruption and chat.');
}finally{
  for(const socket of sockets)socket.disconnect();
  if(child.exitCode===null){const closed=once(child,'close');child.kill();await closed;}
  provider.close();
  await rm(dir,{recursive:true,force:true});
}
