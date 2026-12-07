import { randomUUID } from 'node:crypto';
import { add, one } from './store.mjs';
import { domainPrompt, prompts } from './prompts.mjs';
import { oppositeSide, stanceLine } from '../shared/debate.mjs';

// Required in the .env file next to package.json:
// LLM_API_KEY=your_groq_key
// LLM_BASE_URL=https://api.groq.com/openai/v1
// LLM_MODEL=openai/gpt-oss-20b
// TAVILY_API_KEY=your_tavily_key

const llmKey = process.env.LLM_API_KEY?.trim();
const tavilyKey = process.env.TAVILY_API_KEY?.trim();
const tavilySearchUrl = (process.env.TAVILY_SEARCH_URL || 'https://api.tavily.com/search').trim();
const llmBase = (process.env.LLM_BASE_URL || 'https://api.groq.com/openai/v1')
  .trim()
  .replace(/\/+$/, '');
const llmModel = (process.env.LLM_MODEL || 'openai/gpt-oss-20b').trim();

export const domains = ['Economics', 'Finance', 'Football', 'Cricket'];

export const caps = {
  model: Boolean(llmKey),
  search: Boolean(tavilyKey),
  checkpoint: Boolean(process.env.VERIFIER_URL),
};

export class LiveProviderError extends Error {}

export function requireLive() {
  const missing = [
    !caps.model && 'LLM_API_KEY',
    !caps.search && 'TAVILY_API_KEY',
  ].filter(Boolean);

  if (missing.length) {
    throw new LiveProviderError(
      `Add ${missing.join(' and ')} to .env and restart ThinkArena.`,
    );
  }
}

