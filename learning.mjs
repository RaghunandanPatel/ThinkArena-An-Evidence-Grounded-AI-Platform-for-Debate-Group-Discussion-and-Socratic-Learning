import {llm,retrieve} from './agents.mjs';
import {prompts} from './prompts.mjs';

const technicalLanguage=/\b(?:verified|unverified|fact[ -]?check(?:er|ed|ing|s)?|sources?|confidence(?: labels?)?)\b/i;
const clean=value=>typeof value==='string'&&!technicalLanguage.test(value)?value.trim().slice(0,650):'';
const plain=value=>clean(value).replace(/[?？]/g,'.').trim();
const line=value=>plain(value).replace(/\s+/g,' ');
const sentences=new Intl.Segmenter('en',{granularity:'sentence'});
const oneSentence=value=>[...sentences.segment(line(value))][0]?.segment.trim() || '';
const singleQuestion=value=>{
  const question=clean(value);
  if(!/[?？]$/.test(question)||question.match(/[?？]/g)?.length!==1)return '';
  const followup=question.search(/,?\s+and\s+(?:what|when|where|why|how|who|which|can you|could you|would you|do you|does it|explain|describe|tell me)\b/i);
  return followup<0?question:question.slice(0,followup).replace(/[,.\s]+$/,'')+'?';
};
const stuckText=/^(?:(?:i (?:do not|don['’]?t) know|no idea|i(?:['’]m| am) (?:stuck|not sure)))[.!\s]*$/i;

export const learningOpening='What do you already know about this topic?';

export function learningRequest(text,finish=false){
  if(finish||/^SUMMARIZE_LEARNING[.!\s]*$/i.test(text.trim()))return 'finish_summary';
  if(/^(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:summari[sz]e\b|give me (?:a |the )?summary\b|recap\b|what did (?:i|we) learn\b)/i.test(text.trim()))return 'summary';
  if(/^(?:i(?:['’]m| am) (?:done|finished)(?: for now)?|that(?:['’]s| is) all(?: for now)?|let(?:['’]s| us) (?:stop|wrap up)(?: here)?|(?:please )?end (?:the |this )?session)[.!\s]*$/i.test(text.trim()))return 'end';
  return 'continue';
}

function summaryFor(result,{complete,short,stalled=false}){
  const output=complete?['Session complete.']:[];
  if(stalled)output.push('Let’s wrap up here.');
  if(short)output.push('The conversation was too short for a meaningful summary. A worked example in your own words would show what you understand and where you need help.');
  const summary=result?.summary;
  const fallback=short?'We haven’t covered enough to assess this yet.':'We didn’t establish this clearly enough to summarize it.';
  const sections=[
    ['What we covered',summary?.covered],
    ['What you got right',summary?.understood],
    ['Misconceptions corrected',summary?.corrected],
    ['What to revisit',summary?.gaps],
  ];
  if(!short||complete)output.push(...sections.map(([title,value])=>title+' — '+(line(value)||fallback)));
  const revise=Array.isArray(summary?.revise)?[...new Set(summary.revise.map(line).filter(Boolean))].slice(0,3):[];
  for(const item of ['Restate the main idea in your own words.','Work through one simple example.','Try the idea in a different situation.']){
    if(revise.length>=3)break;
    if(!revise.includes(item))revise.push(item);
  }
  output.push('3 things to revise next\n'+revise.map((item,index)=>(index+1)+'. '+item).join('\n'));
  if(complete)output.push('Suggested next topic — '+(line(summary?.next_topic)||'Applying the main idea to a new example.'));
  return output.join('\n\n');
}

export async function teach(session,text,previous,factsPromise,request){
  const previousState=session.learningState || {attempts:0,transfer:false};
  const transcript=previous.map(({role,text})=>({role,text})).slice(-24);
  const learnerTurns=previous.filter(turn=>turn.role==='user'&&learningRequest(turn.text)==='continue').length;
  const currentIsAttempt=request==='continue';
  const short=learnerTurns+Number(currentIsAttempt)<2;
  const knownStuck=currentIsAttempt&&stuckText.test(text.trim());
  const explicitEnd=request==='end'||request==='finish_summary';
  const sourcesTask=currentIsAttempt?retrieve(session.topic+' '+text.slice(0,140),session.domain).then(result=>result.sources.slice(0,3).map(item=>item.text.slice(0,600))).catch(()=>[]):[];
  const [facts,background]=await Promise.all([currentIsAttempt?factsPromise.catch(()=>[]):[],sourcesTask]);
  const corrections=facts.filter(fact=>fact.verdict==='false'&&fact.correction).map(({claim,correction})=>({claim,correction}));
  let result;
  if(currentIsAttempt||!short){
    result=await llm(prompts.learning,{
      domain:session.domain,topic:session.topic,text,transcript,request,previousState,knownStuck,learnerTurns,
      corrections,
      background,
    });
  }
  const attempts=result?.attempt==='progress'?0:knownStuck||result?.attempt==='stuck'?previousState.attempts+1:previousState.attempts;
  const completedTransfer=previousState.transfer&&result?.outcome==='transfer_correct'&&result?.attempt==='progress';
  const covered=!short&&result?.outcome==='main_concepts_covered'&&result?.attempt==='progress'&&attempts===0;
  const stalled=currentIsAttempt&&attempts>=5;
  const complete=explicitEnd||currentIsAttempt&&(completedTransfer||covered||stalled);
  const state={attempts,transfer:currentIsAttempt?Boolean(result?.transfer&&singleQuestion(result.question)&&attempts<3):previousState.transfer};
  if(!currentIsAttempt||complete)return {text:summaryFor(result,{complete,short,stalled}),state,complete};

  const topicTerms=session.topic.toLowerCase().match(/\b[a-z]{4,}\b/g) || [];
  const relevantCorrection=corrections.find(item=>{
    const claimTerms=new Set(item.claim.toLowerCase().match(/\b[a-z]{4,}\b/g));
    return topicTerms.some(term=>claimTerms.has(term));
  });
  const guidedCorrection=oneSentence(result?.correction);
  const correction=guidedCorrection||oneSentence(relevantCorrection?.correction);
  const applicationGap=learnerTurns>0&&result?.application_gap===true;
  const acknowledgment=applicationGap?'You’ve got the concept, but applying it is where you’re slipping.':line(result?.acknowledgment);
  const hint=attempts===2?line(result?.hint)||'Try using one concrete example and changing just one detail.':'';
  const explanation=attempts===3?line(result?.explanation)||'A useful explanation connects the main idea to what happens in a concrete example.':'';
  const question=explanation?'How would you explain that in your own words?':correction&&!guidedCorrection?'How would you apply that rule in a simple example?':singleQuestion(result?.question)
    ||(attempts>=2?'What happens in the simplest example you can think of?':'What makes you think that?');
  return {text:[correction,(!correction||applicationGap)?acknowledgment:'',hint||explanation,question].filter(Boolean).join(' '),state,complete:false};
}
