'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import Link from 'next/link';
import {usePathname,useRouter} from 'next/navigation';
import {io} from 'socket.io-client';
import PracticeMedia from './media';
import {debateSpeech, debateCriteria, friendDebateSide, friendDebateSpeaker} from '../shared/debate.mjs';

const labels={learning:'Socratic Learning',debate:'Debate',gd:'Group Discussion'};
const details={learning:'Unpack a concept through guided questions.',debate:'Build, rebut and weigh arguments in an eight-speech debate.',gd:'Discuss alongside four AI perspectives and interject at any time.'};
const topics={Economics:['Does raising interest rates reduce inflation?','Should governments cap food prices?'],Finance:['Does diversification reduce portfolio risk?','Should beginners invest in index funds?'],Football:['Has VAR improved football?','Should football use a salary cap?'],Cricket:['Should cricket change the powerplay rules?','Should the IPL keep the Impact Player rule?']};
let refreshing;
class HttpError extends Error{constructor(message,status){super(message);this.status=status;}}
async function api(path,data,method='POST',retry=true){
  const response=await fetch('/api'+path,data===undefined?undefined:{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  if(response.status===401 && retry && !path.startsWith('/auth/')){
    refreshing ||= api('/auth/refresh',{},'POST',false).finally(()=>{refreshing=null;});
    try{await refreshing;}catch{throw new HttpError('Sign in to continue.',401);}
    return api(path,data,method,false);
  }
  const payload=await response.json().catch(()=>({error:'Request failed.'}));
  if(!response.ok)throw new HttpError(payload.error || 'Request failed.',response.status);
  return payload;
}
function Logo(){return <Link className="logo" href="/"><span className="logo-icon">◈</span>ThinkArena</Link>;}
function Notice({error}){return error?<p className="notice" role="alert">{error}</p>:null;}
const upsert=(rows,item)=>rows.some(r=>r._id===item._id)?rows.map(r=>r._id===item._id?item:r):[...rows,item];
const date=at=>new Date(at).toLocaleDateString();
function useData(path){
  const [data,setData]=useState(null),[error,setError]=useState('');
  const reload=useCallback(async()=>{if(!path)return;try{setData(await api(path));setError('');}catch(e){setError(e.message);}},[path]);
  useEffect(()=>{void reload();},[reload]);
  return {data,error,reload};
}
function Header({user,onLogin}){
  const [dark,setDark]=useState(true);
  const router=useRouter();
  useEffect(()=>{const mode=localStorage.getItem('thinkarena-theme') || 'dark';document.documentElement.dataset.theme=mode;setDark(mode==='dark');},[]);
  const toggle=()=>{const mode=dark?'light':'dark';document.documentElement.dataset.theme=mode;localStorage.setItem('thinkarena-theme',mode);setDark(!dark);};
  return <header className="navbar"><Logo/><nav aria-label="Main navigation">
    {user&&<><Link href="/dashboard">Dashboard</Link><Link href="/directory">Directory</Link><Link href="/chat">Chats</Link><Link href="/profile">Profile</Link></>}
    <Link href="/benchmark">Benchmark</Link>
    <button onClick={toggle} aria-label={dark?'Use light theme':'Use dark theme'}>{dark?'☀':'☾'}</button>
    {user?<button onClick={async()=>{await api('/auth/logout',{});onLogin(null);router.push('/');}}>Sign out</button>:<Link className="action compact" href="/login">Sign in</Link>}
  </nav></header>;
}
function Landing({user}){
  return <>
    <section className="hero"><div className="hero-content">
      <div className="domains"><span>Economics</span><span>Finance</span><span>Football</span><span>Cricket</span></div>
      <h1>Think. Debate.<br/><em>Learn.</em></h1>
      <p>Challenge your thinking with AI debates, group discussions, and a Socratic coach that helps you find your own answer.</p>
      <div className="actions"><Link className="action" href={user?'/modes':'/signup'}>Enter ThinkArena ↗</Link><Link className="secondary" href="/benchmark">Model benchmark</Link></div>
    </div><div className="hero-visual" aria-hidden="true"><div className="halo"/><div className="diagram">
      <div className="orbit-node coach-node">Socratic coach</div><div className="orbit-node opponent-node">AI opponents</div><div className="orbit-node evidence-node">Evidence checks</div><div className="diagram-core">◈</div>
    </div></div></section>
    <section className="cards">{Object.keys(labels).map((mode,i)=><article className="panel feature" key={mode}><span className="symbol">{['◇','⚔','◎'][i]}</span><h2>{labels[mode]}</h2><p>{details[mode]}</p><Link href={user?'/modes?mode='+mode:'/signup'}>Start practice ↗</Link></article>)}</section>
  </>;
}
function Auth({page,onLogin}){
  const [error,setError]=useState(''),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
  const router=useRouter();
  const {data:options}=useData('/auth/options');
  const googleButton=useRef(null);
  const token=()=>new URLSearchParams(window.location.search).get('token') || '';
  const googleCallback=useCallback(async({credential})=>{try{const user=await api('/auth/google',{credential});onLogin(user);router.push('/dashboard');}catch(e){setError(e.message);}},[onLogin,router]);
  useEffect(()=>{
    if(!options?.googleClientId || !['login','signup'].includes(page))return;
    const init=()=>{if(window.google?.accounts && googleButton.current){window.google.accounts.id.initialize({client_id:options.googleClientId,callback:googleCallback});googleButton.current.replaceChildren();window.google.accounts.id.renderButton(googleButton.current,{theme:'outline',size:'large'});}};
    if(window.google?.accounts){init();return;}
    const script=document.createElement('script');script.src='https://accounts.google.com/gsi/client';script.async=true;script.onload=init;document.head.append(script);
    return ()=>{script.onload=null;};
  },[options,page,googleCallback]);
  async function submit(e){
    e.preventDefault();setBusy(true);setError('');setMessage('');
    try{
      const input=Object.fromEntries(new FormData(e.currentTarget));
      if(['reset','verify'].includes(page))input.token=token();
      const result=await api('/auth/'+page,input);
      if(result._id){onLogin(result);router.push('/dashboard');}
      else if(result.verificationRequired)setMessage('Check your email for the ThinkArena verification link.');
      else setMessage({forgot:'If the account exists, a reset link has been sent.',reset:'Password updated. You can sign in now.',verify:'Email verified. You can sign in now.'}[page] || 'Done.');
    }catch(e){setError(e.message);}finally{setBusy(false);}
  }
  const title={login:'Welcome back',signup:'Create your account',forgot:'Reset your password',reset:'Choose a new password',verify:'Verify your email'}[page];
  return <section className="panel narrow"><h1>{title}</h1>
    <p>{page==='signup'?'Start practising in ThinkArena.':'ThinkArena · Think. Debate. Learn.'}</p>
    <form className="stack" onSubmit={submit}>
      {page==='signup'&&<label>Display name<input required minLength={2} maxLength={60} name="name" autoComplete="name"/></label>}
      {['signup','login','forgot'].includes(page)&&<label>Email<input required type="email" name="email" autoComplete="email"/></label>}
      {['signup','login','reset'].includes(page)&&<label>Password<input required minLength={8} type="password" name="password" autoComplete={page==='login'?'current-password':'new-password'}/></label>}
      <button className="action" disabled={busy}>{busy?'Working…':{login:'Sign in',signup:'Create account',forgot:'Send reset link',reset:'Save password',verify:'Verify email'}[page]}</button>
    </form><Notice error={error}/>{message&&<p role="status">{message}</p>}
    <div ref={googleButton} className="google"/>
    <div className="actions">{page!=='login'&&<Link href="/login">Sign in</Link>}{page==='login'&&<><Link href="/signup">Create account</Link><Link href="/forgot">Forgot password?</Link></>}</div>
    {page==='forgot'&&options&&!options.emailEnabled&&<p className="small">Email delivery is not configured.</p>}
  </section>;
}
function Dashboard({user}){
  const {data,error}=useData('/sessions');
  const health=useData('/health').data;
  return <><div className="heading"><div><div className="kicker">PRACTICE DASHBOARD</div><h1>Welcome, {user.name}.</h1><p>Pick up a session or start a new challenge.</p></div><Link className="action" href="/modes">New session ↗</Link></div>
    {health&&<p className="statusline">{health.search?'Live search configured':'Tavily Search key required'} · {health.model?'LLM configured':'AI API key required'} · {health.persistence}</p>}
    <section className="panel"><h2>Session history</h2><Notice error={error}/>{data?.length?<div className="rowlist">{data.filter(s=>!s.parentId || s.status!=='complete').map(s=><div key={s._id}><Link href={'/session/'+s._id}><strong>{s.topic}</strong><small>{s.domain} · {labels[s.mode]} · {s.status} · {date(s.at)}</small></Link><Link href={'/report/'+s._id}>Report ↗</Link></div>)}</div>:<p>No sessions yet.</p>}</section></>;
}
function Modes(){
  const [mode,setMode]=useState('learning');
  const [domain,setDomain]=useState('Economics');
  const [topic,setTopic]=useState('');
  const [side,setSide]=useState('For');
  const [opponent,setOpponent]=useState('ai');
  const [friendId,setFriendId]=useState('');
  const [teamSize,setTeamSize]=useState(1);
  const [teammateId,setTeammateId]=useState('');
  const [secondOpponentId,setSecondOpponentId]=useState('');
  const [numPoints,setNumPoints]=useState(3);
  const [maxParticipants,setMaxParticipants]=useState(8);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const debate=mode==='debate';
  const withFriend=debate&&opponent==='friend';
  const {data:connections,error:friendError}=useData(withFriend?'/connections':null);
  const friends=connections?.filter(connection=>connection.status==='accepted') || [];
  const inviteSlots=teamSize===2?[
    ['Your teammate',teammateId,setTeammateId],
    ['First opponent',friendId,setFriendId],
    ['Second opponent',secondOpponentId,setSecondOpponentId],
  ]:[['Opponent',friendId,setFriendId]];
  const readyToInvite=inviteSlots.every(([,id])=>Boolean(id));
  const router=useRouter();
  useEffect(()=>{const selected=new URLSearchParams(window.location.search).get('mode');if(labels[selected])setMode(selected);},[]);
  function chooseMode(selected){
    setMode(selected);
    if(selected!=='debate'&&domain==='Other')setDomain('Economics');
  }
  async function submit(event){
    event.preventDefault();
    setError('');
    setBusy(true);
    try{
      const settings=debate?{side,numPoints:Number(numPoints),aiEnabled:!withFriend,
        ...(withFriend?{friendId,...(teamSize===2?{teammateId,secondOpponentId}:{})}:{})}
        :mode==='gd'?{maxParticipants:Number(maxParticipants)}:{};
      const session=await api('/sessions',{mode,domain:domain==='Other'&&!debate?'Economics':domain,topic,...settings});
      router.push('/session/'+session._id);
    }catch(error){setError(error.message);}
    finally{setBusy(false);}
  }
  return <><div className="heading"><div><h1>{debate?'Set up a debate':'Choose your arena'}</h1></div></div>
    <div className="cards">{Object.keys(labels).map(key=><button key={key} className={'panel choice '+(mode===key?'selected':'')} onClick={()=>chooseMode(key)} aria-pressed={mode===key}><strong>{labels[key]}</strong><small>{details[key]}</small></button>)}</div>
    <form className="panel stack setup" onSubmit={submit}>
      {debate&&<fieldset className="setup-grid debate-options"><legend>Opponent</legend>
        <button type="button" className={'panel choice '+(!withFriend?'selected':'')} aria-pressed={!withFriend} onClick={()=>setOpponent('ai')}><strong>Debate with AI</strong><small>One-on-one against the AI</small></button>
        <button type="button" className={'panel choice '+(withFriend?'selected':'')} aria-pressed={withFriend} onClick={()=>setOpponent('friend')}><strong>Debate with friends</strong><small>1v1 or 2v2, judged by AI</small></button>
      </fieldset>}
      {withFriend&&<>
        <label>Team size<select value={teamSize} onChange={event=>{
          setTeamSize(Number(event.target.value));setTeammateId('');setSecondOpponentId('');
        }}><option value={1}>1v1</option><option value={2}>2v2</option></select></label>
        {inviteSlots.map(([label,selected,setSelected])=><label key={label}>{label}<select required value={selected} onChange={event=>setSelected(event.target.value)}>
          <option value="">Select a friend</option>{friends.filter(friend=>friend.other===selected||!inviteSlots.some(([,id])=>id===friend.other))
            .map(friend=><option key={friend.other} value={friend.other}>{friend.name}</option>)}
        </select></label>)}
        <Notice error={friendError}/>
        {connections&&friends.length<inviteSlots.length&&<p>{teamSize===2?'A 2v2 needs three accepted friends. ':'Add a friend to invite them. '}<Link href="/chat">Open Chats</Link></p>}
      </>}
      <label>Domain<select value={domain} onChange={event=>{setDomain(event.target.value);setTopic('');}}>{[...Object.keys(topics),...(debate?['Other']:[])].map(value=><option key={value}>{value}</option>)}</select></label>
      <label>{debate?'Motion':'Topic'}<input required minLength={4} maxLength={180} value={topic} onChange={event=>setTopic(event.target.value)} placeholder={debate?'Enter a statement you can support or oppose':'Enter a topic in this domain'}/></label>
      <div className="chips">{(topics[domain] || []).map(item=><button key={item} type="button" onClick={()=>setTopic(item)}>{item}</button>)}</div>
      {debate&&<><label>Your side<select value={side} onChange={event=>setSide(event.target.value)}><option value="For">Proposition</option><option value="Against">Opposition</option></select></label>
        <details><summary>Speech settings</summary><label>Main arguments per side<input type="number" min="1" max="10" required value={numPoints} onChange={event=>setNumPoints(event.target.value)}/></label></details></>}
      {mode==='gd'&&<label>Maximum unique participants (including you)<input type="number" min="2" max="20" required value={maxParticipants} onChange={event=>setMaxParticipants(event.target.value)}/></label>}
      <Notice error={error}/><button className="action" disabled={busy||(withFriend&&!readyToInvite)}>{busy?'Creating session…':withFriend?(teamSize===2?'Send invitations':'Send invitation'):debate?'Start debate':'Start '+labels[mode]}</button>
    </form></>;
}
const verdictName={true:'SUPPORTED',false:'REFUTED',partial:'PARTLY SUPPORTED',unverifiable:'NOT ENOUGH INFO'};
const confidenceLabel=value=>value>=0.85?'high':value>=0.6?'medium':'low';
function EvidencePassage({item}){
  return <><a href={item.url} target="_blank" rel="noreferrer">{item.title}</a> · {item.date||'Date unavailable'}<blockquote>{item.quote}</blockquote></>;
}
function FactCard({fact,onLearn,onDispute}){
  return <div className={'fact fact-'+fact.verdict}><strong>{verdictName[fact.verdict]}</strong><p>{fact.claim}</p>
    <small>Confidence {confidenceLabel(fact.confidence)} · as of {fact.asOf}</small>
    <p>{fact.explanation}</p>
    {Boolean(fact.evidence?.length)&&<ul>{fact.evidence.map(item=><li key={item.url}><EvidencePassage item={item}/></li>)}</ul>}
    {fact.evidence&&<p className="small"><strong>Conflicts and notes</strong> {fact.conflicts||'None reported.'}</p>}
    {fact.correction&&<p><b>Correction</b> {fact.correction}</p>}
    {fact.dispute&&<div>
      <h4>Submitted page · {verdictName[fact.dispute.verdict]}</h4>
      <p>{fact.dispute.explanation}</p>
      {fact.dispute.evidence?<EvidencePassage item={fact.dispute.evidence}/>:<a href={fact.dispute.url} target="_blank" rel="noreferrer">Submitted link ↗</a>}
    </div>}
    <div className="actions">{fact.source_url&&!fact.evidence&&<a href={fact.source_url} target="_blank" rel="noreferrer">Source ↗</a>}
      {onLearn&&<button onClick={()=>onLearn(fact.claim)}>Learn why</button>}
      {onDispute&&<button onClick={()=>onDispute(fact)}>Dispute</button>}</div></div>;
}
function Room({id,socket,user}){
  const {data,error:loadError,reload}=useData('/sessions/'+id);
  const {data:connections,reload:reloadConnections}=useData('/connections');
  const health=useData('/health').data;
  const [room,setRoom]=useState(null),[turns,setTurns]=useState([]),[facts,setFacts]=useState([]),[members,setMembers]=useState([]),[participantCount,setParticipantCount]=useState(1),[sideCounts,setSideCounts]=useState({forCount:1,againstCount:0}),[draft,setDraft]=useState(''),[error,setError]=useState(''),[pending,setPending]=useState(false),[working,setWorking]=useState(false),[offer,setOffer]=useState(''),[dispute,setDispute]=useState(null),[spoken,setSpoken]=useState(null);
  const measurements=useRef({}),locked=useRef(false),lastSent=useRef(Date.now());
  const [submittedTurns,setSubmittedTurns]=useState(0);
  const [preview,setPreview]=useState([]),[checksOn,setChecksOn]=useState(false);
  const previewId=useRef(''), restored=useRef(false), hesitationRound=useRef(-1);
  const resumedSpeech=useRef(null);
  const transcriptPanel=useRef(null);
  const latestSpeech=turns.reduce((latest,turn)=>turn.speechNumber>(latest?.speechNumber||0)?turn:latest,null);
  useEffect(()=>{
    if(latestSpeech?.role==='ai'&&transcriptPanel.current){
      const speech=transcriptPanel.current.querySelector('[data-speech-number="'+latestSpeech.speechNumber+'"]');
      if(speech)transcriptPanel.current.scrollTop=speech.offsetTop-transcriptPanel.current.offsetTop;
    }
  },[latestSpeech?._id,latestSpeech?.text]);
  const completeDraft=draft.trim().match(/^.*[.!?](?=\s|$)/s)?.[0] || '';
  useEffect(()=>{
    setPreview([]);
    previewId.current='';
    if(!checksOn || !completeDraft || room?.status!=='active' || room.mode!=='gd')return;
    const timer=setTimeout(async()=>{
      const requestId=crypto.randomUUID();
      previewId.current=requestId;
      try{
        const results=await api('/sessions/'+id+'/preview',{text:completeDraft,previewId:requestId});
        if(previewId.current===requestId)setPreview(results);
      }catch{ /* The submitted turn will still receive evidence checks. */ }
    },1350);
    return ()=>{clearTimeout(timer);previewId.current='';};
  },[checksOn,completeDraft,id,room?.status,room?.mode]);
  const router=useRouter();
  useEffect(()=>{
    if(!data)return;
    if(!restored.current && data.session.status==='active' && data.session.draftBackup)setDraft(data.session.draftBackup);
    restored.current=true;
    setRoom(data.session);setTurns(data.turns);setFacts(data.facts);setMembers(data.members||[]);setParticipantCount(data.participantCount||1);setSideCounts({forCount:data.forCount||0,againstCount:data.againstCount||0});setWorking(data.busy);
  },[data]);
  const currentRound=room?.round;
  const activePractice=room?.status==='active' && room?.mode==='gd';
  useEffect(()=>{
    if(!activePractice || working || !draft.trim() || hesitationRound.current===currentRound)return;
    const timer=setTimeout(()=>{
      hesitationRound.current=currentRound;
      setOffer(previous=>previous || room.topic);
    },22000);
    return ()=>clearTimeout(timer);
  },[activePractice,working,draft,currentRound,room?.topic]);
  useEffect(()=>{
    if(!socket||data?.spectating)return;
    const join=()=>socket.timeout(3500).emit('session:join',id,(err,result)=>{if(!err && result.ok)void reload();});
    const bot=t=>{if(t.sessionId===id){setTurns(r=>upsert(r,t));setSpoken(t);}};
    const userTurn=t=>{if(t.sessionId===id)setTurns(r=>upsert(r,t));};
    const fact=f=>{if(f.sessionId===id)setFacts(r=>upsert(r,f));};
    const state=r=>{if(r._id===id)setRoom(r);};
    const idle=r=>{if(r.sessionId===id){setWorking(false);void reload();}};
    const suggest=o=>{if(o.sessionId===id)setOffer(o.concept);};
    const fail=e=>{if(e.sessionId===id)setError(e.error);};
    const people=e=>{if(e.sessionId===id){setMembers(e.members||[]);void reload();}};
    const previewFact=f=>{if(f.sessionId===id && f.previewId===previewId.current)setPreview(rows=>upsert(rows.map(r=>({...r,_id:r.claimId})),{...f,_id:f.claimId}));};
    const reviewed=r=>{if(r.sessionId===id)void reload();};
    const events={'connect':join,'fact:preview':previewFact,'turn:user':userTurn,'turn:reply':bot,'fact:result':fact,'session:state':state,'session:idle':idle,'session:reviewed':reviewed,'session:offer':suggest,'session:error':fail,'session:members':people,'connection:changed':reloadConnections};
    for(const [name,fn] of Object.entries(events))socket.on(name,fn);
    if(socket.connected)join();
    return ()=>{for(const [name,fn] of Object.entries(events))socket.off(name,fn);socket.emit('session:leave');};
  },[id,socket,reload,reloadConnections,data?.spectating]);
  useEffect(()=>{
    if(!working&&!data?.reviewing&&!data?.spectating&&!data?.session.friendId)return;
    const timer=setInterval(()=>{void reload();},2500);
    return ()=>clearInterval(timer);
  },[working,data?.reviewing,data?.spectating,data?.session.friendId,reload]);
  useEffect(()=>{
    if(!data||data.session.friendId||data.spectating||data.busy||data.session.status!=='active'||data.session.userId!==user?._id||!data.session.numPoints)return;
    const next=debateSpeech(data.turns.filter(turn=>turn.speechNumber).length+1,data.session.numPoints);
    if(!next||next.side===data.session.side||resumedSpeech.current===next.number)return;
    resumedSpeech.current=next.number;
    setWorking(true);
    api('/sessions/'+id+'/advance',{}).then(reload).catch(error=>{
      setWorking(false);
      setError(error.message);
    });
  },[data,id,reload,user?._id]);
  if(data?.spectating)return <section className="panel">
    <div className="split"><h1>{loadError?'Live debate unavailable':data.session.topic}</h1><Link href="/directory">Live directory</Link></div>
    {loadError?<Notice error={loadError}/>:<>
      <p>{data.session.status==='active'?'Watching live':'Debate ended'} · Read-only</p>
      {data.turns.length===0&&<p>Waiting for the opening speech.</p>}
      <div className="transcript" aria-live="polite">{data.turns.map(turn=><article key={turn._id} className={'turn '+turn.role}>
        <small>Speech {turn.speechNumber} · {debateSpeech(turn.speechNumber,data.session.numPoints)?.label} · {turn.speaker}{turn.role==='ai'&&!turn.generated?' · Practice fallback':''}</small>
        <p>{turn.text}</p>
      </article>)}</div>
    </>}
  </section>;
  if(!room)return <section className="panel"><Notice error={loadError}/>{!loadError&&'Loading session…'}</section>;
  async function send(e){
    e.preventDefault();if(locked.current || !draft.trim())return;
    locked.current=true;setPending(true);setError('');setWorking(true);
    window.speechSynthesis?.cancel();
    try{
      const turn=await api('/sessions/'+id+'/turns',{text:draft,metrics:measurements.current,secondsIdle:Math.min(3600,(Date.now()-lastSent.current)/1000)});
      setTurns(r=>upsert(r,turn));setDraft('');lastSent.current=Date.now();
      setSubmittedTurns(count=>count+1);
      void reload();
    }catch(e){setError(e.message);void reload();}
    finally{locked.current=false;setPending(false);}
  }
  async function action(path,body={},method='POST'){
    setPending(true);setError('');
    try{
      const result=await api('/sessions/'+id+'/'+path,body,method);
      if(path==='handoff'||path==='resume')router.push('/session/'+result._id);
      else if(path==='join'){setRoom(result.session);socket?.emit('session:join',id);void reload();}
      else if(path==='retry-speech'){setTurns(current=>upsert(current,result));setSpoken(result);void reload();}
      else if((path==='finish'&&result.finishing)||(path==='advance'&&result.working)){setWorking(true);void reload();}
      else setRoom(result);
    }catch(e){setError(e.message);}finally{setPending(false);}
  }
  async function checkDispute(e){
    e.preventDefault();setPending(true);
    try{const {url}=Object.fromEntries(new FormData(e.currentTarget));const result=await api('/facts/'+dispute.claimId+'/dispute',{url});setFacts(r=>upsert(r,result));setDispute(null);}
    catch(e){setError(e.message);}
    finally{setPending(false);}
  }
  async function connect(userId){
    const existing=connections?.find(item=>item.other===userId);
    try{
      if(existing?.status==='pending'&&existing.to===user?._id)await api('/connections/'+existing._id+'/accept',{});
      else if(!existing)await api('/connections',{userId});
      await reloadConnections();
    }catch(e){setError(e.message);}
  }
  const round=['Opening','Rebuttal','Closing'][Math.min(room.round,2)];
  const ownsRoom=room.userId===user?._id;
  const isDebate=room.mode==='debate';
  const friendDebate=Boolean(room.friendId);
  const fixed=Number.isInteger(room.numPoints)&&isDebate&&(room.aiEnabled!==false||friendDebate);
  const fixedSide=friendDebate?friendDebateSide(room,user._id):room.side;
  const nextSpeech=fixed?debateSpeech(turns.filter(turn=>turn.speechNumber).length+1,room.numPoints):null;
  const assignedFriend=friendDebate?friendDebateSpeaker(room,nextSpeech):null;
  const canSpeak=!fixed||(friendDebate?assignedFriend===user._id:nextSpeech?.side===fixedSide);
  const assignedName=members.find(person=>person.userId===assignedFriend)?.name;
  const mySide=members.find(person=>person.userId===user?._id)?.side || (ownsRoom?room.side:null);
  return <><div className="heading"><div><div className="kicker">{room.domain} / {labels[room.mode]}</div><h1>{room.topic}</h1><p>{room.status} · {friendDebate?`Friends debate · You: ${fixedSide==='For'?'Proposition':'Opposition'}`:fixed?`Eight-speech AI debate · ${room.side==='For'?'You: Proposition · AI: Opposition':'You: Opposition · AI: Proposition'}`:room.mode==='debate'?`${room.aiEnabled===false?'Human debate':'AI opponent'} · ${room.aiEnabled===false?'':round+' · '}Your side: ${mySide || 'joining'}`:room.mode==='gd'?'Skeptic · Analyst · Moderator · Practitioner':'One question at a time'}</p>{!fixed&&<p className="small">Joined {participantCount}/{room.maxParticipants||8}{room.mode==='debate'?` · For ${sideCounts.forCount}/${room.forLimit||4} · Against ${sideCounts.againstCount}/${room.againstLimit||4}`:''}</p>}</div><Link className="secondary" href={'/report/'+id}>Score report ↗</Link></div>
    <div className="room-grid"><section className="panel">
      <div className="split"><h2>Transcript</h2>{ownsRoom&&fixed&&<label className="inline"><input type="checkbox" checked={Boolean(room.friendsWatching)} onChange={e=>action('watching',{enabled:e.target.checked},'PATCH')}/>Let friends watch live</label>}{ownsRoom&&!fixed&&<label className="inline"><input type="checkbox" checked={room.publicStatus} onChange={e=>action('privacy',{publicStatus:e.target.checked},'PATCH')}/>Public status</label>}</div>
      <div className={room.mode==='learning'?'transcript learning-transcript':'transcript'} ref={transcriptPanel} aria-live="polite">{!turns.length&&!fixed&&<p>{room.mode==='learning'?'What do you already know about this topic?':room.mode==='debate'?'State your position and one reason for it.':'Share an opening view to begin the discussion.'}</p>}
        {[...turns].sort((a,b)=>fixed?a.speechNumber-b.speechNumber:a.at-b.at).map(turn=><article key={turn._id} data-speech-number={turn.speechNumber} className={'turn '+turn.role}><small>{turn.speechNumber&&`Speech ${turn.speechNumber} · ${debateSpeech(turn.speechNumber,room.numPoints)?.label} · `}{turn.role==='user'&&turn.userId===user?._id?'You':turn.speaker}{fixed&&turn.role==='ai'&&!turn.generated&&' · Practice fallback'}{turn.role==='ai'&&!fixed&&room.mode!=='learning'&&' · '+(turn.generated?turn.grounding:'previous session reply')}</small><p>{turn.text}</p>{room.mode==='gd'&&facts.filter(f=>f.turnId===turn._id).map(f=><FactCard key={f._id} fact={f} onLearn={room.mode!=='learning'?setOffer:null} onDispute={setDispute}/>)}{turn.citations?.length>0&&<div className="chips">{turn.citations.map(c=><a key={c.id} href={c.url} target="_blank" rel="noreferrer" title={c.text}>{c.title}</a>)}</div>}</article>)}
        {working&&<small role="status">{friendDebate?'Saving speech…':fixed?'Waiting for the next AI speech…':room.mode==='learning'?'Tutor is responding…':'Analyzing turn and checking evidence…'}</small>}
      </div>
      <Notice error={error||loadError}/>
      {fixed&&!friendDebate&&ownsRoom&&room.status==='active'&&latestSpeech?.role==='ai'&&latestSpeech.generated===false&&
        <button type="button" disabled={working||pending||data?.reviewing} onClick={()=>action('retry-speech')}>Retry AI speech</button>}
      {!isDebate&&offer&&ownsRoom&&<div className="handoff"><strong>Switch to Learning mode?</strong><p>{offer}</p><div className="actions"><button className="action compact" disabled={working||pending||room.status==='paused'} onClick={()=>action('handoff',{concept:offer.slice(0,300),draft})}>Practice with the coach</button><button onClick={()=>setOffer('')}>Dismiss</button></div></div>}
      {friendDebate&&room.status==='waiting'&&<div className="actions">
        {ownsRoom||data?.inviteAccepted?<p>{participantCount} of {room.maxParticipants} players ready. Invitations are under Live sessions.</p>:<button className="action" type="button" disabled={pending} onClick={()=>action('join')}>Accept debate invitation</button>}
      </div>}
      {fixed&&room.status==='active'&&nextSpeech&&<section className="handoff">
        <strong>Speech {nextSpeech.number} of 8 · {nextSpeech.label}</strong>
        <p>{canSpeak?'Your speech. ':friendDebate?(assignedName?assignedName+' is up. ':nextSpeech.side===fixedSide?'Your teammate is up. ':'The other team is up. '):'AI opponent’s speech. '}{nextSpeech.rule}</p>
        {nextSpeech.kind==='constructive'&&<p>New main arguments · {nextSpeech.newPoints}</p>}
      </section>}
      {fixed&&!friendDebate&&!working&&!pending&&(room.status==='active'&&!canSpeak)&&
        <button type="button" onClick={()=>action('advance')}>Continue debate</button>}
      {room.mode==='gd'&&dispute&&<form className="stack handoff" onSubmit={checkDispute}><label>Counter-source URL<input name="url" type="url" placeholder="https://…" required/></label><div className="actions"><button className="action compact" disabled={pending}>Re-check claim</button><button type="button" onClick={()=>setDispute(null)}>Cancel</button></div></form>}
      {room.status==='active'&&<form onSubmit={send} className="stack composer"><label>Your contribution<textarea rows={3} value={draft} maxLength={2500} onChange={e=>setDraft(e.target.value)} placeholder="Write or transcribe your point…"/></label>
        {room.mode==='gd'&&<><label className="inline"><input type="checkbox" checked={checksOn} onChange={e=>setChecksOn(e.target.checked)}/>Check completed draft sentences live</label>{preview.map(f=><FactCard key={f.claimId} fact={f} onLearn={room.mode!=='learning'?setOffer:null}/>)}</>}<div className="actions"><button className="action" disabled={pending||!canSpeak||(room.mode!=='gd'&&working)||!draft.trim()}>{working&&room.mode==='gd'?'Interject':fixed?'Submit speech':'Send turn'} ↗</button>{ownsRoom&&<button type="button" disabled={working||pending} onClick={()=>action('finish')}>{room.mode==='learning'?'Summarize learning':fixed?'End debate early':'End session'}</button>}</div>
      </form>}
      {room.parentId&&(room.mode!=='learning'||room.status==='complete')&&<button className="action compact" disabled={working||pending} onClick={()=>action('resume')}>Resume original session ↗</button>}
    </section><aside className="panel side">
      <section className="participant-list"><h2>People in this session</h2>{members.length?<div className="rowlist">{members.map(person=>{const relation=connections?.find(item=>item.other===person.userId);return <div key={person.userId}><span>{person.avatar&&<img className="avatar" src={person.avatar} referrerPolicy="no-referrer" alt=""/>}<strong>{person.name}{person.userId===user?._id?' (you)':''}</strong><small>{person.host?'Host':person.side?'Side: '+person.side:'Participant'}</small></span>{person.userId!==user?._id&&(relation?.status==='accepted'?<small>Connected</small>:relation?.status==='pending'?relation.to===user?._id?<button onClick={()=>connect(person.userId)}>Accept</button>:<small>Request sent</small>:<button onClick={()=>connect(person.userId)}>Add connection</button>)}</div>;})}</div>:<p>No one is in the room right now.</p>}</section>
      <h2>{isDebate?'Recording':'Practice tools'}</h2>
      <PracticeMedia spoken={spoken} whisper={health?.whisper} submittedTurns={submittedTurns} onText={text=>setDraft(d=>[d,text].filter(Boolean).join(' ').slice(0,2500))} onMetrics={m=>{measurements.current=m;}} onError={setError}/>
      {room.mode==='gd'&&<><h3>Evidence</h3><p>{facts.length?facts.length+' claims checked in this session.':'Checkable claims are marked in your transcript as results arrive.'}</p></>}
      <p className="small">Camera frames stay in your browser. Only estimated metrics are included with your submission.</p>
    </aside></div></>;
}
function Directory({socket}){
  const {data,error,reload}=useData('/directory');
  const [message,setMessage]=useState(''),[joining,setJoining]=useState('');
  const router=useRouter();
  useEffect(()=>{
    socket?.on('directory:changed',reload);
    socket?.on('connection:changed',reload);
    socket?.on('debate:invited',reload);
    const timer=setInterval(()=>void reload(),6000);
    return ()=>{socket?.off('directory:changed',reload);socket?.off('connection:changed',reload);socket?.off('debate:invited',reload);clearInterval(timer);};
  },[socket,reload]);
  async function join(row,side){
    setJoining(row.sessionId);setMessage('');
    try{await api('/sessions/'+row.sessionId+'/join',side?{side}:{});router.push('/session/'+row.sessionId);}
    catch(e){setMessage(e.message);void reload();}
    finally{setJoining('');}
  }
  return <><div className="heading"><div><div className="kicker">PRACTICE TOGETHER</div><h1>Live directory.</h1><p>Watch a friend’s live debate or join a public session.</p></div><Link className="secondary" href="/chat">Connections ↗</Link></div><section className="panel"><Notice error={error}/>{message&&<p role="status">{message}</p>}{data?.length?<div className="rowlist">{data.map(row=><div key={row.sessionId}><span>{row.avatar&&<img className="avatar" src={row.avatar} referrerPolicy="no-referrer" alt=""/>}<strong>{row.name}</strong><small>{labels[row.mode]} · {row.domain} · {row.topic}</small>{row.invite?<small>Debate invitation</small>:row.watch?<small>Friend’s debate · Live</small>:<small>{row.mode==='debate'?`AI opponent ${row.aiEnabled?'on':'off'} · For ${row.forCount}/${row.forLimit} · Against ${row.againstCount}/${row.againstLimit} · `:''}Joined {row.participantCount}/{row.participantLimit}</small>}</span><div className="actions">{row.invite?<Link className="action compact" href={'/session/'+row.sessionId}>View invitation</Link>:row.watch?<Link className="secondary compact" href={'/session/'+row.sessionId}>Watch live</Link>:row.mode==='debate'?row.joined?<button className="action compact" disabled={joining===row.sessionId} onClick={()=>join(row,row.memberSide)}>{joining===row.sessionId?'Joining…':`Rejoin ${row.memberSide}`}</button>:<>{['For','Against'].map(side=>{const count=side==='For'?row.forCount:row.againstCount,limit=side==='For'?row.forLimit:row.againstLimit;return <button key={side} className="action compact" disabled={joining===row.sessionId||row.participantCount>=row.participantLimit||count>=limit} onClick={()=>join(row,side)}>{joining===row.sessionId?'Joining…':`Join ${side}`}</button>;})}</>:<button className="action compact" disabled={joining===row.sessionId||(!row.joined&&row.participantCount>=row.participantLimit)} onClick={()=>join(row)}>{joining===row.sessionId?'Joining…':row.joined?'Rejoin discussion':'Join discussion'}</button>}</div></div>)}</div>:<p>No friends’ debates or public sessions are live.</p>}</section></>;
}
function ChatAvatar({person}){
  return person.avatar
    ? <img className="chat-avatar" src={person.avatar} alt="" referrerPolicy="no-referrer"/>
    : <span className="chat-avatar" aria-hidden="true">{person.name.charAt(0).toUpperCase()}</span>;
}

function Chat({user,socket,id}){
  const {data,error,reload}=useData('/connections');
  const friends=(data || []).filter(connection=>connection.status==='accepted');
  const incoming=(data || []).filter(connection=>connection.status==='pending'&&connection.to===user._id);
  const outgoing=(data || []).filter(connection=>connection.status==='pending'&&connection.from===user._id);
  const friend=friends.find(connection=>connection.other===id);
  const [email,setEmail]=useState('');
  const [requestError,setRequestError]=useState('');
  const [pending,setPending]=useState('');
  useEffect(()=>{
    socket?.on('connection:changed',reload);
    socket?.on('connect',reload);
    return ()=>{
      socket?.off('connection:changed',reload);
      socket?.off('connect',reload);
    };
  },[socket,reload]);

  async function changeRequest(path,body,key,method='POST'){
    setPending(key);
    setRequestError('');
    try {
      await api(path,body,method);
      if(key==='send')setEmail('');
    } catch(error){
      setRequestError(error.message);
    } finally {
      await reload();
      setPending('');
    }
  }

  return <><div className="heading"><h1>Chats</h1><Link className="secondary" href="/directory">Live sessions</Link></div>
    <div className={'chat-shell'+(friend?' chat-shell-active':'')}>
      <aside className="chat-sidebar">
        <form className="chat-request-form" onSubmit={event=>{
          event.preventDefault();
          void changeRequest('/connections',{email},'send');
        }}>
          <label htmlFor="friend-email">Add a friend</label>
          <div><input id="friend-email" type="email" required placeholder="Friend’s email address" value={email} onChange={event=>setEmail(event.target.value)}/>
            <button className="action compact" disabled={Boolean(pending)||!email.trim()}>{pending==='send'?'Sending…':'Send request'}</button></div>
        </form>
        <Notice error={error||requestError}/>
        {(incoming.length>0||outgoing.length>0)&&<section className="chat-list">
          <h2>Friend requests</h2>
          {incoming.map(request=><div className="chat-person" key={request._id}><ChatAvatar person={request}/><span>{request.name}<small>Incoming request</small></span>
            <button className="action compact" disabled={Boolean(pending)} onClick={()=>void changeRequest('/connections/'+request._id+'/accept',{},request._id)}>{pending===request._id?'Accepting…':'Accept'}</button></div>)}
          {outgoing.map(request=><div className="chat-person" key={request._id}><ChatAvatar person={request}/><span>{request.name}<small>Request sent</small></span></div>)}
        </section>}
        <section className="chat-list">
          <h2>Friends</h2>
          {friends.map(person=><div className="chat-friend-row" key={person._id}>
            <Link className="chat-person" href={'/chat/'+person.other} aria-current={person.other===id?'page':undefined}><ChatAvatar person={person}/><span>{person.name}</span></Link>
            <button type="button" className="secondary compact" disabled={Boolean(pending)} aria-label={'Remove '+person.name+' as a friend'} onClick={()=>{
              if(window.confirm('Remove '+person.name+' as a friend?'))void changeRequest('/connections/'+person._id,{},person._id,'DELETE');
            }}>Remove</button>
          </div>)}
          {data&&friends.length===0&&<p>No friends yet. Send a friend request to start a chat.</p>}
        </section>
      </aside>
      {friend?<ChatConversation key={friend.other} friend={friend} user={user} socket={socket}/>:<section className="chat-empty">
        <p>{id?(data?'Chat opens after the friend request is accepted.':'Loading chat…'):'Choose a friend to start chatting.'}</p>
      </section>}
    </div></>;
}

function ChatConversation({friend,user,socket}){
  const id=friend.other;
  const history=useData('/chat/'+id);
  const sessionHistory=useData('/connections/'+id+'/sessions');
  const [rows,setRows]=useState([]);
  const [draft,setDraft]=useState('');
  const [error,setError]=useState('');
  const [sending,setSending]=useState(false);
  const [connected,setConnected]=useState(Boolean(socket?.connected));
  const transcript=useRef(null);
  useEffect(()=>{
    if(history.data)setRows(current=>history.data.reduce(upsert,current));
  },[history.data]);
  useEffect(()=>{
    if(!socket)return;
    setConnected(socket.connected);
    function receive(message){
      if(message.to===id||message.from===id)setRows(current=>upsert(current,message));
    }
    function connect(){
      setConnected(true);
      void history.reload();
    }
    function disconnect(){setConnected(false);}
    socket.on('chat:message',receive);
    socket.on('connect',connect);
    socket.on('disconnect',disconnect);
    return ()=>{
      socket.off('chat:message',receive);
      socket.off('connect',connect);
      socket.off('disconnect',disconnect);
    };
  },[id,socket,history.reload]);
  useEffect(()=>{
    if(connected)return;
    const timer=setInterval(()=>void history.reload(),5000);
    return ()=>clearInterval(timer);
  },[connected,history.reload]);
  useEffect(()=>{
    if(transcript.current)transcript.current.scrollTop=transcript.current.scrollHeight;
  },[rows]);

  async function send(event){
    event.preventDefault();
    const text=draft.trim();
    if(!text||sending)return;
    setSending(true);
    setError('');
    try {
      const message=await api('/chat/'+id,{text});
      setRows(current=>upsert(current,message));
      setDraft(current=>current.trim()===text?'':current);
    } catch(error){
      setError(error.message);
      void history.reload();
    } finally {
      setSending(false);
    }
  }

  return <section className="chat-conversation" aria-label={'Chat with '+friend.name}>
    <header className="chat-person"><Link className="chat-back" href="/chat">‹ Chats</Link><ChatAvatar person={friend}/><h2>{friend.name}</h2></header>
    <div className="chat-transcript" ref={transcript} role="log" aria-label="Messages">
      {!history.data&&!history.error&&<p>Loading messages…</p>}
      {history.data&&rows.length===0&&<p>No messages yet.</p>}
      {[...rows].sort((a,b)=>a.at-b.at).map(message=><div className={'chat-bubble'+(message.from===user._id?' chat-bubble-mine':'')} key={message._id}>
        <p>{message.text}</p><time dateTime={new Date(message.at).toISOString()} title={date(message.at)}>{new Date(message.at).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'})}</time>
      </div>)}
    </div>
    <Notice error={error||history.error}/>
    <form className="chat-composer" onSubmit={send}>
      <input aria-label="Message" maxLength={3000} value={draft} onChange={event=>setDraft(event.target.value)} placeholder="Type a message"/>
      <button className="action compact" disabled={sending||!draft.trim()}>{sending?'Sending…':'Send'}</button>
    </form>
    <details className="chat-session-history"><summary>Session history</summary><Notice error={sessionHistory.error}/>
      {sessionHistory.data?.length?<ul>{sessionHistory.data.map(session=><li key={session._id}>{session.topic} · {labels[session.mode]} · {session.domain} · {session.status} · {date(session.at)}</li>)}</ul>:sessionHistory.data&&<p>No sessions yet.</p>}
    </details>
  </section>;
}
const dimensions=[['clarity','Clarity'],['correctness','Correctness'],['confidence','Confidence estimate'],['bodyLanguage','Body language estimate']];
const format=n=>Number.isFinite(n)?n.toFixed(1):'—';
function TurnFeedback({score}){
  return <>
    <h3>Feedback</h3>
    <p>{score.explanation}</p>
    {score.confidenceFeedback&&<p>{score.confidenceFeedback}</p>}
    {score.confidenceParts&&<>
      <h4>Confidence breakdown</h4>
      <div className="turn-scores">{score.confidenceParts.map(part=><div key={part.label}>
        <strong>{part.label} · {format(part.score)}</strong>
        <small>{part.weight} of 90 weight points</small>
      </div>)}</div>
      <p className="small">Confidence is weighted across measured components. A dash means the component was unavailable.</p>
    </>}
    {score.quotes.map((quote,index)=><blockquote key={index}>{quote}</blockquote>)}
    <h3>Ways to improve</h3>
    <ol>{score.tips.map((tip,index)=><li key={index}>{tip}</li>)}</ol>
  </>;
}
function DebateNotes({title,items}){
  return items?.length>0&&<><h3>{title}</h3><ul>{items.map((item,index)=><li key={index}>{item}</li>)}</ul></>;
}
function DebateMarks({scores}){
  return <dl className="turn-scores">{debateCriteria.map(([key,label])=><div key={key}><dt>{label}</dt><dd>{format(scores[key])}</dd></div>)}</dl>;
}
function DebateJudging({judging}){
  return <>
    <h3>Feedback</h3>
    {judging.feedback.map((item,index)=><div key={index}>
      <blockquote>{item.you_said}</blockquote>
      <p><strong>Problem</strong> {item.problem}</p>
      <p><strong>Better version</strong> {item.better_version}</p>
      <p><strong>Why it works</strong> {item.why_it_works}</p>
    </div>)}
    <DebateNotes title="Format violations" items={judging.format_violations}/>
    <DebateRefutations claims={judging.refuted_claims}/>
    <p><strong>Best moment</strong> {judging.best_moment}</p>
    <DebateNotes title="What you could have added" items={judging.what_you_could_have_added}/>
    <DebateNotes title="Top 3 fixes" items={judging.top_3_fixes}/>
    <DebateMarks scores={judging.scores}/>
  </>;
}
function DebateRefutations({claims}){
  return claims?.length>0&&<><h3>Refuted claims</h3><ul>{claims.map((item,index)=><li key={index}>
    {item.speech&&<>Speech {item.speech} · </>}{item.claim} {item.correction}
    {item.source&&<> <a href={item.source} target="_blank" rel="noreferrer">Source ↗</a></>}
  </li>)}</ul></>;
}
function DebateVerdict({verdict,side}){
  const sideName=side==='For'?'Proposition':'Opposition';
  const aiName=side==='For'?'Opposition':'Proposition';
  return <section className="panel">
    <h2>DEBATE ENDED: {verdict.motion}</h2>
    {verdict.endedEarly&&<p>Ended early. The verdict covers the speeches delivered.</p>}
    {verdict.winner&&<p><strong>Winner: {verdict.winner==='user'?sideName+' (you)':aiName+' (AI opponent)'}</strong></p>}
    <p>{verdict.winner_reason}</p>
    {verdict.clashes?.length>0&&<><h3>Clash-by-clash</h3>{verdict.clashes.map((clash,index)=><article key={index}>
      <h4>{clash.clash}</h4><p><strong>You</strong> {clash.user_position}</p>
      <p><strong>AI opponent</strong> {clash.ai_position}</p>
      <p><strong>{clash.winner==='user'?'You won this clash.':'The AI won this clash.'}</strong> {clash.why}</p>
    </article>)}</>}
    <h3>Final scorecard</h3>
    <p>{format(verdict.scorecard.overall)} / 10 · {verdict.scorecard.grade} · Trend: {verdict.trend.direction}</p>
    {verdict.trend.peak_speech&&<p>Peak: speech {verdict.trend.peak_speech} · Weakest: speech {verdict.trend.weakest_speech}</p>}
    <DebateMarks scores={verdict.scorecard}/>
    <h3>Format and fact audit</h3>
    {verdict.format_violations.length?<ul>{verdict.format_violations.map((item,index)=><li key={index}>Speech {item.speech} · {item.issue}</li>)}</ul>:<p>No format violations recorded.</p>}
    <DebateRefutations claims={verdict.refuted_claims}/>
    <DebateNotes title="Arguments you dropped" items={verdict.dropped_arguments?.user}/>
    <DebateNotes title="Arguments the AI dropped" items={verdict.dropped_arguments?.ai}/>
    {verdict.best_moment&&<><h3>Best moment</h3><blockquote>{verdict.best_moment}</blockquote></>}
    {verdict.weakest_moment?.quote&&<><h3>Weakest moment</h3><blockquote>{verdict.weakest_moment.quote}</blockquote><p>{verdict.weakest_moment.better_version}</p></>}
    <DebateNotes title="Strengths" items={verdict.strengths}/>
    <DebateNotes title="Priority fixes" items={verdict.priority_fixes}/>
    {verdict.model_closing&&<><h3>Model closing</h3><p>{verdict.model_closing}</p></>}
  </section>;
}
function Report({id}){
  const {data,error,reload}=useData('/sessions/'+id);
  const [dispute,setDispute]=useState(null);
  const [checking,setChecking]=useState(false);
  const [actionError,setActionError]=useState('');
  async function checkDispute(event){
    event.preventDefault();
    setChecking(true);
    setActionError('');
    try{
      const {url}=Object.fromEntries(new FormData(event.currentTarget));
      await api('/facts/'+dispute.claimId+'/dispute',{url});
      await reload();
      setDispute(null);
    }catch(error){setActionError(error.message);}
    finally{setChecking(false);}
  }
  async function retryReport(){
    setChecking(true);
    setActionError('');
    try{await api('/sessions/'+id+'/advance',{});await reload();}
    catch(error){setActionError(error.message);}
    finally{setChecking(false);}
  }
  useEffect(()=>{
    if(!data?.busy&&!data?.reviewing)return;
    const timer=setInterval(()=>void reload(),2500);
    return ()=>clearInterval(timer);
  },[data?.busy,data?.reviewing,reload]);
  if(!data)return <section className="panel"><Notice error={error}/>{!error&&'Loading report…'}</section>;
  const {session,scores}=data;
  const userTurnIds=new Set(data.turns.filter(turn=>turn.role==='user').map(turn=>turn._id));
  const facts=session.mode==='debate'?data.facts.filter(fact=>userTurnIds.has(fact.turnId)):data.facts;
  if(data.spectating)return <section className="panel"><p>Scores are available to the debater.</p><Link href={'/session/'+id}>Back to debate</Link></section>;
  const reportDimensions=session.friendId?debateCriteria:dimensions;
  const scoreValue=(score,key)=>session.friendId?score.debateJudge?.scores[key]:score[key];
  const average=key=>{const values=scores.map(score=>scoreValue(score,key)).filter(Number.isFinite);return values.length?values.reduce((a,b)=>a+b,0)/values.length:null;};
  return <><div className="heading"><div><div className="kicker">SCORE REPORT</div><h1>{session.topic}</h1><p>{scores.length} scored turns · {session.domain} · {labels[session.mode]}</p></div><Link className="secondary" href={'/session/'+id}>Back to session ↗</Link></div>
  {session.friendId&&<section className="panel"><h2>Your debate report</h2>
    <p>{data.reviewing?'The AI is judging submitted speeches.':'Your scores and feedback are based on your speeches.'}</p>
    {session.status==='complete'&&!data.reviewing&&scores.length<userTurnIds.size&&<button type="button" disabled={checking} onClick={retryReport}>Retry incomplete scoring</button>}
  </section>}
  {session.debateVerdict&&<DebateVerdict verdict={session.debateVerdict} side={session.side}/>}
  <Notice error={actionError}/>
  {session.numPoints&&!session.friendId&&session.status==='complete'&&!session.debateVerdict&&<section className="panel">
    {data.busy||data.reviewing?<p role="status">Preparing the final verdict…</p>:<button type="button" disabled={checking} onClick={retryReport}>Generate verdict</button>}
  </section>}
  <div className="score-grid">{reportDimensions.map(([key,label])=><div className="panel score" key={key}><small>{label}</small><strong>{format(average(key))}</strong>{Number.isFinite(average(key))&&<progress value={average(key)} max={10}/>}</div>)}</div>
  <section className="panel"><h2>Progress by turn</h2>{scores.length?<div className="chart">{reportDimensions.map(([key,label])=><div key={key}><strong>{label}</strong><div className="bar-track">{scores.map((s,i)=>{
    const value=scoreValue(s,key);
    return <span key={s._id} title={'Turn '+(i+1)+': '+format(value)} style={{height:(Number.isFinite(value)?value*9+5:2)+'px'}}/>;
  })}</div></div>)}</div>:<p>No scored turns yet.</p>}
  <p className="small">A dash means insufficient observations. Gaze, posture, gesture activity and vocal delivery are approximate observations of this recording.</p></section>
  {scores.map((s,i)=><details className="panel" key={s._id} open={i===scores.length-1}><summary>{s.debateJudge?`Speech ${s.debateJudge.speech_number} · ${debateSpeech(s.debateJudge.speech_number,session.numPoints)?.label} · ${format(s.debateJudge.total)}/10`:`Turn ${i+1} · Clarity ${format(s.clarity)} · Correctness ${format(s.correctness)}`}</summary>
    {s.debateJudge&&<DebateJudging judging={s.debateJudge}/>}<TurnFeedback score={s}/><div className="turn-scores">{dimensions.map(([key,label])=><div key={key}><strong>{label} · {format(s[key])}</strong><small>{s.reasons?.[key]}</small></div>)}</div>{s.metrics?.eye!==undefined&&<p>Estimated forward gaze {Math.round(s.metrics.eye*100)}% · head yaw {Math.round(s.metrics.yaw || 0)}°</p>}</details>)}
  {session.mode!=='learning'&&<section className="panel"><h2>{session.mode==='debate'?'Facts from your speeches':'Flagged and verified claims'}</h2>
    {dispute&&<form className="stack handoff" onSubmit={checkDispute}>
      <p>{dispute.claim}</p>
      <label>Counter-source URL<input name="url" type="url" required placeholder="https://…"/></label>
      <div className="actions"><button className="action compact" disabled={checking}>{checking?'Checking…':'Check source'}</button><button type="button" disabled={checking} onClick={()=>setDispute(null)}>Cancel</button></div>
    </form>}
    {facts.length?facts.map(f=><FactCard key={f._id} fact={f} onDispute={session.mode==='debate'?setDispute:null}/>):<p>{data.reviewing?'Checking submitted facts…':'No checks recorded.'}</p>}
  </section>}</>;
}
function ClassMetrics({models}){
  const order=['true','false','unverifiable'];
  return models.map(model=><details key={model.name} className="benchmark-details"><summary>{model.name} · class metrics and confusion matrices</summary>
    {Object.entries(model.scopes).map(([scope,m])=><div key={scope} className="table-wrap"><h3>{scope}</h3>
      <table><thead><tr><th>Class</th><th>Precision</th><th>Recall</th><th>F1</th><th>Support</th></tr></thead><tbody>
        {order.map(label=><tr key={label}><th>{label}</th>{['precision','recall','f1','support'].map(k=><td key={k} className={label==='false'&&k==='precision'?'highlight':''}>{k==='support'?m.classes[label][k]:(m.classes[label][k]*100).toFixed(1)+'%'}</td>)}</tr>)}
      </tbody></table><table><caption>Confusion matrix · actual by predicted</caption><thead><tr><th>Actual</th>{order.map(label=><th key={label}>{label}</th>)}</tr></thead><tbody>{m.confusion.map((row,i)=><tr key={order[i]}><th>{order[i]}</th>{row.map((value,j)=><td key={order[j]}>{value}</td>)}</tr>)}</tbody></table>
    </div>)}
  </details>);
}
function Benchmark(){
  const {data,error}=useData('/benchmark');
  return <><div className="heading"><div><div className="kicker">CLAIM VERIFICATION</div><h1>Model benchmark.</h1><p>Held-out evaluation across Economics, Finance, Football and Cricket.</p></div></div>
    <section className="panel"><Notice error={error}/>{data?.status!=='complete'?<><h2>{data?'Benchmark pending':'Loading benchmark…'}</h2><p>The training and evaluation pipeline lives in the <code>ml</code> folder. Run it to publish measured results.</p></>:<><h2>Measured results</h2><p>{data.dataset} · {data.testCount} held-out claims{data.skipped?.length?' · Skipped: '+data.skipped.join(', '):''}</p><div className="table-wrap"><table><thead><tr><th>Model</th><th>Scope</th><th>Accuracy</th><th>Macro precision</th><th>Macro recall</th><th>Macro F1</th><th>False precision</th></tr></thead><tbody>{data.models.flatMap(model=>Object.entries(model.scopes).map(([scope,m])=><tr key={model.name+scope}><td>{model.name}</td><td>{scope}</td>{[m.accuracy,m.macro.precision,m.macro.recall,m.macro.f1,m.classes.false.precision].map((n,i)=><td key={i}>{(n*100).toFixed(1)}%</td>)}</tr>))}</tbody></table></div>
    <div className="chart">{data.models.map(model=><div key={model.name}><strong>{model.name}</strong><div className="bar-track"><span title="Macro F1" style={{height:model.scopes.overall.macro.f1*100+'px'}}/><span title="False precision" style={{height:model.scopes.overall.classes.false.precision*100+'px'}}/></div><small>Macro F1 · False precision</small></div>)}</div>
    <ClassMetrics models={data.models}/></>}</section></>;
}
function Profile({user,onLogin}){
  const [message,setMessage]=useState('');
  return <section className="panel narrow"><h1>Profile</h1><p>{user.email}</p><form className="stack" onSubmit={async e=>{
    e.preventDefault();const input=Object.fromEntries(new FormData(e.currentTarget));
    try{const updated=await api('/me',{name:input.name,avatar:input.avatar,publicStatus:input.publicStatus==='on'},'PATCH');onLogin(updated);setMessage('Profile saved.');}catch(e){setMessage(e.message);}
  }}><label>Display name<input required name="name" defaultValue={user.name} maxLength={60}/></label><label>Avatar URL<input name="avatar" type="url" defaultValue={user.avatar||''}/></label><label className="inline"><input type="checkbox" name="publicStatus" defaultChecked={user.publicStatus}/>Share new active sessions by default</label><button className="action">Save profile</button>{message&&<p role="status">{message}</p>}</form></section>;
}
export default function Arena(){
  const path=usePathname();
  const [page,id]=path.split('/').filter(Boolean);
  const [user,onLogin]=useState(undefined),[socket,setSocket]=useState(null);
  const router=useRouter();
  const isAuth=['login','signup','verify','forgot','reset'].includes(page);
  const protectedPage=Boolean(page&&page!=='benchmark'&&!isAuth);
  useEffect(()=>{api('/me').then(onLogin).catch(()=>onLogin(null));},[]);
  useEffect(()=>{if(protectedPage&&user===null)router.replace('/login');},[protectedPage,user,router]);
  useEffect(()=>{
    if(!user?._id)return;
    const s=io({autoConnect:false});
    let active=true;
    const reconnect=async()=>{
      try{
        await api('/me');
        if(active&&!s.connected)s.connect();
      }catch(error){
        if(active&&error.status===401)onLogin(null);
      }
    };
    const onConnectError=error=>{if(error.message==='Sign in to connect.')void reconnect();};
    const onDisconnect=reason=>{if(reason==='io server disconnect')void reconnect();};
    s.on('connect_error',onConnectError);s.on('disconnect',onDisconnect);s.connect();setSocket(s);
    return ()=>{active=false;s.off('connect_error',onConnectError);s.off('disconnect',onDisconnect);s.disconnect();setSocket(null);};
  },[user?._id]);
  return <><Header user={user} onLogin={onLogin}/><main className="shell">
    {!page?<Landing user={user}/>:isAuth?<Auth key={page} page={page} onLogin={onLogin}/>:page==='benchmark'?<Benchmark/>:!user?<p>Checking your session…</p>:
    page==='dashboard'?<Dashboard user={user}/>:page==='modes'?<Modes/>:page==='session'&&id?<Room key={id} id={id} socket={socket} user={user}/>:page==='directory'?<Directory socket={socket}/>:page==='chat'?<Chat key={id || 'directory'} id={id} socket={socket} user={user}/>:page==='report'&&id?<Report id={id}/>:page==='profile'?<Profile user={user} onLogin={onLogin}/>:<Link href="/dashboard">Back to dashboard</Link>}
  </main><footer>ThinkArena <span>Think. Debate. Learn.</span></footer></>;
}
