export const speeches = [
  {side:'For', label:'Proposition opening', kind:'constructive', rule:'Define the motion, state your stance, give a roadmap and present your first arguments.'},
  {side:'Against', label:'Opposition opening', kind:'constructive', rule:'Rebut the Proposition opening, state your stance and present your first arguments.'},
  {side:'For', label:'Proposition second speech', kind:'constructive', rule:'Rebut the Opposition opening, rebuild challenged points and present any remaining arguments.'},
  {side:'Against', label:'Opposition second speech', kind:'constructive', rule:'Rebut the Proposition second speech, rebuild challenged points and present any remaining arguments.'},
  {side:'For', label:'Proposition rebuttal', kind:'rebuttal', rule:'Rebut and rebuild existing arguments. Introduce no new arguments.'},
  {side:'Against', label:'Opposition rebuttal', kind:'rebuttal', rule:'Rebut and rebuild existing arguments. Introduce no new arguments.'},
  {side:'Against', label:'Opposition reply', kind:'reply', rule:'Weigh the decisive clashes and summarize your case. Introduce no new arguments or evidence.'},
  {side:'For', label:'Proposition reply', kind:'reply', rule:'Weigh the decisive clashes and summarize your case. Introduce no new arguments or evidence.'},
];

export function oppositeSide(side) {
  return side==='For'?'Against':'For';
}

export function stanceLine(side) {
  return side==='For'?'I support the motion.':'I oppose the motion.';
}

export function invitedDebaters(session) {
  return [session.friendId,session.teammateId,session.secondOpponentId].filter(Boolean);
}

export function friendDebateSide(session,userId) {
  return userId===session.userId||userId===session.teammateId?session.side:oppositeSide(session.side);
}

export function friendDebateSpeaker(session,speech) {
  if(!speech)return null;
  const hostSide=speech.side===session.side;
  if(session.teammateId&&[3,4,7,8].includes(speech.number)) {
    return hostSide?session.teammateId:session.secondOpponentId;
  }
  return hostSide?session.userId:session.friendId;
}

export function debateSpeech(number, points) {
  const speech=speeches[number-1];
  if (!speech) return null;
  return {...speech,number,newPoints:number<=2?Math.ceil(points/2):number<=4?Math.floor(points/2):0};
}

export const debateCriteria = [
  ['clarity','Clarity'],['correctness','Correctness'],['confidence','Confidence'],
  ['structure','Structure'],['format','Format compliance'],['argument_quality','Argument quality'],
  ['rebuttal','Rebuttal quality'],['weighing','Weighing'],
];
