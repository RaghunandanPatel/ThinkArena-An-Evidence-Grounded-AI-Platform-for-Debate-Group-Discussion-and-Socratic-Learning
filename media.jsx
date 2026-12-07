'use client';
import {useEffect,useRef,useState} from 'react';

const pkgVersion='0.10.35';
const assets='https://storage.googleapis.com/mediapipe-models/';
const offset=(a,b)=>Math.abs(a-b);
const angle=(matrix)=>matrix ? Math.atan2(matrix[8],matrix[10])*180/Math.PI : 0;
const avg=(a,b)=>(a+b)/2;
function measureAudio(stream,onLimit){
  const context=new AudioContext();
  const analyser=context.createAnalyser();
  analyser.fftSize=512;
  context.createMediaStreamSource(stream).connect(analyser);
  const raw=new Float32Array(analyser.fftSize);
  const samples=[];
  const started=performance.now();
  const timer=setInterval(()=>{
    analyser.getFloatTimeDomainData(raw);
    samples.push(Math.sqrt(raw.reduce((sum,value)=>sum+value*value,0)/raw.length));
    if(performance.now()-started>=60000)onLimit();
  },100);
  return ()=>{
    clearInterval(timer);
    void context.close();
    const first=samples.findIndex(value=>value>=0.015);
    if(first<0)return {};
    const last=samples.findLastIndex(value=>value>=0.015);
    const active=samples.slice(first,last+1);
    const voiced=active.filter(value=>value>=0.015);
    const mean=voiced.reduce((sum,value)=>sum+value,0)/voiced.length;
    const deviation=Math.sqrt(voiced.reduce((sum,value)=>sum+(value-mean)**2,0)/voiced.length);
    return {
      seconds:active.length/10,
      pauses:(active.length-voiced.length)/10,
      ...(voiced.length>=3?{modulation:Math.min(1,deviation/mean)}:{}),
    };
  };
}
export default function PracticeMedia({onText,onMetrics,onError,spoken,whisper,submittedTurns}){
  const [cam,setCam]=useState(false);
  const [mic,setMic]=useState(false);
  const [tts,setTts]=useState(false);
  const [status,setStatus]=useState('');
  const video=useRef(null);
  const resources=useRef({});
  const listening=useRef(false);
  const callbacks=useRef({onText,onMetrics,onError});
  callbacks.current={onText,onMetrics,onError};
  const speech=useRef({});
  const camera=useRef({});
  const attempt=useRef(0);
  const metrics=()=>callbacks.current.onMetrics({...speech.current,...camera.current});
  useEffect(()=>{
    speech.current={};
    camera.current={};
    resources.current.resetCameraSamples?.();
    callbacks.current.onMetrics({});
  },[submittedTurns]);
  function stopMic(){
    listening.current=false;
    resources.current.recognition?.stop();
    if(resources.current.recorder?.state==='recording')resources.current.recorder.stop();
    delete resources.current.recognition;
    setMic(false);
  }
  function stopCamera(){
    ++attempt.current;
    clearInterval(resources.current.cameraTimer);
    resources.current.cameraStream?.getTracks().forEach(t=>t.stop());
    resources.current.face?.close();
    resources.current.pose?.close();
    delete resources.current.face;delete resources.current.pose;
    delete resources.current.resetCameraSamples;
    setCam(false);setStatus('');
  }
  useEffect(()=>()=>{stopMic();stopCamera();window.speechSynthesis?.cancel();for(const t of resources.current.audioStream?.getTracks()||[])t.stop();},[]);
  useEffect(()=>{
    if(tts && spoken?.text && !listening.current && 'speechSynthesis' in window){
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(new SpeechSynthesisUtterance(spoken.text));
    }
  },[spoken,tts]);
  async function record(){
    if(mic){stopMic();return;}
    if(!navigator.mediaDevices?.getUserMedia) return callbacks.current.onError('Microphone needs localhost or HTTPS.');
    window.speechSynthesis?.cancel();
    let stream,finishAudio;
    try{
      stream=await navigator.mediaDevices.getUserMedia({audio:true});
      resources.current.audioStream=stream;
      speech.current={};listening.current=true;setMic(true);
      metrics();
      finishAudio=measureAudio(stream,stopMic);
      let ended=false;
      const finish=()=>{
        if(ended)return;
        ended=true;listening.current=false;stream.getTracks().forEach(t=>t.stop());
        speech.current=finishAudio();
        metrics();setMic(false);
      };
      const Recognition=window.SpeechRecognition || window.webkitSpeechRecognition;
      if(Recognition){
        const recognition=new Recognition();resources.current.recognition=recognition;
        recognition.continuous=true;recognition.interimResults=false;recognition.lang='en-IN';
        recognition.onresult=e=>{for(let i=e.resultIndex;i<e.results.length;i++) if(e.results[i].isFinal)callbacks.current.onText(e.results[i][0].transcript);};
        recognition.onerror=()=>{finish();callbacks.current.onError(whisper?'Browser transcription failed. Use Whisper recording.':'Browser transcription failed. You can continue by typing.');};
        recognition.onend=finish;recognition.start();
      }else if(whisper) startRecorder(stream,finish);
      else{finish();callbacks.current.onError('Speech recognition is unavailable in this browser. Try Chromium or type.');}
      function startRecorder(stream,finish){
        const chunks=[];
        const recorder=new MediaRecorder(stream);
        resources.current.recorder=recorder;
        recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
        recorder.onstop=async()=>{
          finish();
          await sendWhisper(chunks,recorder.mimeType);
        };
        recorder.start();
      }
    }catch(e){listening.current=false;finishAudio?.();stream?.getTracks().forEach(t=>t.stop());setMic(false);callbacks.current.onError('Microphone unavailable. Check browser permissions.');}
  }
  async function sendWhisper(chunks,type){
    try{
      const response=await fetch('/api/voice',{method:'POST',body:new Blob(chunks,{type}),headers:{'Content-Type':type}});
      if(!response.ok)throw Error();
      callbacks.current.onText((await response.json()).text);
    }catch{callbacks.current.onError('Whisper could not transcribe the recording.');}
  }
  async function forceWhisper(){
    if(mic)return stopMic();
    let stream,finishAudio;
    try{
      window.speechSynthesis?.cancel();
      stream=await navigator.mediaDevices.getUserMedia({audio:true});
      const recorder=new MediaRecorder(stream),chunks=[];
      resources.current.audioStream=stream;resources.current.recorder=recorder;
      listening.current=true;setMic(true);
      speech.current={};metrics();
      finishAudio=measureAudio(stream,stopMic);
      recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
      recorder.onstop=async()=>{
        stream.getTracks().forEach(t=>t.stop());setMic(false);listening.current=false;
        speech.current=finishAudio();metrics();
        await sendWhisper(chunks,recorder.mimeType);
      };
      recorder.start();
    }catch{finishAudio?.();stream?.getTracks().forEach(t=>t.stop());listening.current=false;setMic(false);callbacks.current.onError('Whisper recording could not start.');}
  }
  async function toggleCamera(){
    if(cam || status==='Loading camera models…')return stopCamera();
    const id=++attempt.current;
    setStatus('Loading camera models…');
    let stream,face,pose;
    try{
      const {FaceLandmarker,PoseLandmarker,FilesetResolver}=await import('@mediapipe/tasks-vision');
      const wasm=await FilesetResolver.forVisionTasks('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@'+pkgVersion+'/wasm');
      const configuration={runningMode:'VIDEO'};
      face=await FaceLandmarker.createFromOptions(wasm,{...configuration,baseOptions:{modelAssetPath:assets+'face_landmarker/face_landmarker/float16/latest/face_landmarker.task'},outputFaceBlendshapes:true,outputFacialTransformationMatrixes:true,numFaces:1});
      pose=await PoseLandmarker.createFromOptions(wasm,{...configuration,baseOptions:{modelAssetPath:assets+'pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task'},numPoses:1});
      if(id!==attempt.current){face.close();pose.close();return;}
      stream=await navigator.mediaDevices.getUserMedia({video:{width:480,height:320},audio:false});
      if(id!==attempt.current){stream.getTracks().forEach(t=>t.stop());face.close();pose.close();return;}
      Object.assign(resources.current,{face,pose,cameraStream:stream});
      video.current.srcObject=stream;
      await video.current.play();setCam(true);setStatus('Camera metrics stay local until you send a turn.');
      let latest,wrists,faceCount=0,bodyCount=0,eye=0,posture=0,gestures=0,stable=0,expression=0,movement=0,movementCount=0;
      resources.current.resetCameraSamples=()=>{
        latest=wrists=undefined;
        faceCount=bodyCount=eye=posture=gestures=stable=expression=movement=movementCount=0;
      };
      resources.current.cameraTimer=setInterval(()=>{
        try{
          const element=video.current;if(!element?.videoWidth)return;
          const ts=performance.now();
          const f=face.detectForVideo(element,ts),p=pose.detectForVideo(element,ts);
          const joints=p.landmarks[0];
          let yaw;
          if(f.faceLandmarks.length){
            const matrix=f.facialTransformationMatrixes[0]?.data;
            yaw=angle(matrix);
            if(matrix){
              const pitch=Math.atan2(-matrix[9],Math.hypot(matrix[8],matrix[10]))*180/Math.PI;
              movement+=Math.min(1,Math.max(0,(Math.hypot(yaw,pitch)-8)/17));
              movementCount++;
            }
            const shapes=f.faceBlendshapes[0]?.categories || [];
            const gaze=shapes.filter(x=>/^eyeLook/.test(x.categoryName)).reduce((sum,x)=>sum+x.score,0)/8;
            faceCount++;eye+=Number(Math.abs(yaw)<15 && gaze<0.34);
            stable+=Number(latest===undefined || offset(latest,yaw)<5);latest=yaw;
            expression+=shapes.filter(x=>/^mouthSmile/.test(x.categoryName)).reduce((n,x)=>n+x.score,0)/2;
          }
          if(joints?.[11]?.visibility>0.5 && joints?.[12]?.visibility>0.5){
            bodyCount++;posture+=Number(offset(joints[11].y,joints[12].y)<0.065 && offset(avg(joints[11].x,joints[12].x),avg(joints[23].x,joints[24].x))<0.09);
            const current=[15,16].map(i=>joints[i]);
            gestures+=Number(current.some((w,i)=>w?.visibility>0.5 && wrists?.[i]?.visibility>0.5 && Math.hypot(w.x-wrists[i].x,w.y-wrists[i].y)>0.025));
            wrists=current;
          }
          camera.current={...(faceCount?{eye:eye/faceCount,faceStability:stable/faceCount,expression:expression/faceCount,yaw:latest,...(movementCount?{headMovement:movement/movementCount}:{})}:{}),...(bodyCount?{posture:posture/bodyCount,gestures:gestures/bodyCount}:{})};
          metrics();
        }catch{stopCamera();callbacks.current.onError('Camera analysis stopped.');}
      },320);
    }catch{stream?.getTracks().forEach(t=>t.stop());face?.close();pose?.close();if(id===attempt.current){setStatus('');callbacks.current.onError('Camera or MediaPipe models could not load.');}}
  }
  return <div className="media">
    <button type="button" className={mic?'active':''} onClick={record}>{mic?'Stop microphone':'Microphone'}</button>
    {whisper && <button type="button" onClick={forceWhisper}>{mic?'Stop recording':'Whisper'}</button>}
    <button type="button" className={tts?'active':''} aria-pressed={tts} onClick={()=>{window.speechSynthesis?.cancel();setTts(!tts);}}>Read AI turns</button>
    <button type="button" className={cam?'active':''} onClick={toggleCamera}>{cam?'Stop camera':status==='Loading camera models…'?'Cancel camera':'Camera'}</button>
    {status&&<small>{status}</small>}<video muted playsInline ref={video} hidden={!cam}/>
  </div>;
}