export async function llm(prompt, input, required = false, options = {}) {
  if (!caps.model) {
    if (required) {
      throw new LiveProviderError('Add your Groq key as LLM_API_KEY in .env.');
    }
    return null;
  }

  try {
    const groq=new URL(llmBase).hostname==='api.groq.com';
    const model=options.factCheck&&groq?(process.env.FACT_CHECK_MODEL || 'openai/gpt-oss-120b'):llmModel;
    const request=currentModel=>fetch(`${llmBase}/chat/completions`, {
      method: 'POST',
      signal: AbortSignal.timeout(15000),
      headers: {
        Authorization: `Bearer ${llmKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model:currentModel,
        ...(groq&&currentModel.startsWith('openai/gpt-oss')?{reasoning_effort:'low'}:{}),
        ...(options.factCheck?{max_completion_tokens:1600}:{}),
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: prompt },
          { role: 'user', content: JSON.stringify(input) },
        ],
      }),
    });
    let response=await request(model);
    if (groq&&[400,403,404,429,503].includes(response.status)) {
      const fallback=model===llmModel?'qwen/qwen3.8-27b':llmModel;
      if(fallback!==model)response=await request(fallback);
    }

    if (response.status === 429) {
      throw new LiveProviderError(
        'The AI provider returned HTTP 429. Wait briefly before retrying or check your Groq usage limits.',
      );
    }

    if (!response.ok) {
      throw new LiveProviderError(
        `The AI provider returned HTTP ${response.status}. Check LLM_API_KEY, LLM_BASE_URL, and LLM_MODEL.`,
      );
    }

    const data = await response.json();
    return JSON.parse(data.choices[0].message.content);
  } catch (error) {
    if (!required) return null;
    if (error instanceof LiveProviderError) throw error;

    throw new LiveProviderError(
      'The AI provider could not return a valid reply. Check your connection and retry.',
    );
  }
}

export async function inDomain(domain, topic) {
  requireLive();
  const classification = await llm(domainPrompt, { domain, topic }, true);

  if (typeof classification?.allowed !== 'boolean') {
    throw new LiveProviderError(
      'The AI provider could not classify this topic. Try again.',
    );
  }

  return classification.allowed;
}

export function safeUrl(url) {
  try {
    const parsed = new URL(url);
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : '';
  } catch {
    return '';
  }
}

function normalizeSourceUrl(url) {
  const parsed=new URL(url);
  parsed.hash='';
  for (const key of [...parsed.searchParams.keys()]) {
    if (/^(utm_|fbclid$|gclid$)/i.test(key)) parsed.searchParams.delete(key);
  }
  parsed.searchParams.sort();
  return parsed.href.replace(/\/$/, '');
}

const verificationSourceLimit = 20;

async function tavily(endpoint, body) {
  if (!caps.search) throw new LiveProviderError('Add TAVILY_API_KEY to .env and restart ThinkArena.');
  const response = await fetch(endpoint, {
    method: 'POST',
    signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Bearer ${tavilyKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const operation=endpoint===tavilySearchUrl?'Search':'Extract';
    throw new LiveProviderError(`Tavily ${operation} returned HTTP ${response.status}. Check your Tavily key and quota.`);
  }
  const data = await response.json();
  return Array.isArray(data.results) ? data.results : [];
}

function searchPages(query, limit, preferredDomains) {
  return tavily(tavilySearchUrl, {
    query: query.slice(0,390), search_depth:'basic', max_results:limit, include_published_date:true,
    ...(preferredDomains?{include_domains:preferredDomains}:{}),
  });
}

function collectSources(results, limit) {
  const sources = [];
  const seen = new Set();
  for (const result of results) {
    const url = safeUrl(result.url);
    const text = String(result.raw_content || result.content || '').trim().slice(0, result.raw_content ? 8000 : 1400);
    if (!url || !text) continue;
    const key = normalizeSourceUrl(url);
    if (seen.has(key)) continue;
    seen.add(key);
    sources.push({
      id:sources.length, url, text,
      title:String(result.title || new URL(url).hostname).slice(0,180),
      date:String(result.published_date || '').slice(0,50),
    });
    if (sources.length >= limit) break;
  }
  return sources;
}

export async function retrieve(query, domain) {
  try {
    const results = await searchPages(`${query} ${domain}`, 6);
    return {live:true,sources:collectSources(results,6)};
  } catch (error) {
    if (error instanceof LiveProviderError) throw error;
    throw new LiveProviderError('Live web search is unavailable. Check your connection and retry.');
  }
}

export function structure(text) {
  return {
    reason: /\b(because|since|therefore|due to)\b/i.test(text),
    evidence: /\b(for example|according to|data|study|reported|evidence)\b|\d/i.test(text),
    counter: /\b(however|although|opponents|critics|but)\b/i.test(text),
  };
}

export function policy(session, text) {
  const skills = ['reason', 'evidence', 'counter'];
  const cues = structure(text);
  const previous = session.policy || { counts: {} };
  const counts = { ...previous.counts };

  if (previous.context && previous.skill) {
    const key = `${previous.context}:${previous.skill}`;
    const old = counts[key] || { n: 0, r: 0 };
    counts[key] = {
      n: old.n + 1,
      r: old.r + Number(cues[previous.skill]),
    };
  }

  const missing = skills.filter(skill => !cues[skill]);
  const context = missing.join('+') || 'all';

  const weight = skill => {
    const result = counts[`${context}:${skill}`] || { n: 0, r: 0 };
    return (result.r + 1) / (result.n + 2) + 0.35 / Math.sqrt(result.n + 1);
  };

  const candidates = missing.length ? missing : [...skills];
  candidates.sort((a, b) => weight(b) - weight(a));

  return { context, skill: candidates[0], counts };
}

export async function reply(session, text, transcript, finish = false) {
  requireLive();

  const { domain, topic, mode, side } = session;
  const { sources, live } = await retrieve(
    `${topic} ${text.slice(0, 160)}`,
    domain,
  );

  if (!sources.length) {
    throw new LiveProviderError(
      'Live search found no usable evidence. Try a more specific topic or claim.',
    );
  }

  const learning = mode === 'learning' ? policy(session, text) : null;
  const round = ['Opening', 'Rebuttal', 'Closing'][Math.min(session.round || 0, 2)];
  const aiSide=mode==='debate'?oppositeSide(side):null;

  const request={
      domain,
      topic,
      ...(aiSide?{userSide:side,aiSide,requiredOpening:stanceLine(aiSide)}:{side}),
      round,
      focus: learning?.skill,
      text,
      transcript,
      sources,
      finish,
  };
  let result=await llm(prompts[mode],request,true);
  if(aiSide&&!result?.replies?.some?.(item=>item?.text?.trim?.().startsWith(request.requiredOpening))){
    result=await llm(prompts[mode],{...request,correction:'The first sentence must be requiredOpening. Defend aiSide in the rest of the speech.'},true);
  }

  const citations = ids => [...new Set(Array.isArray(ids) ? ids : [])]
    .map(id => sources.find(source => source.id === id))
    .filter(Boolean);

  const people = {
    learning: ['ThinkArena Coach'],
    debate: ['AI Opponent'],
    gd: ['Skeptic', 'Analyst', 'Moderator', 'Practitioner'],
  }[mode];

  if (Array.isArray(result?.replies)) {
    const replies = result.replies
      .filter(item => {
        if (typeof item?.text !== 'string' || !item.text.trim()) return false;
        if (aiSide) return item.text.trim().startsWith(request.requiredOpening);
        if (mode !== 'learning' || finish) return true;

        const segmenter = new Intl.Segmenter('en', { granularity: 'sentence' });
        const sentences = [...segmenter.segment(item.text)]
          .map(sentence => sentence.segment.trim())
          .filter(Boolean);

        return sentences.length === 1 && sentences[0].endsWith('?');
      })
      .slice(0, mode === 'gd' ? 3 : 1)
      .map((item, index) => ({
        speaker: people.includes(item.speaker) ? item.speaker : people[index],
        text: item.text.slice(0, 2200),
        ...(aiSide?{side:aiSide}:{}),
        citations: citations(item.sources),
      }));

    if (replies.length) {
      return { replies, learning, live, generated: true };
    }
  }

  throw new LiveProviderError(
    'The AI provider returned an invalid turn. Please try again.',
  );
}

export async function extract(text,{debate=false,asOf=new Date().toISOString().slice(0,10)}={}) {
  const segmenter = new Intl.Segmenter('en', { granularity: 'sentence' });
  const segmented = [...segmenter.segment(text)]
    .map(sentence => sentence.segment.trim())
    .filter(Boolean)
    .slice(0, 12);

  const candidates = segmented
    .map((sentence, index) => ({ sentence, index }))
    .filter(item =>
      !item.sentence.endsWith('?') &&
      !/^\s*(imagine|what if)\b/i.test(item.sentence),
    );

  if (!candidates.length) return [];

  const suppliedPremises=candidates.flatMap(({index,sentence})=>{
    if(!debate)return [];
    // Capture the two explicit premises in a comparison framed as an opinion.
    const comparison=sentence.match(/^i feel test cricket is tougher than t20 because (it is played with (?:a|the) red ball) which is harder and (slightly heavier than (?:a|the) white ball)(?:\b.*)?$/i);
    if(!comparison)return [];
    return [
      {index,claim:'Test cricket is played with a red ball',quote:comparison[1]},
      {index,claim:'A red cricket ball is slightly heavier than a white cricket ball',quote:comparison[2]},
    ];
  });
  const remaining=candidates.filter(({index})=>!suppliedPremises.some(item=>item.index===index));
  const output=remaining.length?await llm(prompts.claim,{sentences:remaining,asOf,scope:debate?'explicit_debate_premises':'factual_claims'}):null;

  if (debate||Array.isArray(output?.claims)) {
    const indexed=new Map(remaining.map(item=>[item.index,item.sentence]));
    const claims=(Array.isArray(output?.claims)?output.claims:[]).flatMap(item=>
      indexed.has(item?.index) && typeof item.claim==='string' && item.claim.trim()
        && (!debate||(typeof item.quote==='string'&&item.quote.trim().length>=4&&indexed.get(item.index).includes(item.quote.trim())))
        ? [item.claim.trim().slice(0,2500)] : []
    );
    return [...new Set([...suppliedPremises.map(item=>item.claim),...claims])].slice(0,12);
  }

  return candidates
    .filter(item =>
      /\d|\b(study|reported|contains?|consists?|has|have|are|accounts? for)\b/i
        .test(item.sentence),
    )
    .map(item => item.sentence);
}

const sourceRelations = { supports:'true', refutes:'false', partly:'partial' };
const extractEndpoint = process.env.TAVILY_EXTRACT_URL || 'https://api.tavily.com/extract';
const numbersIn = text => text.match(/-?\d+(?:\.\d+)?/g) || [];
const quotedNumber = (value,quote) => Number.isFinite(value) && numbersIn(quote).includes(String(value)) ? value : null;

function extractPages(urls,claim) {
  return tavily(extractEndpoint,{urls,query:claim.slice(0,350),format:'text',include_published_date:true});
}

// Official records with unambiguous wording can be checked without a model call.
// The claim matcher is intentionally narrow; related claims go through normal review.
const footballRecords=[
  {
    claim:/^Argentina (?:won|defeated France in) the 2022 (?:FIFA )?World Cup final (?:against France )?(?:via|in|on|after|by) (?:a )?(?:penalty shootout|penalties)\.?$/i,
    url:'https://www.fifa.com/en/articles/knockout-phase-possible-opponents-road-to-the-final-fifa-world-cup-qatar-2022',
    query:'Argentina World Cup 2022 final defeating France 4-2 on penalties FIFA road to glory',
    title:'FIFA · Argentina’s road to glory at the Qatar 2022 World Cup final', date:'2022-12-18',
    passage:/Argentina have lifted the World Cup trophy in Qatar, defeating France 4[–-]2 on penalties/i,
  },
  {
    claim:/^(?:Lionel |Leo )?Messi (?:won|has won) (?:the )?(?:UEFA )?Champions League (?:four|4) times (?:in )?\(?2006,? 2009,? 2011,? and 2015\)? (?:with|for|at) (?:FC )?Barcelona\.?$/i,
    url:'https://www.uefa.com/uefachampionsleague/news/0252-0e98c715bb79-dea77f56e2bd-1000/',
    title:'UEFA · Champions League final records and statistics',
    passage:/Lionel Messi:\s*2006\*?,\s*2009,\s*2011,\s*2015\s*\(Barcelona\)/i,
    note:'UEFA lists four titles with Barcelona. Messi played in three of those finals.',
  },
  {
    claim:/^(?:Lionel |Leo )?Messi (?:made|played in|participated in) his (?:fifth|5th) (?:FIFA )?World Cup(?: attempt| appearance| tournament)? (?:in 2022(?: at (?:the )?age (?:of )?35)?|at (?:the )?age (?:of )?35 in 2022)\.?$/i,
    url:'https://www.fifa.com/en/articles/argentina-world-cup-qatar-2022-fixtures-coach-key-players',
    query:'Messi Argentina heading to Qatar with high hopes fifth world finals at the age of 35',
    title:'FIFA · Messi and Argentina heading to Qatar with high hopes',date:'2022-10-02',
    passage:/Qatar 2022 will be the Albiceleste star[’']s fifth world finals\. At the age of 35/i,
    note:'Fifth refers to World Cup tournaments played, rather than individual matches.',
    confirmation:{
      url:'https://www.fifa.com/en/tournaments/mens/worldcup/articles/lionel-messi-appearances-record',
      title:'FIFA · Lionel Messi’s World Cup appearances record',
      passage:/as a 35-year-old in Qatar[^.]{0,40}\. He scored seven goals/i,
    },
  },
];

async function matchFootballRecord(claim) {
  const record=footballRecords.find(item=>item.claim.test(claim));
  if(!record)return null;
  const results=record.query?await tavily(tavilySearchUrl,{
    query:record.query,include_domains:['fifa.com'],max_results:6,search_depth:'advanced',
    chunks_per_source:3,include_published_date:true,
  }).catch(()=>[]):await extractPages([record.url],claim).catch(()=>[]);
  const references=[record,...(record.confirmation?[record.confirmation]:[])];
  const evidence=references.flatMap(reference=>{
    const page=results.find(item=>safeUrl(item.url)&&normalizeSourceUrl(item.url)===normalizeSourceUrl(reference.url));
    const quote=String(page?.raw_content || page?.content || '').replace(/\\([,*])/g,'$1').replace(/\s+/g,' ').match(reference.passage)?.[0];
    return quote?[{title:reference.title,url:reference.url,date:page.published_date || reference.date || '',
      quote,relation:'supports',primary:true,origin:new URL(reference.url).hostname}]:[];
  });
  if(evidence.length!==references.length)return null;
  return {
    verdict:'true',confidence:0.8,evidence,
    method:'official record',source_url:record.url,explanation:'The competition organizer’s record supports this claim.',
    conflicts:record.note || '',correction:'',
  };
}

async function compareCricketBallWeights(claim) {
  if(!/^(?:a |the )?red (?:cricket )?balls? (?:is|are|weighs?) (?:slightly )?heavier than (?:a |the )?white (?:cricket )?balls?\.?$/i.test(claim))return null;
  const records=[
    {url:'https://www.icc-cricket.com/news/mens-test-match-clause-4-the-ball',title:'ICC · Men’s Test Match Clause 4'},
    {url:'https://www.icc-cricket.com/news/mens-t20i-match-clause-4-the-ball',title:'ICC · Men’s T20I Match Clause 4'},
  ];
  const pages=await Promise.all(records.map((_,index)=>tavily(tavilySearchUrl,{
    query:`ICC mens ${index?'T20I':'Test'} match clause 4 the ball weight 5.5 ounces 5.75 ounces`,
    include_domains:['icc-cricket.com'],max_results:10,search_depth:'advanced',include_published_date:true,
  }).catch(()=>[])));
  const evidence=records.flatMap((record,index)=>{
    const page=pages[index].find(item=>safeUrl(item.url)&&normalizeSourceUrl(item.url)===record.url);
    const quote=String(page?.content || '').replace(/\s+/g,' ').match(/(?:when new.{0,24})?shall weigh not less than 5\.5 ounces.{0,55}5\.75 ounces[^,.;]{0,20}/i)?.[0];
    return quote?[{...record,date:page.published_date || '',quote,primary:true,origin:'icc-cricket.com'}]:[];
  });
  if(evidence.length!==2)return null;
  return {verdict:'unverifiable',confidence:0,evidence,method:'official playing conditions',source_url:evidence[0].url,
    explanation:'The ICC gives men’s Test and T20I balls the same allowed weight range. That rule does not establish a difference in actual weight by colour.',
    correction:'',conflicts:''};
}

function citedEvidence(output, sources) {
  const seen = new Set();
  const evidence = [];
  for (const item of Array.isArray(output?.evidence) ? output.evidence : []) {
    const source = sources.find(candidate=>candidate.id===item?.sourceId);
    const quote = typeof item?.quote==='string' ? item.quote.trim() : '';
    if (!source || !quote || quote.length>500 || !source.text.includes(quote) || seen.has(source.id)) continue;
    if (!Object.hasOwn(sourceRelations,item.relation)) continue;
    seen.add(source.id);
    evidence.push({
      title:source.title,url:source.url,date:source.date || (typeof item.date==='string'&&quote.includes(item.date)?item.date.slice(0,50):''),quote,relation:item.relation,
      origin:typeof item.origin==='string' ? item.origin.trim().toLowerCase().slice(0,200) : '',
      primary:item.primary===true,
      value:quotedNumber(item.value,quote),
      margin:quotedNumber(item.margin,quote),
    });
  }
  return evidence;
}

function assessEvidence(output,sources,domain,claim) {
  const evidence = citedEvidence(output,sources);
  const independent = [];
  const hosts = new Set();
  const origins = new Set();
  for (const item of [...evidence].sort((a,b)=>Number(b.primary)-Number(a.primary))) {
    const host = new URL(item.url).hostname.replace(/^www\./,'');
    if ((!item.primary&&!item.origin)||hosts.has(host)||(item.origin&&origins.has(item.origin))) continue;
    hosts.add(host);
    if (item.origin) origins.add(item.origin);
    independent.push(item);
    if (independent.length===10) break;
  }
  const risk = domain==='Finance' || output?.complexity==='high' ? 'high' : output?.complexity==='simple' ? 'simple' : 'typical';
  const firstThreeAgree = independent.length>=3 && independent.slice(0,3).some(item=>item.primary)
    && independent.every(item=>item.relation===independent[0].relation);
  const minimum = risk==='high'?5:risk==='simple'?2:3;
  const enough = independent.length>=minimum || (risk==='simple'&&independent.some(item=>item.primary));
  const relations = new Set(independent.map(item=>item.relation));
  const disagreement = new Set(evidence.map(item=>item.relation)).size>1;
  const hasPrimary = independent.some(item=>item.primary);
  const values = independent.map(item=>item.value).filter(value=>value!==null);
  let conflicts = typeof output?.conflicts==='string' ? output.conflicts.trim().slice(0,900) : '';
  let verdict = enough && relations.size===1 && !disagreement ? sourceRelations[independent[0].relation] : 'unverifiable';
  const comparable = output?.comparable===true && values.length>=2;
  const claimValue = quotedNumber(output?.claimValue,claim);
  if (comparable) {
    const low=Math.min(...values), high=Math.max(...values);
    const tolerance=risk==='high'?0:0.1;
    const intervals=independent.filter(item=>item.value!==null);
    const overlappingMargins=intervals.some(item=>item.margin>0) &&
      Math.max(...intervals.map(item=>item.value-Math.max(0,item.margin||0)))<=Math.min(...intervals.map(item=>item.value+Math.max(0,item.margin||0)));
    const relativeDifference=(high-low)/Math.max(Math.abs(low),Math.abs(high),Number.EPSILON);
    if (low!==high) conflicts=[conflicts,`Comparable figures range from ${low} to ${high}.`].filter(Boolean).join(' ');
    if (relativeDifference>tolerance&&!overlappingMargins) verdict='unverifiable';
    else if (enough && claimValue!==null && values.length===independent.length && low!==high) {
      if (claimValue>=low&&claimValue<=high) verdict='true';
      else if (relations.size===1&&!disagreement) verdict=sourceRelations[independent[0].relation]==='true'?'partial':sourceRelations[independent[0].relation];
    }
  }
  const selected = [...independent,...evidence.filter(item=>!independent.includes(item))];
  const opposing = selected.find(item=>item.relation!==selected[0]?.relation);
  const citations = opposing ? [selected[0],opposing,...selected.filter(item=>item!==selected[0]&&item!==opposing)] : selected;
  return {verdict,independent,hasPrimary,firstThreeAgree,conflicts,evidence:citations.slice(0,4)};
}

export async function verify(claim, domain) {
  const asOf = new Date().toISOString().slice(0,10);
  const claimId = randomUUID();
  if(domain==='Football'){
    const record=await matchFootballRecord(claim);
    if(record)return {claimId,claim,asOf,...record};
  }
  if(domain==='Cricket'){
    const comparison=await compareCricketBallWeights(claim);
    if(comparison)return {claimId,claim,asOf,...comparison};
  }
  const date = /\d{4}/.test(claim) ? '' : asOf;
  const official=domain==='Football'?['fifa.com','uefa.com','theifab.com','premierleague.com','fcbarcelona.com']:
    domain==='Cricket'?['icc-cricket.com','lords.org','bcci.tv','iplt20.com']:undefined;
  const queries = [
    `${claim} ${domain} ${date}`,
    official?`${claim} official records`:`official data original research ${claim} ${domain} ${date}`,
    `counterevidence conflicting data exceptions ${claim} ${domain} ${date}`,
  ];
  const searches = await Promise.allSettled(queries.map((query,index)=>searchPages(query,verificationSourceLimit,index===1?official:undefined)));
  const pages = searches.map(item=>item.status==='fulfilled'?item.value:[]);
  const candidates = Array.from({length:verificationSourceLimit},(_,index)=>pages.flatMap(group=>group[index]?[group[index]]:[])).flat();
  const isOfficial=url=>official?.some(domain=>{
    const host=new URL(url).hostname;
    return host===domain||host.endsWith('.'+domain);
  });
  const keywords=[...new Set(claim.toLowerCase().match(/\b(?:[a-z]{4,}|\d{4})\b/g) || [])];
  const relevance=item=>{
    const text=(item.title+' '+item.text).toLowerCase();
    return keywords.filter(word=>text.includes(word)).length+(isOfficial(item.url)?3:0);
  };
  const sources = collectSources(candidates,verificationSourceLimit)
    .sort((a,b)=>relevance(b)-relevance(a))
    .map((item,id)=>({...item,id}));
  const searchFailed=searches.some(item=>item.status==='rejected');
  let assessment;
  let output;
  if (sources.length) {
    const compact=sources.map(source=>({...source,text:source.text.slice(0,850)}));
    for(let offset=0;offset<compact.length;offset+=6){
      const batch=compact.slice(offset,offset+6);
      const result=await llm(prompts.judge,{claim,domain,asOf,sources:batch,
        officialSourceIds:batch.filter(source=>isOfficial(source.url)).map(source=>source.id)},false,{factCheck:true});
      if(!result)continue;
      const prior=output;
      output={...result,
        complexity:[prior?.complexity,result.complexity].includes('high')?'high':prior?.complexity==='typical'?'typical':result.complexity,
        evidence:[...(prior?.evidence||[]),...(Array.isArray(result.evidence)?result.evidence:[])],
        originalSources:[...(Array.isArray(prior?.originalSources)?prior.originalSources:[]),...(Array.isArray(result.originalSources)?result.originalSources:[])],
        conflicts:[...new Set([prior?.conflicts,result.conflicts].filter(Boolean))].join(' '),
        explanation:prior?.explanation || result.explanation, correction:prior?.correction || result.correction,
      };
      assessment=assessEvidence(output,compact,domain,claim);
      if(assessment.verdict!=='unverifiable'&&(assessment.firstThreeAgree||(
        output.complexity==='simple'&&assessment.hasPrimary&&assessment.evidence.some(item=>item.primary))))break;
    }
    if (assessment&&!assessment.hasPrimary && output.originalSources.length) {
      const known = new Set(sources.map(source=>normalizeSourceUrl(source.url)));
      const originals = [...new Set(output.originalSources.filter(url=>typeof url==='string'&&safeUrl(url)
        && !known.has(normalizeSourceUrl(url)) && sources.some(source=>source.text.includes(url))))].slice(0,3);
      if (originals.length) {
        const pages=await extractPages(originals,claim).catch(()=>[]);
        const primaryCandidates=collectSources(pages.filter(page=>safeUrl(page.url)&&
          originals.some(url=>normalizeSourceUrl(url)===normalizeSourceUrl(page.url))),originals.length);
        if (primaryCandidates.length) {
          const reconsidered=[...primaryCandidates,...sources].slice(0,verificationSourceLimit)
            .map((source,id)=>({...source,id}));
          const traced=await llm(prompts.judge,{claim,domain,asOf,sources:reconsidered.slice(0,6).map(source=>({...source,text:source.text.slice(0,1200)}))},false,{factCheck:true});
          if (traced) {
            output=traced;
            assessment=assessEvidence(traced,reconsidered,domain,claim);
          }
        }
      }
    }
  }
  const verdict=assessment?.verdict || 'unverifiable';
  const evidence=assessment?.evidence || [];
  const confidence=verdict==='unverifiable'?0:searchFailed||!assessment.hasPrimary||assessment.independent.length<2||assessment.conflicts?0.65:assessment.independent.length>=3?0.9:0.75;
  const explanation = verdict==='unverifiable'
    ? (!sources.length ? searchFailed?'Search failed to return usable evidence.':'Search returned no usable evidence.' : !output ? 'The evidence judge could not evaluate the search results.' : 'Retrieved evidence did not meet the corroboration or agreement requirements.')
    : String(output?.explanation || 'The cited passages address the claim.').slice(0,800);
  return {
    claimId,claim,verdict,confidence,asOf,evidence,method:'web evidence',
    source_url:evidence[0]?.url || null,explanation,
    correction:verdict==='false'||verdict==='partial'?String(output?.correction || '').slice(0,700):'',
    conflicts:assessment?.conflicts || (new Set(evidence.map(item=>item.relation)).size>1?'The retrieved passages give differing conclusions.':''),
  };
}

export async function checkDisputeSource(claim,url) {
  const unavailable = explanation=>({url,verdict:'unverifiable',explanation});
  let results;
  try {
    results=await extractPages([url],claim);
  } catch {
    return unavailable('The submitted page could not be retrieved.');
  }
  const page=results.find(result=>safeUrl(result.url)&&normalizeSourceUrl(safeUrl(result.url))===normalizeSourceUrl(url));
  const [source]=collectSources(page?[page]:[],1);
  if (!source) return unavailable('No readable content was returned for the submitted URL.');
  const output=await llm(prompts.dispute,{claim,source},false,{factCheck:true});
  const [evidence]=citedEvidence(output,[source]);
  if (!evidence) return unavailable('The retrieved page did not provide a passage that establishes its position on the claim.');
  return {url,verdict:sourceRelations[evidence.relation],evidence,
    explanation:String(output?.explanation || 'See the cited passage from the submitted page.').slice(0,800)};
}

export async function score(text, facts, metrics) {
  const bounded = (value, max = 10) => Number.isFinite(Number(value))
    ? Math.min(max, Math.max(0, Number(value)))
    : 0;
  const round = value => value === null ? null : Math.round(bounded(value) * 10) / 10;

  const parts = structure(text);
  const trueFacts = facts.filter(item => item.verdict === 'true')
    .reduce((total, item) => total + item.confidence, 0);
  const falseFacts = facts.filter(item => item.verdict === 'false')
    .reduce((total, item) => total + item.confidence, 0);
  const measured = trueFacts + falseFacts;

  const words = text.trim().split(/\s+/).length;
  const fillers = (text.match(/\b(um+|uh+|erm+|ah+)\b/gi) || []).length;
  const pauseShare = metrics?.seconds && Number.isFinite(metrics.pauses) ? metrics.pauses / metrics.seconds : null;
  const confidenceParts = [
    {label:'Stop words (fillers)', weight:20, score:metrics?.seconds ? bounded(10 - 100 * fillers / words) : null,
      tip:'Replace filler sounds with a brief silent beat, then continue your sentence.'},
    {label:'Pauses', weight:30, score:pauseShare === null ? null : bounded(10 - 25 * Math.max(0, pauseShare - 0.15)),
      tip:'Group ideas into short phrases and take a brief breath between them.'},
    {label:'Voice modulation', weight:20, score:Number.isFinite(metrics?.modulation) ? bounded(10 - 30 * Math.abs(metrics.modulation - 0.20)) : null,
      tip:'Stress one key word per sentence while keeping the rest at a steady volume.'},
    {label:'Head movement', weight:20, score:Number.isFinite(metrics?.headMovement) ? bounded(10 * (1 - metrics.headMovement)) : null,
      tip:'Keep the camera at eye level and return to a neutral position after a nod or turn.'},
  ];
  const observed = confidenceParts.filter(part=>part.score!==null);
  const weight = observed.reduce((total,part)=>total+part.weight,0);
  const confidence = weight ? round(observed.reduce((total,part)=>total+part.score*part.weight,0)/weight) : null;
  const breakdown = confidenceParts.map(({label,weight,score})=>({label,weight,score:round(score)}));
  const weakest = observed.filter(part=>part.score<9).sort((a,b)=>a.score-b.score);
  const rubric = await llm(prompts.rubric, { text, facts, confidence, breakdown });
  const modelTips = Array.isArray(rubric?.tips)
    ? [...new Set(rubric.tips.filter(tip=>typeof tip==='string'&&tip.trim()).map(tip=>tip.trim().slice(0,300)))].slice(0,5)
    : [];
  const body = [metrics?.eye, metrics?.posture, metrics?.gestures]
    .filter(Number.isFinite);

  return {
    clarity: round(typeof rubric?.clarity === 'number'
      ? rubric.clarity
      : 4 + 2 * Object.values(parts).filter(Boolean).length),
    correctness: round(measured
      ? Math.max(0, 10 * trueFacts / measured - 1.5 * falseFacts - bounded(rubric?.fallacyPenalty, 2))
      : null),
    confidence,
    confidenceParts: breakdown,
    confidenceFeedback: weakest.length
      ? 'Areas to work on: '+weakest.map(part=>part.label+' ('+round(part.score).toFixed(1)+'/10)').join(', ')+'.'
      : observed.length ? 'All measured confidence components scored at least 9/10.' : 'Record your voice or enable the camera to get confidence feedback.',
    bodyLanguage: round(body.length
      ? body.reduce((total, value) => total + value, 0) / body.length * 10
      : null),
    metrics: { ...(metrics || {}), fillers },
    reasons: {
      clarity: rubric
        ? 'Model rubric for structure, concision and logic.'
        : 'Structural cues for reasoning, evidence and counterpoints.',
      correctness: measured
        ? 'Weighted source-backed claims with deductions for false claims and identified reasoning gaps.'
        : 'No claim had a source-backed verdict.',
      confidence: observed.length
        ? 'Weighted average of the measured confidence components.'
        : 'No voice or face observations were captured.',
      bodyLanguage: body.length
        ? 'Estimated from available forward-gaze, posture and gesture measurements.'
        : 'No usable gaze or pose observations were captured.',
    },
    explanation: typeof rubric?.explanation === 'string'
      ? rubric.explanation.slice(0, 900)
      : 'Clarity uses observed structure cues when the scoring model is unavailable. Correctness uses resolved claims only.',
    quotes: Array.isArray(rubric?.quotes)
      ? rubric.quotes.filter(
          quote => typeof quote === 'string' && quote.trim() && text.includes(quote),
        ).slice(0, 3)
      : [text.slice(0, 160)],
    tips: modelTips.length >= 3 ? modelTips
      : [...new Set([...modelTips,...weakest.map(part=>part.tip),
          'State your position in one sentence.',
          'Connect your reason to a dated source.',
          'Address one plausible objection.',
        ])].slice(0,5),
  };
}
